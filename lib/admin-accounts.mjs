import { HttpError, serviceHeaders } from "./data.mjs";
import { isAuthId, reauthenticate } from "./password.mjs";
import { cleanupAdmin } from "./admin-cleanup.mjs";

const memberFields = ["action", "id", "version"];
const createFields = ["action", "name", "email", "password"];
const fields = {
  create: createFields, // Existing clients use "create" for a venue administrator.
  createMember: createFields,
  grant: ["action", "id", "email"],
  reset: ["action", "id", "email", "password"],
  change: ["action", "currentPassword", "password"],
  disable: [...memberFields, "name", "replacementId"],
  previewDeleteMember: memberFields,
  deleteMember: [...memberFields, "confirmed", "stamp", "replacementId"],
};
const createsAccount = (action) => action === "createMember" || action === "create";
const isMemberDeletion = (action) => action === "previewDeleteMember" || action === "deleteMember";

const validId = (value) => typeof value === "string" && value.length > 0 &&
  value.length <= 128 && value.trim() === value && !/\p{Cc}/u.test(value) && value.isWellFormed();
const validStamp = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const validVersion = (value) => Number.isInteger(value) && value > 0 && value <= 2147483647;
const validCount = (value) => Number.isSafeInteger(value) && value >= 0;
const validReplacement = (id, actor, target) =>
  validId(id) && id !== actor && id !== target && !id.startsWith("/guest/");
const validReplacements = (ids, actor, target) => Array.isArray(ids) &&
  ids.every((id) => validReplacement(id, actor, target)) && new Set(ids).size === ids.length;

function validate(input, wecom, actor) {
  if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.action !== "string")
    throw new HttpError(400, "请提交有效的账号操作");
  const { action, name, id, email, password, currentPassword } = input;
  const keys = Object.hasOwn(fields, action) && fields[action];
  if (!keys || Object.keys(input).length !== keys.length || !keys.every((key) => Object.hasOwn(input, key)))
    throw new HttpError(400, "未知账号操作或提交的字段不正确");
  if (isMemberDeletion(action) || action === "disable") {
    if (!validId(id) || !validVersion(input.version))
      throw new HttpError(400, "请刷新后选择有效的成员");
    if (id === actor || id.startsWith("/guest/"))
      throw new HttpError(403, "不能停用或删除本人及访客账号");
    if (action === "deleteMember" && (input.confirmed !== true || !validStamp(input.stamp)))
      throw new HttpError(400, "请先核对影响范围并确认删除");
    if (action !== "previewDeleteMember" && input.replacementId !== null &&
        !validReplacement(input.replacementId, actor, id))
      throw new HttpError(400, "请选择有效的接替成员");
    if (action === "disable" && name !== null && (typeof name !== "string" || !name.isWellFormed() ||
        !name.trim() || [...name.trim()].length > 128 || /\p{Cc}/u.test(name)))
      throw new HttpError(400, "请输入不超过 128 个字符的姓名");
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
  if (!wecom && action !== "change" && (typeof email !== "string" || !email.isWellFormed() || email.length > 320 ||
      !/^[^@\s\p{Cc}]+@[^@\s\p{Cc}]+$/u.test(email.trim())))
    throw new HttpError(400, "请核对成员的登录邮箱");
  if (createsAccount(action) && (typeof name !== "string" || !name.isWellFormed() || !name.trim() ||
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

async function disableMember({ cfg, rpc }, actor, input) {
  const result = await rpc("mr_disable_member", {
    p_actor: actor, p_target: input.id, p_version: input.version, p_corp: cfg.corpId,
    p_name: input.name === null ? null : input.name.trim(), p_replacement: input.replacementId,
  });
  if (result?.ok === false && result.requiresReplacement === true &&
      validReplacements(result.replacementIds, actor, input.id))
    return { ok: false, requiresReplacement: true, replacementIds: result.replacementIds };
  if (result?.ok !== true || result.requiresReplacement === true || result.id !== input.id ||
      !validVersion(result.version) || result.version !== input.version + 1 ||
      typeof result.revoked !== "boolean" || !validCount(result.transferCount) || !validCount(result.bookingCount))
    throw new HttpError(503, "停用结果未确认，请先刷新成员列表核对");
  const { id, version, revoked, transferCount, bookingCount } = result;
  return { ok: true, id, version, revoked, transferCount, bookingCount };
}

// Only expose the confirmation summary and eligible members, never cleanup keys.
function deletePreview(result, wecom, actor, target) {
  const { stamp, impact } = result ?? {};
  const counts = ["bookingCount", "attachmentCount", "roomCount", "transferCount", "bindingCount"];
  const replacementIds = impact?.replacementIds;
  if (!validStamp(stamp) || !impact ||
      !counts.every((key) => validCount(impact[key])) ||
      typeof impact.requiresReplacement !== "boolean" || typeof impact.authRetained !== "boolean" ||
      !validReplacements(replacementIds, actor, target) || (!impact.requiresReplacement && replacementIds.length > 0) ||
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

async function deleteMember({ cfg, rpc }, actor, input, fetchImpl) {
  const confirm = input.action === "deleteMember";
  const result = await rpc("mr_delete_member", {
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
    ? "无法确认账号是否已创建，请先在工作区核对邮箱和成员记录"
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
    throw new HttpError(409, "此邮箱已有账号，请核对已有成员及其登录邮箱");
  if ([400, 422].includes(response.status))
    throw new HttpError(400, "账号服务拒绝了修改，请检查邮箱和密码要求");
  if (!response.ok || !isAuthId(user?.id)) throw uncertain;
  return user;
}

export async function manageAccount({ cfg, rpc }, actor, input, fetchImpl = fetch) {
  if (await rpc("mr_require_super", { p_actor: actor }) !== true)
    throw new HttpError(403, "仅超级管理员可管理账号");
  validate(input, cfg.wecomEnabled, actor);
  const { action, id, password, currentPassword } = input;
  if (action === "disable") return disableMember({ cfg, rpc }, actor, input);
  if (isMemberDeletion(action)) return deleteMember({ cfg, rpc }, actor, input, fetchImpl);
  const email = input.email?.trim().toLowerCase() ?? null;
  const grant = (target, name) => rpc("mr_grant_admin", {
    p_actor: actor, p_target: target, p_corp: cfg.corpId, p_name: name, p_email: email,
  });

  if (action === "grant") {
    const result = await grant(id, null);
    if (result?.id !== id)
      throw new HttpError(503, "授权结果未确认，请刷新成员列表核对权限");
    return { ok: true };
  }
  if (createsAccount(action)) {
    const user = await writeAuth(cfg, "/admin/users", { email, password, email_confirm: true }, fetchImpl);
    if (typeof user.email !== "string" || user.email.toLowerCase() !== email)
      throw new HttpError(503, "账号服务返回的邮箱与申请不一致，请先核对工作区账号");
    const name = input.name.trim();
    const admin = action === "create";
    const unconfirmed = new HttpError(409, admin
      ? "邮箱账号已创建，授权结果未确认。请刷新并核对成员和权限，勿重复创建"
      : "邮箱账号已创建，成员登记结果未确认。请刷新并核对成员和登录邮箱，勿重复创建");
    let result;
    try {
      result = admin ? await grant(user.id, name) : await rpc("mr_create_member_account", {
        p_actor: actor, p_target: user.id, p_name: name, p_email: email,
      });
    } catch {
      // The transaction may already have committed. Never undo Auth or retry automatically.
      throw unconfirmed;
    }
    if (result?.id !== user.id || (!admin && result.version !== 1)) throw unconfirmed;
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
