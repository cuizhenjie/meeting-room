function required(env, ...names) {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  throw new Error("缺少服务端配置 " + names[0]);
}
function endpoint(env, name, allowPath, ...alternates) {
  const url = new URL(required(env, name, ...alternates));
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (!allowPath && url.pathname !== "/")
  ) {
    throw new Error(name + " 应为有效 HTTPS 地址，本地联调可使用回环地址");
  }
  return url.href.replace(/\/+$/, "");
}
export function readWorkspaceConfig(env = process.env) {
  return {
    supabaseUrl: endpoint(
      env,
      "SUPABASE_URL",
      true,
      "SUPABASE_BASE_URL",
      "NEXT_PUBLIC_SUPABASE_URL",
    ),
    serviceKey: required(
      env,
      "SUPABASE_SERVICE_ROLE_KEY",
      "SUPABASE_SERVICE_KEY",
      "SERVICE_ROLE_KEY",
    ),
    bucket: "meeting-attachments",
  };
}
export function readConfig(env = process.env) {
  const sessionSecret = required(env, "SESSION_SECRET");
  if (Buffer.byteLength(sessionSecret) < 32)
    throw new Error("SESSION_SECRET 至少需要 32 字节");
  return {
    ...readWorkspaceConfig(env),
    publicOrigin: endpoint(env, "PUBLIC_ORIGIN", false),
    corpId: required(env, "WECOM_CORP_ID"),
    agentId: required(env, "WECOM_AGENT_ID"),
    secret: required(env, "WECOM_APP_SECRET"),
    sessionSecret,
  };
}
