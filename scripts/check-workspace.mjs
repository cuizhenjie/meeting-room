import { pathToFileURL } from "node:url";
import { readConfig, readWorkspaceConfig } from "../lib/config.mjs";
import { serviceHeaders } from "../lib/data.mjs";

const capabilityNames = [
  "bookings", "administration", "attachments", "identities", "guestBookings", "notifications",
];
const boundaryChecks = [
  "beforeOpenRejected", "openingAccepted", "closingAccepted", "afterCloseRejected",
];

async function checkCapabilities(request) {
  const response = await request("/rest/v1/rpc/mr_workspace_check", {
    method: "POST",
    body: "{}",
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 404 && ["PGRST202", "42883"].includes(result?.code)) {
      throw new Error("工作区缺少只读预检 RPC 或 REST schema 缓存未更新，请核对目标分支的 db/007-workspace-check.sql。");
    }
    throw new Error("工作区能力预检未完成，请核对服务端密钥、RPC 权限及连接（HTTP " + response.status + "）。");
  }
  if (
    result?.contractVersion !== 1 ||
    !result.capabilities ||
    typeof result.capabilities !== "object" ||
    Array.isArray(result.capabilities) ||
    !Array.isArray(result.missingRpcs)
  ) {
    throw new Error("工作区只读预检响应契约不匹配，请核对应用与 007 迁移版本。");
  }
  if (capabilityNames.some((name) => result.capabilities[name] !== true) || result.missingRpcs.length) {
    throw new Error("工作区业务能力不完整，请核对 001–007 迁移及 service_role 的 RPC 执行权限。");
  }
  const hours = result.businessHours;
  if (
    hours?.expectedOpen !== "09:30" || hours.expectedClose !== "18:00" || hours.ok !== true ||
    boundaryChecks.some((name) => hours.checks?.[name] !== true) ||
    !Array.isArray(hours.errors) || hours.errors.length
  ) {
    throw new Error("营业时间预检失败：当前数据库未通过 09:30–18:00 边界检查，请核对 db/006-business-hours.sql；007 本身不会更新营业规则。");
  }
  if (result.ok !== true) {
    throw new Error("工作区只读预检未确认通过，请核对应用与 007 迁移版本。");
  }
}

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
    ["mr_admin_dashboard", { p_actor: null, p_corp: null }],
    ["mr_review_detail", { p_actor: null, p_id: null }],
    ["mr_require_super", { p_actor: null }],
    ["mr_delete_admin", {
      p_actor: null, p_target: null, p_version: null, p_corp: null,
      p_confirm: false, p_stamp: null, p_replacement: null,
    }],
    ["mr_wecom_actor", { p_corp: null, p_userid: null }],
    ["mr_password_actor", { p_auth_id: null, p_legacy: null }],
    ["mr_password_session", { p_auth_id: null, p_session_id: null }],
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
  await checkCapabilities(request);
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
  return { rpc: true, privateBucket: true, capabilities: true, businessHours: true };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const workspaceOnly = process.argv.includes("--workspace-only");
    const cfg = workspaceOnly ? readWorkspaceConfig() : readConfig();
    await checkWorkspace(cfg);
    console.log("预约、管理、附件、身份映射、访客 RPC、私有桶及 09:30–18:00 营业边界只读预检通过。");
    if (cfg.anonKey && !cfg.wecomEnabled)
      console.log("已用 anon key 验证同一分支的邮箱 Auth 配置。");
    else if (workspaceOnly)
      console.log("本次检查工作区 RPC、营业边界和存储配置；未验证登录或真实消息送达。");
  } catch (e) {
    console.error(
      e instanceof TypeError || e.name === "TimeoutError"
        ? "工作区地址无效、网络不可达或请求超时"
        : e.message,
    );
    process.exitCode = 1;
  }
}
