import assert from "node:assert/strict";
import test from "node:test";
import { passwordIdentity } from "../lib/password.mjs";
import { sessionClaims, setSession, sign } from "../lib/tickets.mjs";

const cfg = { supabaseUrl: "https://gateway.example.test/branch-a", anonKey: "anon-fixture" };
const input = { email: " member@example.test ", password: " fixture pass " };
const uuid = "0cb1d4eb-a512-4d64-950d-75a44c54a92e";
const token = (user) => Response.json({ access_token: "test-token", user });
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
  assert.deepEqual(actor, { authId: uuid, legacyId: "approved-member" });
});

test("password login falls back only to the authenticated UUID and ignores user-controlled claims", async () => {
  assert.deepEqual(await signIn({ id: uuid, email: "admin@example.test", user_metadata: { wecom_userid: "other-member" } }), { authId: uuid, legacyId: null });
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
  await assert.rejects(() => passwordIdentity(cfg, { ...input, password: "" }, () => assert.fail()), { status: 400 });
});

test("sessions are bound to the active provider and verified enterprise; old WeCom tickets must sign in again", () => {
  const secret = "provider-test";
  let cookie;
  const response = { cookies: { set: (_, token) => { cookie = token; } } };
  for (const provider of ["wecom:corp-a", "password"]) {
    setSession(response, "employee", secret, provider, provider.startsWith("wecom:") ? "external-id" : undefined);
    assert.equal(sessionClaims(cookie, secret, provider)?.user, "employee");
    assert.equal(sessionClaims(cookie, secret, "wecom:corp-b"), null);
    assert.equal(sessionClaims(cookie, secret, provider === "password" ? "wecom:corp-a" : "password"), null);
  }
  const legacy = sign({ kind: "session", user: "legacy", exp: Date.now() + 60000 }, secret);
  assert.equal(sessionClaims(legacy, secret, "wecom:corp-a"), null);
  assert.equal(sessionClaims(legacy, secret, "password"), null);
});
