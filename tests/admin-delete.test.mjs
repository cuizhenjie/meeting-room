import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { manageAccount } from "../lib/admin-accounts.mjs";
import { cleanupAdmin } from "../lib/admin-cleanup.mjs";
import { HttpError } from "../lib/data.mjs";

const cfg = { supabaseUrl: "https://workspace.example.test", serviceKey: "test.service.key",
  wecomEnabled: false, corpId: null };
const preview = { action: "previewDelete", id: "manager", version: 5 };
const stamp = "a".repeat(64);
const confirm = { ...preview, action: "delete", stamp, confirmed: true, replacementId: null };
const impact = {
  bookingCount: 2, attachmentCount: 1, roomCount: 1, transferCount: 1, bindingCount: 0,
  requiresReplacement: false, replacementIds: [], email: "manager@example.test", authRetained: false,
};
const batchId = randomUUID();
const auth = { id: randomUUID(), kind: "auth", key: randomUUID() };
const file = { id: randomUUID(), kind: "attachment", key: randomUUID() + "/" + randomUUID() };

function setup({ config = cfg, permitted = true, deletion, jobs = [], pending = jobs.length,
  reply = () => Response.json({}), ack = true } = {}) {
  const calls = [], requests = [];
  const rpc = async (name, params) => {
    calls.push([name, params]);
    if (name === "mr_require_super") return permitted;
    if (name === "mr_delete_admin") {
      if (deletion instanceof Error) throw deletion;
      return deletion ?? { ok: true, batchId, authRetained: false };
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

test("delete requires an explicit confirmation, current version and strict payload after super check", async () => {
  const denied = setup({ permitted: false });
  for (const input of [preview, confirm]) await assert.rejects(() => denied.run(input), { status: 403 });
  assert.ok(denied.calls.every(([name]) => name === "mr_require_super"));
  const { run, calls, requests } = setup();
  for (const input of [
    { ...preview, confirmed: true }, { ...preview, id: " " }, { ...preview, version: 0 },
    { ...preview, version: 1.5 }, { ...confirm, version: 2 ** 31 }, { ...confirm, confirmed: "true" },
    { ...confirm, stamp: "" }, { ...confirm, stamp: [stamp] }, { ...confirm, replacementId: confirm.id },
    { ...confirm, batchId }, { ...confirm, authId: auth.key },
  ]) await assert.rejects(() => run(input), { status: 400 });
  for (const input of [preview, confirm]) await assert.rejects(() => run({ ...input, id: "super" }), { status: 403 });
  assert.ok(calls.every(([name]) => name === "mr_require_super"));
  assert.equal(requests.length, 0);
});

test("previews omit private keys and stale confirmations never trigger cleanup", async () => {
  const { run, calls, requests } = setup({ deletion: { stamp, batchId, impact: { ...impact, authId: auth.key } } });
  assert.deepEqual(await run(preview), { stamp, impact });
  assert.deepEqual(calls.at(-1), ["mr_delete_admin", {
    p_actor: "super", p_target: "manager", p_version: 5, p_corp: null,
    p_confirm: false, p_stamp: null, p_replacement: null,
  }]);
  assert.equal(requests.length, 0);
  const stale = setup({ deletion: new HttpError(409, "stale") });
  await assert.rejects(() => stale.run(confirm), { status: 409 });
  assert.equal(stale.calls.length, 2);
  assert.equal(stale.requests.length, 0);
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
    ["mr_delete_admin", { p_actor: "super", p_target: "manager", p_version: 5, p_corp: null,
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
