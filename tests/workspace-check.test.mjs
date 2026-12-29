import test from "node:test";
import assert from "node:assert/strict";
import { checkWorkspace } from "../scripts/check-workspace.mjs";

const cfg = {
  supabaseUrl: "https://workspace.example.test/workspace/branch",
  serviceKey: "qa-server-only",
  anonKey: "qa-public",
  wecomEnabled: false,
  bucket: "meeting-attachments",
};
const capabilityResult = () => ({
  contractVersion: 1,
  ok: true,
  capabilities: {
    bookings: true, administration: true, attachments: true,
    identities: true, guestBookings: true, notifications: true,
  },
  missingRpcs: [],
  businessHours: {
    expectedOpen: "09:30", expectedClose: "18:00", probeDate: "2030-01-03", ok: true,
    checks: {
      beforeOpenRejected: true, openingAccepted: true,
      closingAccepted: true, afterCloseRejected: true,
    },
    errors: [],
  },
});
const bucketResult = () => ({
  id: "meeting-attachments", public: false, file_size_limit: 4194304,
  allowed_mime_types: ["image/jpeg", "application/pdf", "image/png"],
});
const readOnlyProbes = [
  "mr_bootstrap", "mr_admin_snapshot", "mr_admin_dashboard", "mr_review_detail",
  "mr_require_super", "mr_set_admin_menus", "mr_delete_admin", "mr_delete_disabled_member",
  "mr_delete_member", "mr_create_member_account", "mr_disable_member",
  "mr_wecom_actor", "mr_password_actor", "mr_password_session",
  "mr_guest_bootstrap", "mr_attachment_read",
];

function gateway({ capabilities = capabilityResult(), capabilityStatus = 200, bucket = bucketResult() } = {}) {
  const calls = [];
  return {
    calls,
    fetch: async (url, options) => {
      calls.push({ url, options });
      assert.ok(url.startsWith(cfg.supabaseUrl + "/"), "保留目标分支的完整 URL 前缀");
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      if (url.endsWith("/auth/v1/settings")) {
        assert.deepEqual(options.headers, { apikey: cfg.anonKey });
        return Response.json({ external: { email: true } });
      }
      assert.equal(options.headers.apikey, cfg.serviceKey);
      if (url.endsWith("/rpc/mr_workspace_check")) {
        assert.equal(options.method, "POST");
        assert.deepEqual(JSON.parse(options.body), {});
        return Response.json(capabilities, { status: capabilityStatus });
      }
      if (url.includes("/rpc/")) {
        assert.ok(readOnlyProbes.includes(url.split("/").at(-1)), "预检不得领取队列或执行业务变更 RPC");
        const params = JSON.parse(options.body);
        if (url.includes("/rpc/mr_delete_")) {
          assert.deepEqual(params, {
            p_actor: null, p_target: null, p_version: null, p_corp: null,
            p_confirm: false, p_stamp: null, p_replacement: null,
          }, "删除预检不得携带有效成员或确认操作");
        } else if (url.endsWith("/rpc/mr_create_member_account")) {
          assert.deepEqual(params, { p_actor: null, p_target: null, p_name: null, p_email: null });
        } else if (url.endsWith("/rpc/mr_disable_member")) {
          assert.deepEqual(params, {
            p_actor: null, p_target: null, p_version: null, p_corp: null,
            p_name: null, p_replacement: null,
          }, "停用预检不得携带成员或交接信息");
        } else if (url.endsWith("/rpc/mr_set_admin_menus")) {
          assert.deepEqual(params, { p_actor: null, p_target: null, p_version: null, p_menus: null });
        } else {
          assert.ok(Object.values(params).every((value) => value === null || value === ""));
        }
        return Response.json({ code: "PT403" }, { status: 403 });
      }
      assert.equal(url, cfg.supabaseUrl + "/storage/v1/bucket/meeting-attachments");
      assert.equal(options.method, undefined);
      return Response.json(bucket);
    },
  };
}

test("工作区预检通过 HTTPS 只读 RPC 验证能力、营业边界与私有桶，并区分 Auth 凭据", async () => {
  const upstream = gateway();
  assert.deepEqual(await checkWorkspace(cfg, upstream.fetch), {
    rpc: true, privateBucket: true, capabilities: true, businessHours: true,
  });
  assert.equal(upstream.calls.length, readOnlyProbes.length + 3);
  assert.deepEqual(
    upstream.calls.filter(({ url }) => url.includes("/rpc/")).map(({ url }) => url.split("/").at(-1)).sort(),
    [...readOnlyProbes, "mr_workspace_check"].sort(),
  );
  const wecom = gateway();
  await checkWorkspace({ ...cfg, wecomEnabled: true }, wecom.fetch);
  assert.equal(wecom.calls.length, readOnlyProbes.length + 2);
  assert.ok(!wecom.calls.some(({ url }) => url.includes("/auth/")));
});

for (const [rpc, migration] of [
  ["mr_set_admin_menus", "011-admin-menu-permissions.sql"],
  ["mr_disable_member", "012-member-lifecycle.sql"],
  ["mr_delete_disabled_member", "012-member-lifecycle.sql"],
  ["mr_delete_member", "013-member-delete-review.sql"],
  ["mr_create_member_account", "014-member-account.sql"],
]) {
  test(rpc + " 预检仅接受 PT403 并区分缺少迁移与执行权限错误", async () => {
    for (const [status, code] of [[404, "PGRST202"], [404, "42883"], [403, "42501"], [200, "PT403"]]) {
      const upstream = gateway();
      const fetch = (url, options) => url.endsWith("/rpc/" + rpc)
        ? Response.json({ code, message: cfg.serviceKey }, { status })
        : upstream.fetch(url, options);
      await assert.rejects(checkWorkspace(cfg, fetch), (error) => {
        assert.ok(error.message.includes(rpc));
        assert.equal(error.message.includes(migration), status === 404);
        assert.ok(!error.message.includes(cfg.serviceKey));
        return true;
      });
    }
  });
}

test("已有 RPC 可达仍不能掩盖缺少 007，错误权限不会被误报成缺迁移", async () => {
  const missing = gateway({ capabilities: { code: "PGRST202" }, capabilityStatus: 404 });
  await assert.rejects(checkWorkspace(cfg, missing.fetch), /007-workspace-check\.sql/);
  assert.ok(!missing.calls.some(({ url }) => url.includes("/storage/")));
  const denied = gateway({ capabilities: { code: "42501", message: cfg.serviceKey }, capabilityStatus: 403 });
  await assert.rejects(checkWorkspace(cfg, denied.fetch), (error) => {
    assert.match(error.message, /RPC 权限/);
    assert.ok(!error.message.includes(cfg.serviceKey));
    assert.ok(!error.message.includes("缺少只读预检"));
    return true;
  });
});

test("契约版本或静态 ok 标记不能让旧营业规则通过，四个实际边界均须成功", async () => {
  for (const check of ["beforeOpenRejected", "openingAccepted", "closingAccepted", "afterCloseRejected"]) {
    const result = capabilityResult();
    result.businessHours.checks[check] = false;
    const upstream = gateway({ capabilities: result });
    await assert.rejects(checkWorkspace(cfg, upstream.fetch), /006-business-hours\.sql/);
  }
  const badParser = capabilityResult();
  badParser.businessHours.errors = [{ check: "openingAccepted", code: "42883" }];
  await assert.rejects(checkWorkspace(cfg, gateway({ capabilities: badParser }).fetch), /营业时间预检失败/);
});

test("能力缺项、缺少执行权限及不完整响应均不能以 ok=true 绕过预检", async () => {
  const incomplete = capabilityResult();
  incomplete.capabilities.guestBookings = false;
  incomplete.missingRpcs = ["public.mr_guest_mutate(text,text,jsonb,text)"];
  await assert.rejects(checkWorkspace(cfg, gateway({ capabilities: incomplete }).fetch), /业务能力不完整/);
  for (const result of [null, { ok: true }, { ...capabilityResult(), contractVersion: 2 }]) {
    await assert.rejects(checkWorkspace(cfg, gateway({ capabilities: result }).fetch), /响应契约不匹配/);
  }
  const missingBoundary = capabilityResult();
  delete missingBoundary.businessHours.checks.closingAccepted;
  await assert.rejects(checkWorkspace(cfg, gateway({ capabilities: missingBoundary }).fetch), /营业时间预检失败/);
});

test("营业边界通过后仍需拒绝公开桶、错误大小及类型配置", async () => {
  for (const change of [
    { public: true },
    { file_size_limit: 8388608 },
    { allowed_mime_types: ["application/pdf"] },
  ]) {
    await assert.rejects(
      checkWorkspace(cfg, gateway({ bucket: { ...bucketResult(), ...change } }).fetch),
      /附件桶校验失败/,
    );
  }
});

test("邮箱被禁用时立即停止，使用公开 Auth 凭据且不再探测工作区", async () => {
  const calls = [];
  await assert.rejects(checkWorkspace(cfg, async (url, options) => {
    calls.push(url);
    assert.deepEqual(options.headers, { apikey: cfg.anonKey });
    return Response.json({ external: { email: false } });
  }), /邮箱登录预检失败/);
  assert.deepEqual(calls, [cfg.supabaseUrl + "/auth/v1/settings"]);
});
