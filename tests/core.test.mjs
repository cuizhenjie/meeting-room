import test from "node:test";
import assert from "node:assert/strict";
import { readConfig, readWorkspaceConfig } from "../lib/config.mjs";
import { createRpc, drainNotifications } from "../lib/data.mjs";
import { safeReturn, sign, verify } from "../lib/tickets.mjs";
import { handle, jsonObject } from "../lib/http.mjs";

const testEnv = {
  PUBLIC_ORIGIN: "https://rooms.example.test",
  WECOM_CORP_ID: "corp",
  WECOM_AGENT_ID: "1",
  WECOM_APP_SECRET: "test",
  SESSION_SECRET: "x".repeat(48),
  SUPABASE_URL: "https://branch.example.test/workspace/branch/",
  SUPABASE_SERVICE_ROLE_KEY: "local.fake.token",
};
test("目标分支前缀完整保留；配置兼容原版本、火山文档变量与服务端密钥", () => {
  assert.equal(
    readConfig(testEnv).supabaseUrl,
    "https://branch.example.test/workspace/branch",
  );
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ...rest } = testEnv;
  assert.equal(
    readConfig({
      ...rest,
      SUPABASE_BASE_URL: SUPABASE_URL,
      SERVICE_ROLE_KEY: SUPABASE_SERVICE_ROLE_KEY,
    }).serviceKey,
    SUPABASE_SERVICE_ROLE_KEY,
  );
  assert.equal(
    readConfig({
      ...rest,
      SUPABASE_URL,
      SUPABASE_SERVICE_KEY: SUPABASE_SERVICE_ROLE_KEY,
    }).serviceKey,
    SUPABASE_SERVICE_ROLE_KEY,
  );
  assert.throws(() =>
    readConfig({
      ...testEnv,
      PUBLIC_ORIGIN: "https://rooms.example.test/admin",
    }),
  );
  assert.throws(() =>
    readConfig({ ...testEnv, SUPABASE_URL: "http://external.example.test" }),
  );
  assert.throws(() =>
    readConfig({ ...rest, SUPABASE_URL, SUPABASE_ANON_KEY: "example" }),
  );
});
const supabaseOnlyEnv = {
  NEXT_PUBLIC_SUPABASE_URL: "https://branch.example.test/path/",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-only-public-key",
  NEXT_PUBLIC_SUPABASE_SERVICE_ROLE: "example-only-server-credential-for-isolated-tests",
};
test("三项 Supabase 配置可独立启用工作区登录，新名称优先于兼容别名", () => {
  const cfg = readConfig({
    ...supabaseOnlyEnv,
    SUPABASE_URL: "https://legacy.example.test",
    SUPABASE_SERVICE_ROLE_KEY: "legacy",
  });
  assert.equal(cfg.supabaseUrl, "https://branch.example.test/path");
  assert.equal(cfg.serviceKey, supabaseOnlyEnv.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE);
  assert.equal(cfg.anonKey, supabaseOnlyEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  assert.equal(cfg.publicOrigin, null);
  assert.equal(cfg.wecomEnabled, false);
  assert.equal(readConfig(testEnv).wecomEnabled, true);
  assert.equal(readConfig(testEnv).sessionSecret, testEnv.SESSION_SECRET);
  assert.equal(readConfig(testEnv).anonKey, null);
  const { NEXT_PUBLIC_SUPABASE_ANON_KEY, ...workspace } = supabaseOnlyEnv;
  assert.equal(readWorkspaceConfig(workspace).bucket, "meeting-attachments");
  assert.throws(() => readConfig(workspace), /NEXT_PUBLIC_SUPABASE_ANON_KEY/);
});

test("会话密钥可显式指定或由服务端密钥稳定派生，拒绝公开密钥误填", () => {
  const cfg = readConfig(supabaseOnlyEnv);
  assert.ok(Buffer.byteLength(cfg.sessionSecret) >= 32);
  assert.notEqual(cfg.sessionSecret, cfg.serviceKey);
  assert.equal(readConfig({ ...supabaseOnlyEnv }).sessionSecret, cfg.sessionSecret);
  for (const change of [
    { NEXT_PUBLIC_SUPABASE_SERVICE_ROLE: cfg.serviceKey + "rotated" },
    { NEXT_PUBLIC_SUPABASE_URL: "https://branch.example.test/another" },
  ]) {
    assert.notEqual(readConfig({ ...supabaseOnlyEnv, ...change }).sessionSecret, cfg.sessionSecret);
  }
  const legacyAnon = "header." + Buffer.from('{"role":"anon"}').toString("base64url") + ".signature";
  for (const key of [cfg.anonKey, "sb_publishable_example", legacyAnon]) {
    assert.throws(() => readConfig({ ...supabaseOnlyEnv, NEXT_PUBLIC_SUPABASE_SERVICE_ROLE: key }), /服务端密钥/);
  }
  assert.throws(() => readConfig({ ...supabaseOnlyEnv, NEXT_PUBLIC_SUPABASE_SERVICE_ROLE: "short" }), /SESSION_SECRET/);
  assert.throws(() => readConfig({ ...supabaseOnlyEnv, SESSION_SECRET: "short" }), /SESSION_SECRET/);
});

test("企微配置须整组启用并指定回跳根地址", () => {
  for (const key of ["WECOM_CORP_ID", "WECOM_AGENT_ID", "WECOM_APP_SECRET"]) {
    assert.throws(() => readConfig({ ...testEnv, [key]: " " }), /企业微信配置不完整/);
  }
  assert.throws(() => readConfig({ ...testEnv, PUBLIC_ORIGIN: "" }), /PUBLIC_ORIGIN/);
  for (const value of ["1001a", "0", "1e3"])
    assert.throws(() => readConfig({ ...testEnv, WECOM_AGENT_ID: value }), /WECOM_AGENT_ID/);
  assert.throws(() => readConfig({ ...testEnv, WECOM_CORP_ID: "corp a" }), /WECOM_CORP_ID/);
  assert.equal(readConfig({ ...supabaseOnlyEnv, PUBLIC_ORIGIN: testEnv.PUBLIC_ORIGIN }).publicOrigin, testEnv.PUBLIC_ORIGIN);
});

test("未启用企业微信时跳过通知租约和投递", async () => {
  const rpc = () => assert.fail("不应访问通知队列");
  assert.deepEqual(await drainNotifications(rpc, null), { delivered: 0, failed: 0 });
});

test("签名回跳限于预约/日历，会话防篡改并执行期限和类型约束", () => {
  const secret = testEnv.SESSION_SECRET;
  assert.equal(safeReturn("/?booking=abc-1"), "/?booking=abc-1");
  assert.equal(safeReturn("/calendar"), "/calendar");
  assert.equal(safeReturn("/admin"), "/admin");
  for (const target of [
    "//bad.test",
    "https://bad.test",
    "/api/bootstrap",
    "/admin?next=other",
    "/?booking=a&next=x",
  ])
    assert.equal(safeReturn(target), "/");
  const value = sign({ kind: "session", user: "employee", exp: 10000 }, secret);
  assert.equal(verify(value, "session", secret, 5000).user, "employee");
  for (const invalid of [value + "junk", value + ".any", "untrusted"])
    assert.equal(verify(invalid, "session", secret, 5000), null);
  assert.equal(verify(value, "oauth", secret, 5000), null);
  assert.equal(verify(value, "session", secret, 10000), null);
});
test("RPC 使用目标分支的服务端凭据、保留业务错误，禁用缓存/跨站重定向", async () => {
  for (const key of ["a.b.c", "sb_secret_example"]) {
    let sent;
    const rpc = createRpc({
      supabaseUrl: readConfig(testEnv).supabaseUrl,
      serviceKey: key,
      fetchImpl: async (url, options) => {
        sent = { url, ...options };
        return Response.json(
          { code: "PT409", message: "时段冲突" },
          { status: 409 },
        );
      },
    });
    await assert.rejects(
      rpc("mr_mutate", { p_actor: "owner" }),
      (e) => e.status === 409 && e.message === "时段冲突",
    );
    assert.equal(
      sent.url,
      "https://branch.example.test/workspace/branch/rest/v1/rpc/mr_mutate",
    );
    assert.equal(sent.headers.apikey, key);
    assert.equal(
      sent.headers.Authorization,
      key === "a.b.c" ? "Bearer a.b.c" : undefined,
    );
    assert.equal(sent.cache, "no-store");
    assert.equal(sent.redirect, "error");
  }
});
test("表单限制覆盖错误格式、类型、体积且错误响应禁止缓存", async () => {
  const req = (body, type = "application/json") =>
    new Request("https://local.test", {
      method: "POST",
      body,
      headers: { "content-type": type },
    });
  assert.deepEqual(await jsonObject(req('{"a":1}')), { a: 1 });
  for (const [body, type, status] of [
    ["test", "text/plain", 415],
    ["[1]", "application/json", 400],
    ["a".repeat(16385), "application/json", 413],
  ]) {
    const response = await handle(() => jsonObject(req(body, type)));
    assert.equal(response.status, status);
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
});
test("通知分别确认发送成功、失败和租约丢失", async () => {
  let claimed = false;
  const acks = [];
  const rpc = async (name, value) => {
    if (name === "mr_claim_wecom_notifications") {
      assert.deepEqual(value, { p_corp: "corp", p_limit: 8 });
      if (claimed) return [];
      claimed = true;
      return ["ok", "missing", "bad"].map((id) => ({
        id,
        token: id,
        recipient: id,
        bookingId: "b",
        text: "pending",
      }));
    }
    acks.push(value);
    return { ok: value.p_token !== "missing" };
  };
  assert.deepEqual(
    await drainNotifications(rpc, {
      corpId: "corp",
      sendNotice: async (recipient) => {
        if (recipient === "bad") throw new Error();
      },
    }),
    { delivered: 1, failed: 2 },
  );
  assert.equal(
    acks.find((a) => a.p_id === "bad").p_error,
    "企业微信未确认送达",
  );
});

import { checkWorkspace } from "../scripts/check-workspace.mjs";
test("Ark 连通检查仅调用只读 RPC 并核对桶的私有属性和允许类型", async () => {
  const requests = [];
  const metadata = {
    id: "meeting-attachments",
    public: false,
    file_size_limit: 4194304,
    allowed_mime_types: ["image/jpeg", "application/pdf", "image/png"],
  };
  const fake = async (url, options) => {
    requests.push(url);
    if (url.includes("/rpc/")) {
      assert.ok(Object.values(JSON.parse(options.body)).every(value => value === null || value === ""));
      return Response.json({ code: "PT403" }, { status: 403 });
    }
    return Response.json(metadata);
  };
  const cfg = readConfig(testEnv);
  assert.deepEqual(await checkWorkspace(cfg, fake), {
    rpc: true,
    privateBucket: true,
  });
  assert.equal(requests.length, 7);
  assert.ok(requests.some((path) => path.endsWith("/mr_admin_snapshot")));
  metadata.public = true;
  await assert.rejects(checkWorkspace(cfg, fake), /附件桶校验失败/);
});

test("三变量邮箱预检仅用 anon key 访问 Auth，邮箱被禁用时拒绝通过", async () => {
  const cfg = { supabaseUrl: "https://workspace.example/branch", serviceKey: "server-private", anonKey: "public", bucket: "meeting-attachments" };
  const auth = [];
  await assert.rejects(checkWorkspace(cfg, async (url, options) => {
    auth.push(url);
    assert.deepEqual(options.headers, { apikey: cfg.anonKey });
    return Response.json({ external: { email: false } });
  }), /邮箱登录预检失败/);
  assert.deepEqual(auth, [cfg.supabaseUrl + "/auth/v1/settings"]);
});

test("单间概览的登录回跳保留房间编号、编码中文，并拒绝无效路径", () => {
  const chinese = encodeURIComponent("青禾厅 3A");
  assert.equal(safeReturn("/rooms/a-201"), "/rooms/a-201");
  assert.equal(safeReturn("/rooms/青禾厅 3A"), "/rooms/" + chinese);
  assert.equal(safeReturn("/rooms/" + chinese), "/rooms/" + chinese);
  assert.equal(
    safeReturn("/rooms/青禾厅 3A?date=2028-02-29"),
    "/rooms/" + chinese + "?date=2028-02-29",
  );
  for (const invalid of [
    "/rooms/",
    "/rooms/..",
    "/rooms/%2e%2e",
    "/rooms/a/b",
    "/rooms/a%2fb",
    "/rooms/%5cother",
    "/rooms/%3fnext=x",
    "/rooms/a%00b",
    "/rooms/%",
    "/rooms/x?next=example",
    "/rooms/x?date=2027-02-29",
    "/rooms/x?date=2028-13-01",
    "/rooms/x?date=2028-02-29&tag=1",
    "/rooms/x?date=2028-02-29#section",
    "/rooms/x#section",
  ])
    assert.equal(safeReturn(invalid), "/");
});
