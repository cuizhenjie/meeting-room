import { HttpError } from "./data.mjs";

const fields = ["id", "menuVersion", "menuKeys"];
const menus = new Set(["overview", "sites", "rooms", "members", "bookings", "audit"]);
const validVersion = (version) => Number.isInteger(version) && version >= 1 && version <= 2147483647;

function validMenus(keys) {
  return Array.isArray(keys) && keys.length <= menus.size &&
    new Set(keys).size === keys.length && keys.every((key) => menus.has(key));
}

export async function setAdminMenus({ rpc }, actor, input) {
  if (await rpc("mr_require_super", { p_actor: actor }) !== true)
    throw new HttpError(403, "仅超级管理员可以配置菜单权限");
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length !== fields.length || !fields.every((key) => Object.hasOwn(input, key)))
    throw new HttpError(400, "菜单权限提交的字段不正确");

  const { id, menuVersion, menuKeys } = input;
  if (typeof id !== "string" || !id || id.length > 128 || id.trim() !== id ||
      id.includes("\0") || !id.isWellFormed() || id.startsWith("/guest/") || !validVersion(menuVersion))
    throw new HttpError(400, "请刷新后选择有效的管理员");
  if (id === actor) throw new HttpError(403, "不能修改自己的菜单权限");
  if (!validMenus(menuKeys)) throw new HttpError(400, "请选择有效且不重复的菜单");

  // The RPC rechecks both roles and the menu version in the write transaction.
  const result = await rpc("mr_set_admin_menus", {
    p_actor: actor, p_target: id, p_version: menuVersion, p_menus: menuKeys,
  });
  if (result?.id !== id || !validVersion(result.menuVersion) ||
      (result.menuVersion !== menuVersion && result.menuVersion !== menuVersion + 1) ||
      !validMenus(result.menuKeys) || result.menuKeys.length !== menuKeys.length ||
      !menuKeys.every((key) => result.menuKeys.includes(key)))
    throw new HttpError(503, "无法确认菜单权限保存结果，请刷新后核对");
  return { id, menuVersion: result.menuVersion, menuKeys: result.menuKeys };
}
