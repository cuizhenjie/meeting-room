import { HttpError } from "./data.mjs";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

// Supabase owns user.id and app_metadata. Members can edit user_metadata themselves.
function passwordClaims(user) {
  if (typeof user?.id !== "string" || !uuid.test(user.id) || user.is_anonymous === true)
    throw new HttpError(403, "此账号无法用于成员登录");
  if (user.factors?.some((factor) => factor.status === "verified"))
    throw new HttpError(403, "此账号需要多因素验证，当前入口仅支持密码登录");
  const id = user.app_metadata?.wecom_userid;
  if (id === undefined || id === null) return { authId: user.id, legacyId: null };
  if (typeof id !== "string" || id.length === 0 || id.length > 128 ||
      /[|/\\\s\u0000-\u001f\u007f]/u.test(id) || id.toLowerCase() === "@all")
    throw new HttpError(403, "成员绑定无效，请联系管理员");
  return { authId: user.id, legacyId: id };
}

export async function passwordIdentity({ supabaseUrl, anonKey }, input, fetchImpl = fetch) {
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
  return passwordClaims(result.user);
}
