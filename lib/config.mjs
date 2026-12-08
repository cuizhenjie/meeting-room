import { createHmac } from "node:crypto";

function optional(env, ...names) {
  // Keep runtime credentials in the Node process. A direct reference to a
  // NEXT_PUBLIC_ variable is eligible for build-time substitution in Next.js.
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return null;
}

function required(env, ...names) {
  const value = optional(env, ...names);
  if (!value) throw new Error("缺少服务端配置 " + names[0]);
  return value;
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
      "NEXT_PUBLIC_SUPABASE_URL",
      true,
      "SUPABASE_URL",
      "SUPABASE_BASE_URL",
    ),
    serviceKey: required(
      env,
      "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE",
      "SUPABASE_SERVICE_ROLE_KEY",
      "SUPABASE_SERVICE_KEY",
      "SERVICE_ROLE_KEY",
    ),
    bucket: "meeting-attachments",
  };
}

function signingSecret(env, workspace) {
  const supplied = optional(env, "SESSION_SECRET");
  if (supplied) {
    if (Buffer.byteLength(supplied) < 32)
      throw new Error("SESSION_SECRET 至少需要 32 字节");
    return supplied;
  }
  if (Buffer.byteLength(workspace.serviceKey) < 32)
    throw new Error("服务端密钥过短，请单独配置至少 32 字节的 SESSION_SECRET");
  // Derive a stable, branch-specific signing key shared by all deployment instances.
  return createHmac("sha256", workspace.serviceKey)
    .update("meeting-room/session-signing/v1\0" + workspace.supabaseUrl)
    .digest("base64url");
}

function isPublicKey(key, anonKey) {
  if (key === anonKey || key.startsWith("sb_publishable_")) return true;
  const parts = key.split(".");
  if (parts.length !== 3) return false;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString());
    return claims.role === "anon" || claims.role === "authenticated";
  } catch {
    return false;
  }
}

export function readConfig(env = process.env) {
  const workspace = readWorkspaceConfig(env);
  const corpId = optional(env, "WECOM_CORP_ID");
  const agentId = optional(env, "WECOM_AGENT_ID");
  const secret = optional(env, "WECOM_APP_SECRET");
  const wecomEnabled = Boolean(corpId && agentId && secret);
  if (!wecomEnabled && (corpId || agentId || secret)) {
    throw new Error("企业微信配置不完整，请同时填写或全部留空 WECOM_CORP_ID、WECOM_AGENT_ID、WECOM_APP_SECRET");
  }
  if (wecomEnabled && (!/^[1-9]\d*$/.test(agentId) || !Number.isSafeInteger(Number(agentId))))
    throw new Error("WECOM_AGENT_ID 须填写自建应用的正整数 AgentId");
  if (wecomEnabled && (corpId.length > 128 || /[\s\u0000-\u001f\u007f]/u.test(corpId)))
    throw new Error("WECOM_CORP_ID 格式无效");
  const anonKey = wecomEnabled
    ? optional(env, "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_ANON_KEY")
    : required(env, "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_ANON_KEY");
  if (isPublicKey(workspace.serviceKey, anonKey)) {
    throw new Error("NEXT_PUBLIC_SUPABASE_SERVICE_ROLE 需要 Supabase 服务端密钥");
  }
  return {
    ...workspace,
    anonKey,
    publicOrigin: wecomEnabled || optional(env, "PUBLIC_ORIGIN")
      ? endpoint(env, "PUBLIC_ORIGIN", false)
      : null,
    corpId,
    agentId,
    secret,
    wecomEnabled,
    sessionSecret: signingSecret(env, workspace),
  };
}
