import assert from "node:assert/strict";
import test from "node:test";
import { manageAccount } from "../lib/admin-accounts.mjs";
import { HttpError } from "../lib/data.mjs";
import { passwordIdentity } from "../lib/password.mjs";
import { sessionClaims, setSession, sign } from "../lib/tickets.mjs";

const cfg = {
  supabaseUrl: "https://gateway.example.test/branch-a", anonKey: "anon-fixture",
  serviceKey: "service.jwt.fixture", wecomEnabled: false, corpId: null,
};
const input = { email: " member@example.test ", password: " fixture pass " };
const uuid = "0cb1d4eb-a512-4d64-950d-75a44c54a92e";
const sessionId = "b417d1eb-f4b1-492f-871f-e5ea49d21452";
const jwt = (claims) => "header." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".signature";
const accessToken = jwt({ session_id: sessionId, sub: uuid });
const token = (user) => Response.json({ access_token: accessToken, user });
const signIn = (user) => passwordIdentity(cfg, input, () => token(user));

test("password login preserves the workspace prefix and sends only the public key and credentials to Auth", async () => {
  const actor = await passwordIdentity(cfg, { ...input, actor: "other-member" }, (url, options) => {
    assert.equal(url, cfg.supabaseUrl + "/auth/v1/token?grant_type=password");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.apikey, cfg.anonKey);
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), { email: input.email.trim(), password: input.password });
    return token({ id: uuid, app_metadata: { wecom_userid: "approved-member" }, user_metadata: { wecom_userid: "other-member" } });
  });
  assert.deepEqual(actor, { authId: uuid, sessionId });
});

test("password login falls back only to the authenticated UUID and ignores user-controlled claims", async () => {
  assert.deepEqual(await signIn({ id: uuid, email: "admin@example.test", user_metadata: { wecom_userid: "other-member" } }), { authId: uuid, sessionId });
  for (const user of [
    { id: "employee", app_metadata: { wecom_userid: "other-member" } },
    { id: [uuid] },
    { id: uuid, is_anonymous: true },
    { id: uuid, app_metadata: { wecom_userid: "@all" } },
    { id: uuid, app_metadata: { wecom_userid: 123 } },
    { id: uuid, factors: [{ status: "verified" }] },
  ]) await assert.rejects(() => signIn(user), { status: 403 });
});

test("password login sanitizes upstream errors and preserves rate limiting", async () => {
  for (const [upstream, expected] of [[400, 401], [422, 401], [429, 429], [500, 503]]) {
    await assert.rejects(
      () => passwordIdentity(cfg, input, () => Response.json({ error: "sensitive diagnostic" }, { status: upstream })),
      (err) => err.status === expected && !err.message.includes("sensitive"),
    );
  }
  await assert.rejects(() => passwordIdentity(cfg, input, () => Response.json({ user: { id: uuid } })), { status: 503 });
  for (const bad of ["invalid", "x.invalid.y", jwt({ sub: uuid }), jwt({ session_id: sessionId, sub: sessionId })])
    await assert.rejects(() => passwordIdentity(cfg, input, () => Response.json({ access_token: bad, user: { id: uuid } })), { status: 503 });
  await assert.rejects(() => passwordIdentity(cfg, { ...input, password: "" }, () => assert.fail()), { status: 400 });
});

test("sessions are bound to the active provider and login identifiers; legacy tickets must sign in again", () => {
  const secret = "provider-test";
  let cookie;
  const response = { cookies: { set: (_, token) => { cookie = token; } } };
  for (const provider of ["wecom:corp-a", "password"]) {
    const password = provider === "password";
    setSession(response, "employee", secret, provider, password ? uuid : "external-id", password ? sessionId : undefined);
    assert.equal(sessionClaims(cookie, secret, provider)?.user, "employee");
    assert.equal(sessionClaims(cookie, secret, provider)?.sessionId, password ? sessionId : undefined);
    assert.equal(sessionClaims(cookie, secret, "wecom:corp-b"), null);
    assert.equal(sessionClaims(cookie, secret, provider === "password" ? "wecom:corp-a" : "password"), null);
  }
  const legacy = sign({ kind: "session", user: "legacy", exp: Date.now() + 60000 }, secret);
  assert.equal(sessionClaims(legacy, secret, "wecom:corp-a"), null);
  assert.equal(sessionClaims(legacy, secret, "password"), null);
  const oldPassword = sign({ kind: "session", provider: "password", user: "legacy", exp: Date.now() + 60000 }, secret);
  assert.equal(sessionClaims(oldPassword, secret, "password"), null);
});

const actor = "super-admin";
const email = "member@example.test";
const password = "无空白裁剪 Secret 1234 ";
const create = { action: "create", name: "新管理员", email, password };
const createMember = { action: "createMember", name: "新成员", email, password };
const reset = { action: "reset", id: "employee", email, password };
const change = { action: "change", currentPassword: "existing password", password };
const grant = { action: "grant", id: "employee", email };

function accounts({ config = cfg, overrides = {}, auth = () => assert.fail("unexpected Auth request") } = {}) {
  const calls = [];
  const handlers = {
    mr_require_super: () => true,
    mr_create_member_account: ({ p_target }) => ({ id: p_target, version: 1 }),
    mr_grant_admin: ({ p_target }) => ({ id: p_target }),
    mr_password_target: () => ({ authId: uuid, email }),
    mr_password_session: () => actor,
    mr_record_password_action: () => true,
    ...overrides,
  };
  const rpc = async (name, params) => {
    calls.push([name, params]);
    return handlers[name](params);
  };
  return { run: (input) => manageAccount({ cfg: config, rpc }, actor, input, auth), calls };
}

test("account mutations require super admin before Auth, reject extra fields and protect own reset", async () => {
  const denied = accounts({ overrides: { mr_require_super: () => { throw new HttpError(403, "denied"); } } });
  for (const input of [grant, create, createMember, reset, change])
    await assert.rejects(() => denied.run(input), { status: 403 });
  assert.ok(denied.calls.every(([name]) => name === "mr_require_super"));
  const { run, calls } = accounts();
  for (const input of [
    { ...grant, isSuperAdmin: true }, { ...grant, action: "__proto__" }, { ...grant, action: ["grant"] },
    { ...reset, authId: uuid }, { ...change, id: actor }, { ...create, email: "wrong email" },
    { ...create, name: "\t" }, { ...change, currentPassword: password }, { ...reset, password: "短" },
    { ...reset, password: " ".repeat(12) }, { ...reset, password: "汉".repeat(25) },
    { ...create, password: "😀".repeat(7) }, { action: "grant", id: grant.id },
  ]) await assert.rejects(() => run(input), { status: 400 });
  await assert.rejects(() => run({ ...reset, id: actor }), { status: 403 });
  assert.ok(calls.every(([name]) => name === "mr_require_super"));
});

test("both account types reject invalid identity, password and client-supplied permissions before Auth", async () => {
  const { run, calls } = accounts();
  for (const account of [createMember, create]) {
    for (const patch of [
      { id: uuid }, { isAdmin: true }, { isSuperAdmin: true }, { role: "admin" },
      { name: " " }, { name: "a".repeat(129) }, { name: "bad\ud800" },
      { email: "invalid" }, { email: "bad\ud800@example.test" },
      { password: "short" }, { password: "汉".repeat(25) }, { password: " ".repeat(12) },
    ]) await assert.rejects(() => run({ ...account, ...patch }), { status: 400 });
  }
  assert.ok(calls.every(([name]) => name === "mr_require_super"));
});

test("WeCom grants are restricted to configured corp without password or email operations", async () => {
  const { run, calls } = accounts({ config: { ...cfg, wecomEnabled: true, corpId: "corp" } });
  for (const input of [create, createMember, reset, change])
    await assert.rejects(() => run(input), { status: 403 });
  await assert.rejects(() => run(grant), { status: 400 });
  assert.deepEqual(await run({ ...grant, email: null }), { ok: true });
  assert.deepEqual(calls.at(-1), ["mr_grant_admin", {
    p_actor: actor, p_target: grant.id, p_corp: "corp", p_name: null, p_email: null,
  }]);
});

test("grant requires confirmation of the selected member and leaves Auth unchanged", async () => {
  const { run, calls } = accounts({ overrides: { mr_grant_admin: () => ({ id: "someone-else" }) } });
  await assert.rejects(() => run(grant), { status: 503, message: /授权结果未确认/ });
  assert.deepEqual(calls.map(([name]) => name), ["mr_require_super", "mr_grant_admin"]);
});

test("new administrator creation uses the confirmed Auth UUID and grants without passing secrets to SQL", async () => {
  const { run, calls } = accounts({ auth: (url, options) => {
    assert.equal(url, cfg.supabaseUrl + "/auth/v1/admin/users");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.apikey, cfg.serviceKey);
    assert.equal(options.headers.Authorization, "Bearer " + cfg.serviceKey);
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.deepEqual(JSON.parse(options.body), { email, password, email_confirm: true });
    return Response.json({ id: uuid, email });
  } });
  assert.deepEqual(await run(create), { ok: true });
  assert.deepEqual(calls, [
    ["mr_require_super", { p_actor: actor }],
    ["mr_grant_admin", { p_actor: actor, p_target: uuid, p_corp: null, p_name: create.name, p_email: email }],
  ]);
});

test("new ordinary members use the Auth UUID and never request administrator access", async () => {
  const { run, calls } = accounts({ auth: (url, options) => {
    assert.equal(url, cfg.supabaseUrl + "/auth/v1/admin/users");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.apikey, cfg.serviceKey);
    assert.deepEqual(JSON.parse(options.body), { email, password, email_confirm: true });
    return Response.json({ id: uuid, email });
  } });
  assert.deepEqual(await run({ ...createMember, name: " 新成员 ", email: " MEMBER@example.test " }), { ok: true });
  assert.deepEqual(calls, [
    ["mr_require_super", { p_actor: actor }],
    ["mr_create_member_account", { p_actor: actor, p_target: uuid, p_name: createMember.name, p_email: email }],
  ]);
});

test("unknown Auth outcomes and duplicate email never overwrite another user or leak diagnostics", async () => {
  for (const [status, response] of [
    [409, () => Response.json({ error_code: "email_exists", msg: password }, { status: 422 })],
    [429, () => Response.json({ msg: password }, { status: 429 })],
    [503, () => Response.json({ id: uuid, email: "other@example.test" })],
    [503, () => Response.json({ id: "bad-id", email })],
    [503, () => { throw new Error(password); }],
  ]) {
    for (const account of [createMember, create]) {
      const { run, calls } = accounts({ auth: response });
      await assert.rejects(() => run(account), (e) => e.status === status && !e.message.includes(password));
      assert.deepEqual(calls, [["mr_require_super", { p_actor: actor }]]);
    }
  }
});

test("unconfirmed role-specific creation never retries, deletes Auth, or exposes RPC errors", async () => {
  for (const [account, rpc, message] of [
    [createMember, "mr_create_member_account", /邮箱账号已创建，成员登记结果未确认/],
    [create, "mr_grant_admin", /邮箱账号已创建，授权结果未确认/],
  ]) {
    const badResults = [null, { id: sessionId, version: 1 }, new Error(password)];
    if (account === createMember) badResults.push({ id: uuid }, { id: uuid, version: 2 });
    for (const result of badResults) {
      const writes = [];
      const { run, calls } = accounts({
        auth: (_url, options) => {
          writes.push(options.method);
          return Response.json({ id: uuid, email });
        },
        overrides: { [rpc]: () => {
          if (result instanceof Error) throw result;
          return result;
        } },
      });
      await assert.rejects(() => run(account), (e) =>
        e.status === 409 && message.test(e.message) && !e.message.includes(password));
      assert.deepEqual(writes, ["POST"]);
      assert.deepEqual(calls.map(([name]) => name), ["mr_require_super", rpc]);
    }
  }
});

test("password reset targets the verified member UUID and audits without password or service key", async () => {
  const { run, calls } = accounts({ auth: (url, options) => {
    assert.equal(url, cfg.supabaseUrl + "/auth/v1/admin/users/" + uuid);
    assert.equal(options.method, "PUT");
    assert.equal(options.headers.apikey, cfg.serviceKey);
    assert.deepEqual(JSON.parse(options.body), { password });
    return Response.json({ id: uuid, email });
  } });
  await assert.rejects(() => run({ ...reset, email: "stale@example.test" }), { status: 409 });
  assert.deepEqual(await run(reset), { ok: true });
  const expected = { p_actor: actor, p_target: reset.id, p_action: "reset" };
  assert.deepEqual(calls.slice(-2), [["mr_password_target", expected], ["mr_record_password_action", expected]]);
});

test("self change uses a fresh matching session and user token, rejecting wrong password or identity", async () => {
  const wrong = accounts({ auth: () => Response.json({ msg: password }, { status: 400 }) });
  await assert.rejects(() => wrong.run(change), { status: 400, message: "当前密码不正确" });
  for (const overrides of [
    { mr_password_target: () => ({ authId: sessionId, email }) },
    { mr_password_session: () => "another-member" },
  ]) {
    const mismatch = accounts({ overrides, auth: (_url, options) => {
      assert.equal(options.method, "POST");
      return token({ id: uuid });
    } });
    await assert.rejects(() => mismatch.run(change), { status: 403 });
  }
  const { run, calls } = accounts({ auth: (url, options) => {
    assert.equal(options.headers.apikey, cfg.anonKey);
    if (options.method === "POST") {
      assert.deepEqual(JSON.parse(options.body), { email, password: change.currentPassword });
      return token({ id: uuid });
    }
    assert.equal(url, cfg.supabaseUrl + "/auth/v1/user");
    assert.equal(options.method, "PUT");
    assert.equal(options.headers.Authorization, "Bearer " + accessToken);
    assert.deepEqual(JSON.parse(options.body), { password, current_password: change.currentPassword });
    return Response.json({ id: uuid, email });
  } });
  assert.deepEqual(await run(change), { ok: true, reauthenticate: true });
  assert.deepEqual(calls.slice(-2), [
    ["mr_password_session", { p_auth_id: uuid, p_session_id: sessionId }],
    ["mr_record_password_action", { p_actor: actor, p_target: actor, p_action: "change" }],
  ]);
});

test("successful password changes stay committed when audit acknowledgement is lost", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { run } = accounts({
    overrides: { mr_record_password_action: () => { throw new Error(password); } },
    auth: (_url, options) => options.method === "POST" ? token({ id: uuid }) : Response.json({ id: uuid }),
  });
  const result = await run(change);
  assert.ok(result.ok && result.reauthenticate);
  assert.match(result.warning, /密码已更新/);
  assert.equal(log.mock.callCount(), 1);
  assert.ok(!JSON.stringify([result, log.mock.calls[0].arguments]).includes(password));
});
