import test from "node:test";
import assert from "node:assert/strict";
import { setAdminMenus } from "../lib/admin-menus.mjs";
import { HttpError } from "../lib/data.mjs";

const input = { id: "manager", menuVersion: 3, menuKeys: ["rooms", "overview"] };
const saved = { id: "manager", menuVersion: 4, menuKeys: ["overview", "rooms"] };

function setup({ permitted = true, result = saved } = {}) {
  const calls = [];
  const rpc = async (name, params) => {
    calls.push([name, params]);
    if (name === "mr_require_super") return permitted;
    assert.equal(name, "mr_set_admin_menus");
    if (result instanceof Error) throw result;
    return result;
  };
  return { calls, run: (body) => setAdminMenus({ rpc }, "super", body) };
}

test("仅会话中的超级管理员可配置他人菜单，禁止伪造操作者和附加字段", async () => {
  for (const permitted of [false, null, "true"]) {
    const denied = setup({ permitted });
    await assert.rejects(denied.run(input), { status: 403 });
    assert.deepEqual(denied.calls, [["mr_require_super", { p_actor: "super" }]]);
  }
  const { run, calls } = setup();
  await assert.rejects(run({ ...input, id: "super" }), { status: 403 });
  for (const body of [null, [], {}, { ...input, actor: "other" }, { ...input, isSuperAdmin: true },
    { id: input.id, menuVersion: 3 }, { id: input.id, version: 3, menuKeys: [] }])
    await assert.rejects(run(body), { status: 400 });
  assert.ok(calls.every(([name]) => name === "mr_require_super"));
});

test("校验目标、整数版本和六项菜单白名单，错误输入不调用写入接口", async () => {
  const { run, calls } = setup();
  for (const id of [null, "", " member", "a\0b", "a".repeat(129), "\ud800", "/guest/system"])
    await assert.rejects(run({ ...input, id }), { status: 400 });
  for (const menuVersion of [null, 0, -1, 1.1, "3", 2 ** 31])
    await assert.rejects(run({ ...input, menuVersion }), { status: 400 });
  for (const menuKeys of [null, "rooms", {}, [""], ["rooms", "rooms"], [null], [["rooms"]],
    ["permissions"], ["review"], ["Rooms"], ["__proto__"], ["bookings", "unknown"]])
    await assert.rejects(run({ ...input, menuKeys }), { status: 400 });
  assert.ok(calls.every(([name]) => name === "mr_require_super"));
});

test("传递会话、目标和版本，仅返回数据库确认的菜单和版本，允许空选及不变更", async () => {
  for (const result of [saved, { ...input, menuKeys: [] },
    { ...saved, menuKeys: ["overview", "sites", "rooms", "members", "bookings", "audit"] }]) {
    const { run, calls } = setup({ result: { ...result, privateField: "internal" } });
    const menuKeys = result === saved ? input.menuKeys : result.menuKeys;
    assert.deepEqual(await run({ ...input, menuKeys }), result);
    assert.deepEqual(calls, [
      ["mr_require_super", { p_actor: "super" }],
      ["mr_set_admin_menus", { p_actor: "super", p_target: "manager", p_version: 3, p_menus: menuKeys }],
    ]);
  }
});

test("保留事务中的权限和版本冲突，未经确认或不匹配的结果不报成功", async () => {
  for (const status of [403, 409]) {
    const error = new HttpError(status, "权限或版本变化");
    await assert.rejects(setup({ result: error }).run(input), error);
  }
  for (const result of [null, {}, { ...saved, id: "other" }, { ...saved, menuVersion: 2 },
    { ...saved, menuVersion: 5 }, { ...saved, menuKeys: ["overview", "audit"] }, { ...saved, menuKeys: [] }])
    await assert.rejects(setup({ result }).run(input), { status: 503 });
});
