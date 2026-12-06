import { pathToFileURL } from "node:url";
import { readWorkspaceConfig } from "../lib/config.mjs";
import { serviceHeaders } from "../lib/data.mjs";

export async function checkWorkspace(cfg, fetchImpl = fetch) {
  const headers = {
    ...serviceHeaders(cfg.serviceKey),
    "Content-Type": "application/json",
  };
  const request = (path, options = {}) =>
    fetchImpl(cfg.supabaseUrl + path, {
      ...options,
      headers,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });
  // Null never identifies a pilot member. The database's business error verifies the RPC
  // is reachable and executable, without reading booking details or creating records.
  for (const [name, params] of [
    ["mr_bootstrap", { p_actor: null }],
    ["mr_admin_snapshot", { p_actor: null }],
    [
      "mr_attachment_read",
      { p_actor: null, p_booking: "", p_attachment: null },
    ],
  ]) {
    const res = await request("/rest/v1/rpc/" + name, {
      method: "POST",
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => null);
    if (res.status !== 403 || data?.code !== "PT403")
      throw new Error(
        name +
          " 校验失败，请核对目标分支、服务端密钥及 SQL 迁移（HTTP " +
          res.status +
          "）",
      );
  }
  const res = await request(
    "/storage/v1/bucket/" + encodeURIComponent(cfg.bucket),
  );
  const bucket = await res.json().catch(() => null);
  const types = ["application/pdf", "image/jpeg", "image/png"];
  if (
    !res.ok ||
    bucket?.id !== cfg.bucket ||
    bucket.public !== false ||
    Number(bucket.file_size_limit) !== 4194304 ||
    !Array.isArray(bucket.allowed_mime_types) ||
    bucket.allowed_mime_types.length !== types.length ||
    !types.every((t) => bucket.allowed_mime_types.includes(t))
  ) {
    throw new Error(
      "附件桶校验失败，请检查 Storage 权限、桶私有属性、文件大小和允许类型（HTTP " +
        res.status +
        "）",
    );
  }
  return { rpc: true, privateBucket: true };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await checkWorkspace(readWorkspaceConfig());
    console.log("预约、管理、附件只读 RPC 与专用私有桶配置校验通过。");
  } catch (e) {
    console.error(
      e instanceof TypeError || e.name === "TimeoutError"
        ? "工作区地址无效、网络不可达或请求超时"
        : e.message,
    );
    process.exitCode = 1;
  }
}
