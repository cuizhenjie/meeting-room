"use client";
import { useEffect, useState } from "react";
import { Paperclip } from "lucide-react";
import { api, newId } from "./model";
import { Problem } from "./shared";

const maxFiles = 5,
  maxBytes = 4 * 1024 * 1024;
const accept = ".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg";
const types = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};
const sizeLabel = (n) =>
  n < 1024 * 1024
    ? Math.max(1, Math.round(n / 1024)) + " KB"
    : (n / (1024 * 1024)).toFixed(1) + " MB";

export function FilePicker({ items, change, count = 0, busy = false }) {
  const [error, setError] = useState("");
  function pick(e) {
    const list = [...e.target.files];
    e.target.value = "";
    const fresh = [];
    for (const file of list) {
      const ext = file.name.split(".").pop().toLowerCase(),
        type = types[ext];
      if (
        !type ||
        (file.type &&
          file.type !== "application/octet-stream" &&
          file.type !== type)
      ) {
        setError("请选择 PDF、PNG 或 JPEG 文件。");
        return;
      }
      if (!file.size || file.size > maxBytes) {
        setError("每个附件须大于 0 字节且不超过 4 MiB。");
        return;
      }
      if (
        [...items, ...fresh].some(
          (item) =>
            item.file.name === file.name &&
            item.file.size === file.size &&
            item.file.lastModified === file.lastModified,
        )
      )
        continue;
      fresh.push({ file, requestId: newId() });
    }
    if (count + items.length + fresh.length > maxFiles) {
      setError("每个预约最多 5 个附件。");
      return;
    }
    setError("");
    change([...items, ...fresh]);
  }
  return (
    <div className="file-box">
      <label>
        预约附件 <small>选填</small>
        <span className="upload-pick">
          <Paperclip size={15} aria-hidden="true" />
          选择文件
          <input
            aria-label="选择预约附件"
            name="files"
            type="file"
            accept={accept}
            multiple
            disabled={busy || count + items.length >= maxFiles}
            onChange={pick}
          />
        </span>
      </label>
      <small>
        支持 PDF、PNG、JPEG，每份最多 4 MiB，每单最多 5
        份。申请人和本会议室负责人可下载。
      </small>
      {items.length > 0 && (
        <ul>
          {items.map((item) => (
            <li key={item.requestId}>
              <span>
                {item.file.name} <small>{sizeLabel(item.file.size)}</small>
                {item.error && <em>{item.error}</em>}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  change(items.filter((i) => i.requestId !== item.requestId))
                }
              >
                移除
              </button>
            </li>
          ))}
        </ul>
      )}
      <Problem message={error} />
    </div>
  );
}
export async function uploadFiles(bookingId, items) {
  const remaining = [];
  for (const item of items) {
    const body = new FormData();
    body.set("file", item.file);
    body.set("requestId", item.requestId);
    try {
      await api(
        "/api/bookings/" + encodeURIComponent(bookingId) + "/attachments",
        { method: "POST", body },
      );
    } catch (e) {
      remaining.push({ ...item, error: e.message });
    }
  }
  return remaining;
}
export function Attachments({ bookingId, canUpload, initialFiles = [], lock }) {
  const [files, setFiles] = useState(initialFiles),
    [saved, setSaved] = useState([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [version, refresh] = useState(0);
  const base =
    "/api/bookings/" + encodeURIComponent(bookingId) + "/attachments";
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api(base)
      .then((d) => {
        if (alive) {
          setSaved(d.attachments);
          setError("");
        }
      })
      .catch((e) => {
        if (alive) {
          setSaved([]);
          setError(e.message);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [base, version]);
  async function send() {
    setBusy(true);
    lock(true);
    try {
      const remaining = await uploadFiles(bookingId, files);
      setFiles(remaining);
      refresh((v) => v + 1);
    } finally {
      setBusy(false);
      lock(false);
    }
  }
  return (
    <section className="attachments">
      <h3>附件</h3>
      <Problem message={error} />
      {error && (
        <button type="button" onClick={() => refresh((v) => v + 1)}>
          重新读取附件
        </button>
      )}
      {loading ? (
        <p className="muted">正在读取附件…</p>
      ) : (
        !error && !saved.length && <p className="muted">暂无已上传的附件</p>
      )}
      {saved.length > 0 && (
        <ul className="downloads">
          {saved.map((a) => (
            <li key={a.id}>
              <a href={base + "/" + encodeURIComponent(a.id)} download={a.name}>
                {a.name}
              </a>
              <small>{sizeLabel(a.size)}</small>
            </li>
          ))}
        </ul>
      )}
      {canUpload && (
        <>
          <FilePicker
            items={files}
            change={setFiles}
            count={saved.length}
            busy={busy}
          />
          {files.length > 0 && (
            <button
              type="button"
              className="btn upload"
              disabled={busy}
              onClick={send}
            >
              {busy
                ? "正在上传…"
                : files.some((f) => f.error)
                  ? "重试上传"
                  : "上传附件"}
            </button>
          )}
        </>
      )}
      {!canUpload && files.length > 0 && (
        <p role="alert" className="problem">
          该预约状态已更新，以下附件未上传：
          {files.map((f) => f.file.name).join("、")}。
        </p>
      )}
    </section>
  );
}
