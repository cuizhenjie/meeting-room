import { pathToFileURL } from "node:url";
import { readConfig, readWorkspaceConfig } from "../lib/config.mjs";
import { serviceHeaders } from "../lib/data.mjs";

export async function checkWorkspace(cfg, fetchImpl = fetch) {
  const headers = {
    ...serviceHeaders(cfg.serviceKey),
    "Content-Type": "application/json",
  };
  const request = (path, options = {}) =>
    fetchImpl(cfg.supabaseUrl + path, {
      ...options,
      headers: options.headers ?? headers,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });
  if (cfg.anonKey && !cfg.wecomEnabled) {
    const auth = await request("/auth/v1/settings", { headers: { apikey: cfg.anonKey } });
    const settings = await auth.json().catch(() => null);
    if (!auth.ok || settings?.external?.email !== true)
      throw new Error("邮箱登录预检失败，请核对目标分支的 anon key 和 Auth 邮箱配置（HTTP " + auth.status + "）");
  }
  // Null never identifies a pilot member. The database's business error verifies the RPC
  // is reachable and executable, without reading booking details or creating records.
  for (const [name, params] of [
    ["mr_bootstrap", { p_actor: null }],
    ["mr_admin_snapshot", { p_actor: null }],
    ["mr_wecom_actor", { p_corp: null, p_userid: null }],
    ["mr_password_actor", { p_auth_id: null, p_legacy: null }],
    ["mr_guest_bootstrap", { p_guest: null }],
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
    const workspaceOnly = process.argv.includes("--workspace-only");
    const cfg = workspaceOnly ? readWorkspaceConfig() : readConfig();
    await checkWorkspace(cfg);
    console.log("预约、管理、附件、身份映射、访客 RPC 与私有桶只读预检通过。");
    if (cfg.anonKey && !cfg.wecomEnabled)
      console.log("已用 anon key 验证同一分支的邮箱 Auth 配置。");
    else if (workspaceOnly)
      console.log("本次仅检查工作区连接。");
  } catch (e) {
    console.error(
      e instanceof TypeError || e.name === "TimeoutError"
        ? "工作区地址无效、网络不可达或请求超时"
        : e.message,
    );
    process.exitCode = 1;
  }
}
