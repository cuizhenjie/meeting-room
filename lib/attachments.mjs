import { createHash } from "node:crypto";
import { HttpError, serviceHeaders } from "./data.mjs";

export const MAX_FILE_SIZE = 4 * 1024 * 1024;
const MAX_FORM_SIZE = MAX_FILE_SIZE + 64 * 1024;
const BUCKET = "meeting-attachments";
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const formats = [
  {
    mime: "application/pdf",
    extension: /\.pdf$/i,
    magic: Buffer.from("%PDF-"),
  },
  {
    mime: "image/png",
    extension: /\.png$/i,
    magic: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  },
  {
    mime: "image/jpeg",
    extension: /\.jpe?g$/i,
    magic: Buffer.from([255, 216, 255]),
  },
];

async function limitedForm(request) {
  const type = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data\s*;/i.test(type))
    throw new HttpError(415, "请使用文件表单上传");
  if (Number(request.headers.get("content-length")) > MAX_FORM_SIZE) {
    throw new HttpError(413, "单个附件不得超过 4 MiB");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "请选择文件");
  let length = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_FORM_SIZE) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, "单个附件不得超过 4 MiB");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return await new Response(Buffer.concat(chunks), {
      headers: { "content-type": type },
    }).formData();
  } catch {
    throw new HttpError(400, "文件表单格式无效");
  }
}

export async function parseUpload(request) {
  const form = await limitedForm(request);
  const file = form.get("file"),
    requestId = form.get("requestId");
  if (
    form.getAll("file").length !== 1 ||
    !file ||
    typeof file.arrayBuffer !== "function"
  ) {
    throw new HttpError(400, "每次请选择一个文件");
  }
  if (
    form.getAll("requestId").length !== 1 ||
    typeof requestId !== "string" ||
    !uuidPattern.test(requestId)
  ) {
    throw new HttpError(400, "上传标识无效，请重新选择文件");
  }
  if (!file.size || file.size > MAX_FILE_SIZE)
    throw new HttpError(413, "请选择大小在 1 字节至 4 MiB 的文件");
  const name = file.name.normalize("NFC").trim();
  if (
    !name ||
    [...name].length > 180 ||
    /[\u0000-\u001f\u007f/\\\u202a-\u202e\u2066-\u2069]/u.test(name)
  ) {
    throw new HttpError(400, "附件名无效，请换一个文件名");
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const format = formats.find(
    (f) =>
      f.extension.test(name) &&
      bytes.subarray(0, f.magic.length).equals(f.magic),
  );
  if (
    !format ||
    (file.type &&
      file.type !== "application/octet-stream" &&
      file.type !== format.mime)
  ) {
    throw new HttpError(
      415,
      "支持 PDF、PNG、JPEG；文件内容、扩展名与文件类型须一致",
    );
  }
  return {
    name,
    mime: format.mime,
    bytes,
    size: bytes.length,
    requestId,
    sha: createHash("sha256").update(bytes).digest("hex"),
  };
}

function publicFile(row) {
  return { id: row.id, name: row.name, size: row.size, mime: row.mime };
}

async function storageRequest(cfg, fetchImpl, path, options = {}) {
  let response;
  try {
    response = await fetchImpl(cfg.supabaseUrl + "/storage/v1/object/" + path, {
      ...options,
      cache: "no-store",
      redirect: "error",
      headers: { ...serviceHeaders(cfg.serviceKey), ...options.headers },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new HttpError(503, "文件服务连接中断，请重试");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new HttpError(503, "文件服务暂未完成操作，请重试");
  }
  return response;
}

function objectPath(key) {
  return BUCKET + "/" + key.split("/").map(encodeURIComponent).join("/");
}

export async function saveFile(
  { cfg, rpc },
  actor,
  booking,
  upload,
  fetchImpl = fetch,
) {
  const slot = await rpc("mr_attachment_reserve", {
    p_actor: actor,
    p_booking: booking,
    p_request: upload.requestId,
    p_name: upload.name,
    p_mime: upload.mime,
    p_size: upload.size,
    p_sha: upload.sha,
  });
  if (slot.ready) return { attachment: publicFile(slot) };
  // A request ID is bound to the bytes' hash and all metadata. Replaying after a lost
  // response overwrites the same private key with identical bytes.
  const response = await storageRequest(cfg, fetchImpl, objectPath(slot.key), {
    method: "POST",
    headers: {
      "Content-Type": upload.mime,
      "x-upsert": "true",
      "Cache-Control": "max-age=0",
    },
    body: upload.bytes,
  });
  await response.body?.cancel().catch(() => {});
  const file = await rpc("mr_attachment_commit", {
    p_actor: actor,
    p_booking: booking,
    p_attachment: slot.id,
  });
  return { attachment: publicFile(file) };
}

export async function downloadFile(
  { cfg, rpc },
  actor,
  booking,
  attachment,
  fetchImpl = fetch,
) {
  const item = await rpc("mr_attachment_read", {
    p_actor: actor,
    p_booking: booking,
    p_attachment: attachment,
  });
  const response = await storageRequest(
    cfg,
    fetchImpl,
    "authenticated/" + objectPath(item.key),
  );
  const filename = encodeURIComponent(item.name).replace(
    /['()*]/g,
    (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase(),
  );
  const suffix =
    formats.find((f) => f.mime === item.mime)?.mime.split("/")[1] || "bin";
  return new Response(response.body, {
    headers: {
      "Content-Type": item.mime,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition":
        'attachment; filename="attachment.' +
        suffix +
        "\"; filename*=UTF-8''" +
        filename,
    },
  });
}

// Called by the on-demand maintenance command. Failed claims are leased and become
// reclaimable after ten minutes. A ready file never qualifies for collection.
export async function cleanupFiles({ cfg, rpc }, fetchImpl = fetch) {
  const jobs = await rpc("mr_attachment_cleanup_claim", { p_limit: 50 });
  if (!jobs.length) return { removed: 0 };
  const response = await storageRequest(cfg, fetchImpl, BUCKET, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prefixes: jobs.map((j) => j.key) }),
  });
  await response.body?.cancel().catch(() => {});
  for (const item of jobs)
    await rpc("mr_attachment_cleanup_done", { p_attachment: item.id });
  return { removed: jobs.length };
}
