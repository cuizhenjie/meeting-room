import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { manageAccount } from "../lib/admin-accounts.mjs";
import { cleanupAdmin } from "../lib/admin-cleanup.mjs";
import { HttpError } from "../lib/data.mjs";

const cfg = { supabaseUrl: "https://workspace.example.test", serviceKey: "test.service.key",
  wecomEnabled: false, corpId: null };
const preview = { action: "previewDeleteMember", id: "manager", version: 5 };
const stamp = "a".repeat(64);
const confirm = { ...preview, action: "deleteMember", stamp, confirmed: true, replacementId: null };
const disable = { action: "disable", id: "manager", version: 5, name: null, replacementId: null };
const disabled = { ok: true, id: "manager", version: 6, revoked: true, transferCount: 1, bookingCount: 2 };
const impact = {
  bookingCount: 2, attachmentCount: 1, roomCount: 1, transferCount: 1, bindingCount: 0,
  requiresReplacement: false, replacementIds: [], email: "manager@example.test", authRetained: false,
};
const batchId = randomUUID();
const auth = { id: randomUUID(), kind: "auth", key: randomUUID() };
const file = { id: randomUUID(), kind: "attachment", key: randomUUID() + "/" + randomUUID() };

function setup({ config = cfg, permitted = true, deletion, deactivation = disabled, jobs = [], pending = jobs.length,
  reply = () => Response.json({}), ack = true } = {}) {
  const calls = [], requests = [];
  const rpc = async (name, params) => {
    calls.push([name, params]);
    if (name === "mr_require_super") return permitted;
    if (name === "mr_disable_member") {
      if (deactivation instanceof Error) throw deactivation;
      return deactivation;
    }
    if (name === "mr_delete_member") {
      if (deletion instanceof Error) throw deletion;
      return deletion === undefined ? { ok: true, batchId, authRetained: false } : deletion;
    }
    if (name === "mr_admin_cleanup_claim") return { jobs, pending };
    if (name === "mr_admin_cleanup_done") return ack;
    throw new Error("Unexpected RPC");
  };
  const request = (url, options) => {
    requests.push({ url, ...options });
    return reply(url, options);
  };
  const services = { cfg: config, rpc };
  return {
    run: (input) => manageAccount(services, "super", input, request),
    retry: () => cleanupAdmin(services, null, request),
    calls, requests,
  };
}

test("旧版管理员删除动作在鉴权后被拒绝，不进入成员删除或清理流程", async () => {
  for (const permitted of [true, false]) {
    for (const input of [{ ...preview, action: "previewDelete" }, { ...confirm, action: "delete" }]) {
      const account = setup({ permitted, jobs: [auth] });
      await assert.rejects(() => account.run(input), { status: permitted ? 400 : 403 });
      assert.deepEqual(account.calls, [["mr_require_super", { p_actor: "super" }]]);
      assert.equal(account.requests.length, 0);
    }
  }
});

test("停用和删除成员都先鉴权，禁止操作本人、访客和伪造参数", async () => {
  const denied = setup({ permitted: false });
  const admin = setup();
  for (const input of [disable, preview, confirm]) {
    await assert.rejects(() => denied.run(input), { status: 403 });
    for (const id of ["super", "/guest/system", "/guest/123"])
      await assert.rejects(() => admin.run({ ...input, id }), { status: 403 });
    for (const bad of [{ id: " " }, { id: "\u0000" }, { version: 0 }, { version: 1.2 },
      { version: 2 ** 31 }, { p_actor: "somebody" }, { rpc: "mr_delete_admin" }])
      await assert.rejects(() => admin.run({ ...input, ...bad }), { status: 400 });
  }
  for (const input of [disable, confirm]) {
    for (const replacementId of [undefined, "manager", "super", "/guest/system", " ", 7])
      await assert.rejects(() => admin.run({ ...input, replacementId }), { status: 400 });
  }
  for (const name of [undefined, "", "  ", "a\n", "\ud800", 42, "用".repeat(129)])
    await assert.rejects(() => admin.run({ ...disable, name }), { status: 400 });
  for (const bad of [null, [], { action: "constructor" }, { ...preview, confirmed: false },
    { ...confirm, confirmed: "true" }, { ...confirm, stamp: "fake" },
    { ...disable, active: false }, { ...disable, isSuperAdmin: true }])
    await assert.rejects(() => admin.run(bad), { status: 400 });
  for (const { calls, requests } of [denied, admin]) {
    assert.ok(calls.every(([name]) => name === "mr_require_super"));
    assert.equal(requests.length, 0);
  }
});

test("停用仅调用成员事务，支持保留原名、同步改名和企业微信交接，不删除账号", async () => {
  const account = setup({ deactivation: { ...disabled, authId: auth.key, batchId } });
  assert.deepEqual(await account.run(disable), disabled);
  assert.deepEqual(account.calls, [
    ["mr_require_super", { p_actor: "super" }],
    ["mr_disable_member", { p_actor: "super", p_target: "manager", p_version: 5, p_corp: null,
      p_name: null, p_replacement: null }],
  ]);
  assert.equal(account.requests.length, 0);
  const config = { ...cfg, corpId: "corp", wecomEnabled: true };
  const employee = { ...disabled, revoked: false, transferCount: 0, bookingCount: 0 };
  const wecom = setup({ config, deactivation: employee });
  assert.deepEqual(await wecom.run({ ...disable, name: " 李华 ", replacementId: "peer" }), employee);
  assert.deepEqual(wecom.calls[1], ["mr_disable_member", {
    p_actor: "super", p_target: "manager", p_version: 5, p_corp: "corp", p_name: "李华", p_replacement: "peer",
  }]);
  assert.equal(wecom.requests.length, 0);
});

test("停用需要指定接替人时仅返回候选编号，结果不确定时不能误报已停用", async () => {
  const choose = { ok: false, requiresReplacement: true, replacementIds: ["peer"] };
  for (const replacementIds of [[], ["peer"]]) {
    const expected = { ...choose, replacementIds };
    assert.deepEqual(await setup({ deactivation: { ...expected, batchId } }).run(disable), expected);
  }
  for (const deactivation of [null, {}, { ok: true }, { ...disabled, id: "other" },
    { ...disabled, version: 5 }, { ...disabled, version: 7 }, { ...disabled, revoked: 1 },
    { ...disabled, transferCount: -1 }, { ...disabled, bookingCount: 0.5 },
    { ...choose, requiresReplacement: false }, { ...choose, ok: true },
    ...[null, "peer", ["peer", "peer"], ["super"], ["manager"], ["/guest/hide"], [null]]
      .map((replacementIds) => ({ ...choose, replacementIds }))]) {
    const account = setup({ deactivation });
    await assert.rejects(() => account.run(disable), { status: 503 });
    assert.equal(account.calls.length, 2);
    assert.equal(account.requests.length, 0);
  }
  const stale = setup({ deactivation: new HttpError(409, "stale") });
  await assert.rejects(() => stale.run(disable), { status: 409 });
});

test("成员删除预览与确认走专用 RPC，只有确认成功才触发该批清理", async () => {
  const read = setup({ deletion: { stamp, impact: { ...impact, authId: auth.key }, batchId } });
  assert.deepEqual(await read.run(preview), { stamp, impact });
  assert.deepEqual(read.calls.slice(1), [["mr_delete_member", {
    p_actor: "super", p_target: "manager", p_version: 5, p_corp: null,
    p_confirm: false, p_stamp: null, p_replacement: null,
  }]]);
  assert.equal(read.requests.length, 0);
  for (const [input, deletion, status] of [
    [preview, null, 503], [confirm, { ok: false, batchId }, 503],
    [preview, new HttpError(403, "管理员不能直接删除"), 403],
    [confirm, new HttpError(403, "管理员不能直接删除"), 403],
    [confirm, new HttpError(409, "stale"), 409],
  ]) {
    const failed = setup({ deletion, jobs: [auth] });
    await assert.rejects(() => failed.run(input), { status });
    assert.equal(failed.calls.length, 2);
    assert.equal(failed.requests.length, 0);
  }
  const remove = setup({ jobs: [auth] });
  assert.deepEqual(await remove.run(confirm), { ok: true });
  assert.deepEqual(remove.calls.slice(1), [
    ["mr_delete_member", { p_actor: "super", p_target: "manager", p_version: 5, p_corp: null,
      p_confirm: true, p_stamp: stamp, p_replacement: null }],
    ["mr_admin_cleanup_claim", { p_batch: batchId }],
    ["mr_admin_cleanup_done", { p_ids: [auth.id] }],
  ]);
  assert.equal(remove.requests.length, 1);
  assert.equal(remove.requests[0].url, cfg.supabaseUrl + "/auth/v1/admin/users/" + auth.key);
});

test("删除成员必须明确确认并携带预览凭据，不允许客户端指定清理对象", async () => {
  const { run, calls, requests } = setup();
  for (const input of [
    { ...preview, confirmed: true }, { ...preview, action: "deleteMember" },
    { ...confirm, confirmed: false }, { ...confirm, stamp: "" }, { ...confirm, stamp: [stamp] },
    { ...confirm, batchId }, { ...confirm, authId: auth.key },
  ]) await assert.rejects(() => run(input), { status: 400 });
  assert.ok(calls.every(([name]) => name === "mr_require_super"));
  assert.equal(requests.length, 0);
});

test("previews require an explicit list of eligible replacement members", async () => {
  const read = (replacementIds, requiresReplacement = true) =>
    setup({ deletion: { stamp, impact: { ...impact, requiresReplacement, replacementIds } } }).run(preview);
  for (const ids of [[], ["alternate", "backup"]])
    assert.deepEqual((await read(ids)).impact.replacementIds, ids);
  for (const ids of [undefined, null, "alternate", [null], [42], [" "], ["super"], [preview.id],
    ["/guest/system"], ["alternate", "alternate"]])
    await assert.rejects(() => read(ids), { status: 503 });
  await assert.rejects(() => read(["alternate"], false), { status: 503 });
});

test("confirmed deletion cleans only the exact committed object keys and Auth UUID", async () => {
  const { run, calls, requests } = setup({ jobs: [file, auth], reply: (url) =>
    Response.json(url.includes("/storage/") ? [{ name: file.key }] : {}) });
  assert.deepEqual(await run({ ...confirm, replacementId: "alternate" }), { ok: true });
  assert.deepEqual(calls.slice(1), [
    ["mr_delete_member", { p_actor: "super", p_target: "manager", p_version: 5, p_corp: null,
      p_confirm: true, p_stamp: stamp, p_replacement: "alternate" }],
    ["mr_admin_cleanup_claim", { p_batch: batchId }],
    ["mr_admin_cleanup_done", { p_ids: [file.id, auth.id] }],
  ]);
  assert.equal(requests.length, 2);
  for (const r of requests) {
    assert.equal(r.method, "DELETE");
    assert.equal(r.headers.Authorization, "Bearer " + cfg.serviceKey);
    assert.equal(r.headers.apikey, cfg.serviceKey);
    assert.equal(r.cache, "no-store");
    assert.equal(r.redirect, "error");
    assert.ok(r.signal);
  }
  assert.equal(requests[0].url, cfg.supabaseUrl + "/storage/v1/object/meeting-attachments");
  assert.deepEqual(JSON.parse(requests[0].body), { prefixes: [file.key] });
  assert.equal(requests[1].url, cfg.supabaseUrl + "/auth/v1/admin/users/" + auth.key);
  assert.deepEqual(JSON.parse(requests[1].body), { should_soft_delete: false });
});

test("WeCom uses the current corporate identity and never deletes an Auth account", async () => {
  const config = { ...cfg, wecomEnabled: true, corpId: "corp" };
  const { run, calls, requests } = setup({ config, jobs: [auth] });
  assert.ok((await run(confirm)).warning);
  assert.equal(calls[1][1].p_corp, config.corpId);
  assert.equal(requests.length, 0);
  const retained = setup({ deletion: { ok: true, batchId: null, authRetained: true } });
  assert.match((await retained.run(confirm)).warning, /保留/);
  assert.equal(retained.calls.length, 2);
});

test("deferred, failed or unacknowledged cleanup returns a safe post-commit warning", async () => {
  for (const options of [
    { pending: 1 },
    { deletion: { ok: true, batchId: "invalid", authRetained: false } },
    { jobs: [{ ...file, key: "../other-bucket" }] },
    { jobs: [auth], reply: () => { throw new Error(cfg.serviceKey); } },
    { jobs: [auth], reply: () => Response.json({ id: randomUUID() }) },
    { jobs: [auth], reply: () => Response.json({ error: cfg.serviceKey }, { status: 404 }) },
    { jobs: [auth], ack: false },
  ]) {
    const current = setup(options);
    const output = await current.run(confirm);
    assert.ok(output.ok && output.warning);
    assert.ok(!JSON.stringify(output).includes(cfg.serviceKey));
    if (options.deletion) assert.equal(current.calls.length, 2);
    if (options.jobs?.[0]?.kind === "attachment") assert.equal(current.requests.length, 0);
  }
});

test("retry handles missing users and objects, but never acknowledges partial or unrelated failures", async () => {
  const missing = { ...file, id: randomUUID(), key: randomUUID() + "/" + randomUUID() };
  const failed = { ...file, id: randomUUID(), key: randomUUID() + "/" + randomUUID() };
  const { retry, calls } = setup({ jobs: [file, auth, missing, failed], reply: (url, options) => {
    if (url.includes("/auth/")) return Response.json({ error_code: "user_not_found" }, { status: 404 });
    if (options.method === "DELETE") return Response.json([{ name: file.key }]);
    if (url.endsWith(missing.key)) return Response.json({ code: "NoSuchKey" }, { status: 404 });
    return Response.json({ code: "NoSuchBucket" }, { status: 404 });
  } });
  assert.deepEqual(await retry(), { removed: 3, failed: 1, pending: 1 });
  assert.deepEqual(calls[0], ["mr_admin_cleanup_claim", { p_batch: null }]);
  assert.deepEqual(calls[1][1].p_ids.sort(), [file.id, auth.id, missing.id].sort());
});
