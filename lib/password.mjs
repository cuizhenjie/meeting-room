import { HttpError } from "./data.mjs";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
export const isAuthId = (value) => typeof value === "string" && uuid.test(value);

// Supabase owns user.id and app_metadata. Members can edit user_metadata themselves.
function validateUser(user) {
  if (!isAuthId(user?.id) || user.is_anonymous === true)
    throw new HttpError(403, "此账号无法用于成员登录");
  if (user.factors?.some((factor) => factor.status === "verified"))
    throw new HttpError(403, "此账号需要多因素验证，当前入口仅支持密码登录");
  const id = user.app_metadata?.wecom_userid;
  if (id === undefined || id === null) return;
  if (typeof id !== "string" || id.length === 0 || id.length > 128 ||
      /[|/\\\s\u0000-\u001f\u007f]/u.test(id) || id.toLowerCase() === "@all")
    throw new HttpError(403, "成员绑定无效，请联系管理员");
}

// Only decode a token from the configured Auth server's direct password response.
// The database checks this session's owner and the current membership on every request.
function authSessionId(token, userId) {
  let claims;
  try {
    const parts = token.split(".");
    if (parts.length === 3)
      claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {}
  if (claims?.sub !== userId || !isAuthId(claims.session_id))
    throw new HttpError(503, "账号服务未返回有效会话，请联系管理员");
  return claims.session_id;
}

async function signIn({ supabaseUrl, anonKey }, input, fetchImpl) {
  const email = typeof input.email === "string" ? input.email.trim() : "";
  const password = input.password;
  if (!email || email.length > 320 || !email.includes("@") ||
      typeof password !== "string" || !password || password.length > 4096)
    throw new HttpError(400, "请输入邮箱和密码");

  let response;
  try {
    response = await fetchImpl(supabaseUrl + "/auth/v1/token?grant_type=password", {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new HttpError(503, "账号服务暂时不可用，请稍后重试");
  }

  if (response.status === 429)
    throw new HttpError(429, "登录请求过于频繁，请稍后重试");
  if ([400, 401, 403, 422].includes(response.status))
    throw new HttpError(401, "登录失败，请检查邮箱和密码");
  if (!response.ok)
    throw new HttpError(503, "账号服务暂时不可用，请稍后重试");
  const result = await response.json().catch(() => null);
  if (typeof result?.access_token !== "string" || !result.access_token)
    throw new HttpError(503, "账号服务返回异常，请稍后重试");
  validateUser(result.user);
  return {
    authId: result.user.id,
    sessionId: authSessionId(result.access_token, result.user.id),
    accessToken: result.access_token,
  };
}

export async function passwordIdentity(cfg, input, fetchImpl = fetch) {
  const { authId, sessionId } = await signIn(cfg, input, fetchImpl);
  return { authId, sessionId };
}

export function passwordMember(rpc, authId, sessionId) {
  return rpc("mr_password_session", { p_auth_id: authId, p_session_id: sessionId });
}

export async function reauthenticate({ cfg, rpc }, actor, account, password, fetchImpl = fetch) {
  let login;
  try {
    login = await signIn(cfg, { email: account.email, password }, fetchImpl);
  } catch (error) {
    if (error instanceof HttpError && error.status === 401)
      throw new HttpError(400, "当前密码不正确");
    throw error;
  }
  if (login.authId !== account.authId ||
      await passwordMember(rpc, login.authId, login.sessionId) !== actor)
    throw new HttpError(403, "当前登录账号与成员绑定不一致，请重新登录");
  return login.accessToken;
}
