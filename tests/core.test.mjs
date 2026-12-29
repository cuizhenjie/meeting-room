import test from "node:test";
import assert from "node:assert/strict";
import { readConfig, readWorkspaceConfig } from "../lib/config.mjs";
import { createRpc, drainNotifications } from "../lib/data.mjs";
import { safeReturn, sign, verify } from "../lib/tickets.mjs";
import { handle, jsonObject } from "../lib/http.mjs";
import { active, checkSlot, displayStatus, homeReviewPath, statusLabel } from "../components/model.js";

test("北京时间到达预约开始时刻，未审核的预约显示已过期并保留时段占用", (t) => {
  const booking = Object.freeze({
    id: "b", roomId: "r", status: "pending", date: "2032-01-05", start: "09:30", end: "10:30",
  });
  t.mock.method(Date, "now", () => Date.parse("2032-01-05T01:30:00Z"));
  assert.equal(displayStatus(booking, "2032-01-05T09:29"), "pending");
  assert.equal(displayStatus(booking), "expired");
  assert.equal(statusLabel[displayStatus(booking)], "已过期");
  assert.equal(displayStatus(booking, "2032-01-06T00:00"), "expired");
  assert.ok(active(booking));
  const overlap = { date: booking.date, start: "10:00", end: "10:30" };
  assert.match(checkSlot([booking], booking.roomId, overlap), /已有预约/);
});

test("过期展示仅适用于日期和开始时间齐全的待审预约，保留访客脱敏状态", () => {
  const now = "2032-01-05T12:00";
  const booking = { date: "2032-01-05", start: "09:30", status: "pending" };
  for (const status of ["approved", "rejected", "cancelled", "proposed", "busy"]) {
    assert.equal(displayStatus({ ...booking, status }, now), status);
  }
  assert.equal(displayStatus({ ...booking, date: "" }, now), "pending");
  assert.equal(displayStatus({ ...booking, start: undefined }, now), "pending");
});

test("首页允许超管从他人待审预约跳转，兼容隐藏申请人的摘要", () => {
  const user = { id: "root", isSuperAdmin: true };
  const booking = { id: "room/1#2", status: "pending", date: "2032-01-05", start: "09:30" };
  const now = "2032-01-05T09:29";
  const path = "/admin#review/room%2F1%232";
  assert.equal(homeReviewPath(user, booking, now), path);
  assert.equal(homeReviewPath(user, { ...booking, ownerId: "other" }, now), path);
  for (const actor of [null, { id: "admin", isAdmin: true }, { ...user, isGuest: true }]) {
    assert.equal(homeReviewPath(actor, booking, now), null);
  }
  for (const change of [
    { ownerId: user.id }, { isOwn: true }, { canReview: false }, { id: "" },
    { status: "approved" }, { status: "proposed" }, { status: "busy" },
  ]) {
    assert.equal(homeReviewPath(user, { ...booking, ...change }, now), null);
  }
});

test("首页预约到达开始时刻即停止跳转审核", () => {
  const user = { id: "root", isSuperAdmin: true };
  const booking = { id: "b", status: "pending", date: "2032-01-05", start: "09:30" };
  assert.equal(homeReviewPath(user, booking, "2032-01-04T18:00"), "/admin#review/b");
  assert.equal(homeReviewPath(user, booking, "2032-01-05T09:30"), null);
  assert.equal(homeReviewPath(user, booking, "2032-01-05T09:31"), null);
});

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
