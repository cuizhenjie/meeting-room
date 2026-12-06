import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  parseUpload,
  saveFile,
  downloadFile,
  cleanupFiles,
  MAX_FILE_SIZE,
} from "../lib/attachments.mjs";
import { HttpError } from "../lib/data.mjs";

const cfg = {
  supabaseUrl: "https://workspace.example.test",
  serviceKey: "key.for.test",
};
const pdf = Buffer.from("%PDF-1.4\nexample");
const id = randomUUID();
const key = "booking/" + id;
function formRequest(
  bytes = pdf,
  name = "议程.pdf",
  mime = "application/pdf",
  requestId = randomUUID(),
) {
  const body = new FormData();
  body.set("file", new Blob([bytes], { type: mime }), name);
  body.set("requestId", requestId);
  return new Request("https://example.test/upload", { method: "POST", body });
}

test("合法 PDF/PNG/JPEG，保留中文名称并计算内容摘要", async () => {
  for (const [bytes, name, mime] of [
    [pdf, "议程.pdf", "application/pdf"],
    [
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]),
      "照片.png",
      "image/png",
    ],
    [Buffer.from([255, 216, 255, 0]), "会议室.jpeg", "image/jpeg"],
  ]) {
    const row = await parseUpload(formRequest(bytes, name, mime));
    assert.equal(row.name, name);
    assert.equal(row.mime, mime);
    assert.equal(row.size, bytes.length);
    assert.equal(row.sha.length, 64);
  }
});
test("拒绝不符的扩展名、文件头、MIME 与非法上传编号", async () => {
  await assert.rejects(
    parseUpload(formRequest(Buffer.from("hello"), "议程.pdf")),
    (e) => e.status === 415,
  );
  await assert.rejects(
    parseUpload(formRequest(pdf, "议程.html")),
    (e) => e.status === 415,
  );
  await assert.rejects(
    parseUpload(formRequest(pdf, "议程.pdf", "image/jpeg")),
    (e) => e.status === 415,
  );
  await assert.rejects(
    parseUpload(formRequest(pdf, "议程.pdf", "application/pdf", "bad")),
    (e) => e.status === 400,
  );
});
test("无长度头分块上传也有总量边界，单个文件单独限额", async () => {
  const file = formRequest(Buffer.alloc(MAX_FILE_SIZE + 1), "size.pdf");
  assert.equal(file.headers.get("Content-Length"), null);
  await assert.rejects(parseUpload(file), (e) => e.status === 413);
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(MAX_FILE_SIZE));
      c.enqueue(new Uint8Array(70000));
      c.close();
    },
  });
  const req = new Request("https://example.test/upload", {
    body,
    method: "POST",
    duplex: "half",
    headers: { "content-type": "multipart/form-data; boundary=abc" },
  });
  await assert.rejects(parseUpload(req), (e) => e.status === 413);
});
test("无上传授权时不触碰 Storage", async () => {
  const upload = await parseUpload(formRequest());
  await assert.rejects(
    saveFile(
      {
        cfg,
        rpc: async () => {
          throw new HttpError(403, "无权");
        },
      },
      "actor",
      "booking",
      upload,
      () => assert.fail("没有权限不允许访问存储"),
    ),
    (e) => e.status === 403,
  );
});
test("Storage 已写入却丢失回执时可安全重试，完成后不重复写入", async () => {
  const upload = await parseUpload(formRequest()),
    files = new Map(),
    putPaths = [];
  let ready = false,
    first = true;
  const item = { id, name: upload.name, size: upload.size, mime: upload.mime };
  const rpc = async (name, p) => {
    if (name === "mr_attachment_reserve") {
      assert.equal(p.p_sha, upload.sha);
      return { ...item, key, ready };
    }
    assert.equal(name, "mr_attachment_commit");
    ready = true;
    return { ...item };
  };
  const upstream = async (url, opts) => {
    assert.equal(opts.method, "POST");
    assert.equal(opts.headers.Authorization, "Bearer key.for.test");
    assert.equal(opts.headers["x-upsert"], "true");
    assert.equal(opts.headers["Content-Type"], "application/pdf");
    putPaths.push(url);
    files.set(url, Buffer.from(opts.body));
    if (first) {
      first = false;
      throw Error("lost");
    }
    return Response.json({ Key: key });
  };
  await assert.rejects(
    saveFile({ cfg, rpc }, "actor", "booking", upload, upstream),
    (e) => e.status === 503,
  );
  const a = await saveFile({ cfg, rpc }, "actor", "booking", upload, upstream);
  const b = await saveFile({ cfg, rpc }, "actor", "booking", upload, upstream);
  assert.deepEqual(a, b);
  assert.deepEqual(a, { attachment: item });
  assert.equal(files.size, 1);
  assert.equal(putPaths.length, 2);
});
test("审批先完成，失去提交权的暂存对象不会作为附件返回", async () => {
  const upload = await parseUpload(formRequest());
  const rpc = async (name) => {
    if (name === "mr_attachment_reserve") return { key, id, ready: false };
    throw new HttpError(409, "预约已变更");
  };
  await assert.rejects(
    saveFile(
      { cfg, rpc },
      "user",
      "booking",
      upload,
      async () => new Response(),
    ),
    (e) => e.status === 409,
  );
});
test("私有下载按预约和附件授权，响应文件名编码且不能缓存", async () => {
  const info = {
    key,
    name: "议程(1).pdf",
    mime: "application/pdf",
    size: pdf.length,
  };
  const rpc = async (name, p) => {
    assert.equal(name, "mr_attachment_read");
    assert.equal(p.p_attachment, id);
    return info;
  };
  const res = await downloadFile(
    { cfg, rpc },
    "user",
    "booking",
    id,
    async (url) => {
      assert.equal(
        url,
        "https://workspace.example.test/storage/v1/object/authenticated/meeting-attachments/" +
          key,
      );
      return new Response(pdf);
    },
  );
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), pdf);
  assert.match(res.headers.get("Content-Disposition"), /filename\*=UTF-8''%/);
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  await assert.rejects(
    downloadFile(
      {
        cfg,
        rpc: async () => {
          throw new HttpError(403, "无权");
        },
      },
      "other",
      "booking",
      id,
      () => assert.fail("不应下载"),
    ),
    (e) => e.status === 403,
  );
});
test("清理只在 Storage 确认删除后回收元数据", async () => {
  const calls = [];
  const rpc = async (name) => {
    calls.push(name);
    return name.endsWith("claim") ? [{ key, id }] : { ok: true };
  };
  await assert.rejects(
    cleanupFiles({ cfg, rpc }, async () => new Response(null, { status: 503 })),
    (e) => e.status === 503,
  );
  assert.deepEqual(calls, ["mr_attachment_cleanup_claim"]);
  const out = await cleanupFiles({ cfg, rpc }, async (url, o) => {
    assert.equal(o.method, "DELETE");
    assert.deepEqual(JSON.parse(o.body), { prefixes: [key] });
    return Response.json([]);
  });
  assert.deepEqual(out, { removed: 1 });
  assert.equal(calls.at(-1), "mr_attachment_cleanup_done");
});
