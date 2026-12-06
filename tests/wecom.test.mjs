import assert from "node:assert/strict";
import test from "node:test";
import { createWecom } from "../lib/wecom.mjs";

const settings = {
  corpId: "corp-placeholder",
  agentId: "100001",
  secret: "mock-credential",
  publicOrigin: "https://rooms.example.test",
};
const ok = { errcode: 0 };
const token = (value, expires_in = 7200) => ({
  ...ok,
  access_token: value,
  expires_in,
});
const member = { ...ok, userid: "member-1" };

function fixture(...replies) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: new URL(url), options });
    const result = replies.shift();
    if (result instanceof Error) throw result;
    if (result === undefined) throw new Error("Unexpected fetch");
    return result instanceof Response ? result : Response.json(result);
  };
  return { app: createWecom({ ...settings, fetchImpl }), calls };
}

test("OAuth uses the configured callback, preserves state and requests only member identity", () => {
  const { app, calls } = fixture();
  const url = new URL(app.authorizeUrl("state-test_9"));
  assert.equal(
    url.origin + url.pathname,
    "https://open.weixin.qq.com/connect/oauth2/authorize",
  );
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    appid: settings.corpId,
    redirect_uri: "https://rooms.example.test/auth/callback",
    response_type: "code",
    scope: "snsapi_base",
    state: "state-test_9",
    agentid: settings.agentId,
  });
  assert.equal(url.hash, "#wechat_redirect");
  assert.throws(() => app.authorizeUrl(""), /state/);
  assert.equal(calls.length, 0);
});

test("concurrent lookups share one token; fetch calls include a timeout and do not follow redirects", async () => {
  const { app, calls } = fixture(token("first"), member, member);
  const result = await Promise.all([
    app.identity("code-1"),
    app.identity("code-2"),
  ]);
  assert.deepEqual(result, ["member-1", "member-1"]);
  assert.deepEqual(
    calls.map(({ url }) => url.pathname),
    [
      "/cgi-bin/gettoken",
      "/cgi-bin/auth/getuserinfo",
      "/cgi-bin/auth/getuserinfo",
    ],
  );
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), {
    corpid: settings.corpId,
    corpsecret: settings.secret,
  });
  assert.equal(calls[1].url.searchParams.get("code"), "code-1");
  assert.equal(calls[2].url.searchParams.get("access_token"), "first");
  for (const call of calls) {
    assert.equal(call.url.origin, "https://qyapi.weixin.qq.com");
    assert.ok(call.options.signal instanceof AbortSignal);
    assert.equal(call.options.redirect, "error");
  }
});

test("expired cached token is refreshed before use", async (t) => {
  let clock = 100000;
  t.mock.method(Date, "now", () => clock);
  const { app, calls } = fixture(
    token("first", 100),
    member,
    token("next", 100),
    member,
  );
  await app.identity("code-1");
  clock += 100000;
  await app.identity("code-2");
  assert.equal(calls[3].url.searchParams.get("access_token"), "next");
});

test("invalid-token responses retry once only and stale credentials do not leak on failure", async () => {
  const expired = { errcode: 42001, errmsg: "mock-credential must-never-show" };
  const { app, calls } = fixture(
    token("old"),
    expired,
    token("fresh"),
    expired,
  );
  await assert.rejects(app.identity("code"), {
    message: "企业微信成员识别失败（42001）",
  });
  assert.equal(calls.length, 4);
  assert.equal(calls[1].url.searchParams.get("access_token"), "old");
  assert.equal(calls[3].url.searchParams.get("access_token"), "fresh");
});

test("other API and transport errors are redacted and never retried as token errors", async () => {
  const trial = fixture(token("private-token"), {
    errcode: 40029,
    errmsg: "mock-credential",
  });
  await assert.rejects(trial.app.identity("one-use-code"), {
    message: "企业微信成员识别失败（40029）",
  });
  assert.equal(trial.calls.length, 2);
  const network = fixture(
    new Error("https://qyapi.weixin.qq.com/?corpsecret=mock-credential"),
  );
  await assert.rejects(network.app.identity("one-use-code"), {
    message: "企业微信接口连接失败或超时",
  });
});

test("OAuth excludes external and cross-company identities", async () => {
  const { app } = fixture(
    token("one"),
    { ...ok, openid: "unaffiliated" },
    { ...ok, userid: "other/id" },
  );
  await assert.rejects(app.identity("code-1"), /仅限本企业/);
  await assert.rejects(app.identity("code-2"), /仅限本企业/);
});

test("notices use a single private recipient, a static preview and one encoded booking parameter", async () => {
  const { app, calls } = fixture(token("one"), ok);
  await app.sendNotice("owner-1", "safe&id=123#x", "private reason and mobile");
  const { url, options } = calls[1];
  assert.equal(url.pathname, "/cgi-bin/message/send");
  assert.equal(options.method, "POST");
  const payload = JSON.parse(options.body);
  assert.equal(payload.touser, "owner-1");
  assert.equal(payload.agentid, 100001);
  assert.equal(payload.msgtype, "textcard");
  assert.equal(
    payload.textcard.description,
    "会议室预约有更新，请进入应用查看。",
  );
  const link = new URL(payload.textcard.url);
  assert.equal(link.origin, settings.publicOrigin);
  assert.equal(link.hash, "");
  assert.deepEqual([...link.searchParams], [["booking", "safe&id=123#x"]]);
  for (const unsafe of ["@all", "owner-1|owner-2", "outside/id"]) {
    await assert.rejects(
      app.sendNotice(unsafe, "booking", "pending"),
      /单个企业成员/,
    );
  }
  assert.equal(calls.length, 2);
});

test("partial reject, including unlicensed recipient, is a delivery failure", async () => {
  const { app, calls } = fixture(
    token("one"),
    { ...ok, invaliduser: "owner" },
    { ...ok, unlicenseduser: "owner" },
  );
  await assert.rejects(app.sendNotice("owner", "r1", "approved"), /未送达/);
  await assert.rejects(app.sendNotice("owner", "r1", "approved"), /未送达/);
  assert.equal(
    JSON.parse(calls[1].options.body).textcard.description,
    "会议室预约已通过审批。",
  );
});

test("outbox action labels generate specific previews without echoing room or time suffixes", async () => {
  const { app, calls } = fixture(token("one"), ok, ok);
  await app.sendNotice(
    "owner",
    "r1",
    "预约待审批 · internal detail · 2030-01-01 08:00–09:00",
  );
  await app.sendNotice(
    "owner",
    "r1",
    "负责人建议改期，请确认 · internal detail · 2030-01-01 09:00–10:00",
  );
  assert.equal(
    JSON.parse(calls[1].options.body).textcard.description,
    "有新的会议室预约待审批。",
  );
  assert.equal(
    JSON.parse(calls[2].options.body).textcard.description,
    "负责人建议调整时段，请确认新的会议时间。",
  );
});

test("bad configuration and broken upstream payloads produce safe errors", async () => {
  assert.throws(
    () =>
      createWecom({ ...settings, publicOrigin: "http://unsafe.example.test/" }),
    /HTTPS/,
  );
  assert.throws(() => createWecom({ ...settings, agentId: "nope" }), /配置/);
  const broken = fixture(new Response("bad reply, mock-credential"));
  await assert.rejects(broken.app.identity("code"), {
    message: "企业微信接口未返回有效的 JSON 对象",
  });
});
