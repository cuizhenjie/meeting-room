import { HttpError, serviceHeaders } from "./data.mjs";
import { isAuthId, reauthenticate } from "./password.mjs";
import { cleanupAdmin } from "./admin-cleanup.mjs";

const fields = {
  create: ["action", "name", "email", "password"],
  grant: ["action", "id", "email"],
  reset: ["action", "id", "email", "password"],
  change: ["action", "currentPassword", "password"],
  previewDelete: ["action", "id", "version"],
  delete: ["action", "id", "version", "confirmed", "stamp", "replacementId"],
};

const validId = (value) => typeof value === "string" && value.length > 0 &&
  value.length <= 128 && value.trim() === value && !value.includes("\0") && value.isWellFormed();
const validStamp = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function validate(input, wecom) {
  const { action, name, id, email, password, currentPassword } = input;
  const keys = typeof action === "string" && Object.hasOwn(fields, action) && fields[action];
  if (!keys || Object.keys(input).length !== keys.length || !keys.every((key) => Object.hasOwn(input, key)))
    throw new HttpError(400, "未知账号操作或提交的字段不正确");
  if (action === "previewDelete" || action === "delete") {
    if (!validId(id) || !Number.isInteger(input.version) || input.version < 1 || input.version > 2147483647)
      throw new HttpError(400, "请刷新后选择有效的管理员");
    if (action === "delete") {
      if (input.confirmed !== true || !validStamp(input.stamp))
        throw new HttpError(400, "请先核对影响范围并确认删除");
      if (input.replacementId !== null && (!validId(input.replacementId) || input.replacementId === id))
        throw new HttpError(400, "请选择有效的接替成员");
    }
    return;
  }
  if (wecom && action !== "grant")
    throw new HttpError(403, "企业微信模式请通过企业微信管理账号和密码");
  if (action === "grant" || action === "reset") {
    if (!validId(id))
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

// Only expose the confirmation summary and eligible members, never cleanup keys.
function deletePreview({ stamp, impact } = {}, wecom, actor, target) {
  const counts = ["bookingCount", "attachmentCount", "roomCount", "transferCount", "bindingCount"];
  const replacementIds = impact?.replacementIds;
  if (!validStamp(stamp) || !impact ||
      !counts.every((key) => Number.isSafeInteger(impact[key]) && impact[key] >= 0) ||
      typeof impact.requiresReplacement !== "boolean" || typeof impact.authRetained !== "boolean" ||
      !Array.isArray(replacementIds) || (!impact.requiresReplacement && replacementIds.length > 0) ||
      !replacementIds.every((id) => validId(id) && id !== actor && id !== target && !id.startsWith("/guest/")) ||
      new Set(replacementIds).size !== replacementIds.length ||
      (impact.email !== null && (wecom || typeof impact.email !== "string")))
    throw new HttpError(503, "无法核对删除范围，请刷新后重试");
  const { requiresReplacement, email, authRetained } = impact;
  return {
    stamp,
    impact: {
      ...Object.fromEntries(counts.map((key) => [key, impact[key]])),
      requiresReplacement, replacementIds, email, authRetained,
    },
  };
}

async function deleteAdmin({ cfg, rpc }, actor, input, fetchImpl) {
  if (input.id === actor)
    throw new HttpError(403, "不能删除自己的管理员账号");
  const confirm = input.action === "delete";
  const result = await rpc("mr_delete_admin", {
    p_actor: actor, p_target: input.id, p_version: input.version, p_corp: cfg.corpId,
    p_confirm: confirm, p_stamp: confirm ? input.stamp : null,
    p_replacement: confirm ? input.replacementId : null,
  });
  if (!confirm) return deletePreview(result, cfg.wecomEnabled, actor, input.id);
  if (result?.ok !== true)
    throw new HttpError(503, "删除结果未确认，请先刷新成员列表核对");

  // The local deletion is committed. A failed cleanup must never cause the client
  // to repeat it, nor may a missing batch ID fall back to a global queue drain.
  const warnings = [];
  if (result.authRetained)
    warnings.push("已保留关联的邮箱账号，请联系工作区管理员核对。");
  if (result.batchId !== null) {
    let complete = false;
    if (isAuthId(result.batchId)) {
      try {
        const { pending } = await cleanupAdmin({ cfg, rpc }, result.batchId, fetchImpl);
        complete = pending === 0;
      } catch {
        // The task stays in the database for the maintenance command.
      }
    }
    if (!complete)
      warnings.push("部分账号或附件仍待清理，请联系工作区管理员重试清理任务。");
  }
  return warnings.length ? { ok: true, warning: warnings.join("") } : { ok: true };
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
  if (action === "previewDelete" || action === "delete")
    return deleteAdmin({ cfg, rpc }, actor, input, fetchImpl);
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
