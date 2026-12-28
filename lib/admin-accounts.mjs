import { HttpError, serviceHeaders } from "./data.mjs";
import { isAuthId, reauthenticate } from "./password.mjs";

const fields = {
  create: ["action", "name", "email", "password"],
  grant: ["action", "id", "email"],
  reset: ["action", "id", "email", "password"],
  change: ["action", "currentPassword", "password"],
};

function validate(input, wecom) {
  const { action, name, id, email, password, currentPassword } = input;
  const keys = typeof action === "string" && Object.hasOwn(fields, action) && fields[action];
  if (!keys || Object.keys(input).length !== keys.length || !keys.every((key) => Object.hasOwn(input, key)))
    throw new HttpError(400, "未知账号操作或提交的字段不正确");
  if (wecom && action !== "grant")
    throw new HttpError(403, "企业微信模式请通过企业微信管理账号和密码");
  if (action === "grant" || action === "reset") {
    if (typeof id !== "string" || !id || id.trim() !== id || id.length > 128 || id.includes("\0"))
      throw new HttpError(400, "请选择有效成员");
  }
  if (wecom && email !== null)
    throw new HttpError(400, "企业微信授权无需填写邮箱");
  if (!wecom && action !== "change" && (typeof email !== "string" || email.length > 320 ||
      !/^[^@\s\p{Cc}]+@[^@\s\p{Cc}]+$/u.test(email.trim())))
    throw new HttpError(400, "请核对成员的登录邮箱");
  if (action === "create" && (typeof name !== "string" || !name.trim() ||
      name.trim().length > 128 || /\p{Cc}/u.test(name)))
    throw new HttpError(400, "请输入不超过 128 个字符的姓名");
  if (action === "grant") return;
  if (typeof password !== "string" || !password.trim() || password.includes("\0") ||
      !password.isWellFormed() || [...password].length < 12 || Buffer.byteLength(password) > 72)
    throw new HttpError(400, "新密码至少 12 个字符，最多 72 字节，不能全为空白");
  if (action === "change") {
    if (typeof currentPassword !== "string" || !currentPassword || currentPassword.length > 4096)
      throw new HttpError(400, "请输入当前密码");
    if (password === currentPassword)
      throw new HttpError(400, "新密码不能与当前密码相同");
  }
}

// Never forward Auth response bodies or diagnostics to the browser. A timeout after
// submission can mean the change committed, so do not automatically retry it.
async function writeAuth(cfg, path, body, fetchImpl, token) {
  const creating = path === "/admin/users";
  const headers = token
    ? { apikey: cfg.anonKey, Authorization: "Bearer " + token }
    : serviceHeaders(cfg.serviceKey);
  const uncertain = new HttpError(503, creating
    ? "无法确认账号是否已创建，请先在工作区核对邮箱和授权状态"
    : "无法确认密码是否已更新，请先核对登录结果");
  let response;
  try {
    response = await fetchImpl(cfg.supabaseUrl + "/auth/v1" + path, {
      method: creating ? "POST" : "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify(body),
    });
  } catch {
    throw uncertain;
  }
  const user = await response.json().catch(() => null);
  if (response.status === 429)
    throw new HttpError(429, "账号操作过于频繁，请稍后重试");
  if (creating && (response.status === 409 || ["email_exists", "user_already_exists"].includes(user?.error_code)))
    throw new HttpError(409, "此邮箱已有账号，请核对已有成员并为其授权");
  if ([400, 422].includes(response.status))
    throw new HttpError(400, "账号服务拒绝了修改，请检查邮箱和密码要求");
  if (!response.ok || !isAuthId(user?.id)) throw uncertain;
  return user;
}

export async function manageAccount({ cfg, rpc }, actor, input, fetchImpl = fetch) {
  if (await rpc("mr_require_super", { p_actor: actor }) !== true)
    throw new HttpError(403, "仅超级管理员可管理账号");
  validate(input, cfg.wecomEnabled);
  const { action, id, password, currentPassword } = input;
  const email = input.email?.trim().toLowerCase() ?? null;
  const grant = (target, name) => rpc("mr_grant_admin", {
    p_actor: actor, p_target: target, p_corp: cfg.corpId, p_name: name, p_email: email,
  });

  if (action === "grant") {
    await grant(id, null);
    return { ok: true };
  }
  if (action === "create") {
    const user = await writeAuth(cfg, "/admin/users", { email, password, email_confirm: true }, fetchImpl);
    if (typeof user.email !== "string" || user.email.toLowerCase() !== email)
      throw new HttpError(503, "账号服务返回的邮箱与申请不一致，请先核对工作区账号");
    try {
      await grant(user.id, input.name.trim());
    } catch {
      // An RPC timeout may have lost the acknowledgement after a successful grant.
      throw new HttpError(409, "邮箱账号已创建，授权结果未确认。请刷新并核对成员和权限，勿重复创建");
    }
    return { ok: true };
  }

  const own = action === "change";
  if (!own && id === actor)
    throw new HttpError(403, "请通过修改本人密码操作");
  const params = { p_actor: actor, p_target: own ? actor : id, p_action: action };
  const account = await rpc("mr_password_target", params);
  if (!isAuthId(account?.authId) || typeof account.email !== "string" || !account.email ||
      (!own && account.email.toLowerCase() !== email))
    throw new HttpError(409, "成员账号已变化，请刷新后重新核对");
  let updated;
  if (own) {
    const token = await reauthenticate({ cfg, rpc }, actor, account, currentPassword, fetchImpl);
    updated = await writeAuth(cfg, "/user", { password, current_password: currentPassword }, fetchImpl, token);
  } else {
    updated = await writeAuth(cfg, "/admin/users/" + account.authId, { password }, fetchImpl);
  }
  if (updated.id !== account.authId)
    throw new HttpError(503, "无法确认改密账号，请联系工作区管理员核对");

  const result = own ? { ok: true, reauthenticate: true } : { ok: true };
  try {
    if (await rpc("mr_record_password_action", params) !== true)
      throw new Error("Missing audit acknowledgement");
  } catch {
    console.error("密码已更新，账号操作审计未能确认");
    result.warning = "密码已更新，操作记录未能确认，请联系工作区管理员核对。";
  }
  return result;
}
