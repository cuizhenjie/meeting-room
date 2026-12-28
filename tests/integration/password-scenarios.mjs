import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { query } from "./gateway.mjs";
import { browserRequest } from "./scenarios.mjs";
import { runSuperAdminScenarios } from "./super-admin-scenarios.mjs";

export async function runPasswordScenarios({ session, fixture, origin, childEnv }) {
  const password = randomUUID();
  const employeeId = randomUUID();
  // All data lives in this test's temporary database and HTTP fixture.
  await query(`
    insert into mr_private.members(userid,display_name) values ('${employeeId}','邮箱成员');
    insert into auth.users(id,email,raw_app_meta_data) values
      ('${employeeId}','employee@example.test','{}'),
      (gen_random_uuid(),'manager@example.test','{"wecom_userid":"replace_manager_a"}'),
      (gen_random_uuid(),'outsider@example.test','{}')`);
  const users = await query("select json_agg(u) from (select id,email,raw_app_meta_data as app_metadata from auth.users) u");
  for (const user of JSON.parse(users)) {
    fixture.state.authAccounts.set(user.email, {
      password,
      user: {
        ...user,
        // Supabase allows end users to change user_metadata. It must confer no privileges.
        user_metadata: { wecom_userid: "test_admin_b" },
      },
    });
  }

  const employee = await session(null, "/calendar", true);
  assert.equal(new URL(employee.url()).origin, origin);
  assert.equal(new URL(employee.url()).pathname, "/auth/login");
  assert.equal(new URL(employee.url()).searchParams.get("next"), "/calendar");
  const request = employee.context().request;
  const postPassword = (email, secret, requestOrigin = origin, next = "/admin") =>
    request.post(origin + "/auth/password", {
      headers: { Origin: requestOrigin }, data: { email, password: secret, next },
    });
  assert.equal((await request.get(origin + "/api/admin")).status(), 401);
  assert.equal((await request.get(origin + "/auth/callback?state=unused&code=unused")).status(), 403);
  assert.equal((await postPassword("admin@example.test", password, "https://other.example")).status(), 403);
  assert.equal(fixture.state.passwordRequests, 0);
  assert.equal((await postPassword("admin@example.test", "wrong")).status(), 401);
  assert.equal((await postPassword("outsider@example.test", password)).status(), 403);
  assert.equal((await request.get(origin + "/api/admin")).status(), 401);
  assert.equal((await employee.context().cookies()).some((c) => c.name === "__Host-room_session"), false);
  console.log("PASS Supabase-only login: protected deep link, cross-origin request blocked before Auth, invalid credentials and unregistered UUID denied");

  async function login(page, email, path) {
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    await Promise.all([
      page.waitForURL(origin + path),
      page.locator('form button[type="submit"]').click(),
    ]);
    const cookie = (await page.context().cookies()).find((c) => c.name === "__Host-room_session");
    assert.ok(cookie?.secure && cookie?.httpOnly);
    assert.equal(cookie.sameSite, "Lax");
  }
  await login(employee, "employee@example.test", "/calendar");
  assert.equal((await browserRequest(employee, "/api/bootstrap")).data.user.id, employeeId);
  assert.equal((await request.get(origin + "/api/admin")).status(), 403);
  const external = await postPassword("employee@example.test", password, origin, "//external.invalid");
  assert.equal(external.status(), 200);
  assert.deepEqual(await external.json(), { next: "/" });
  const manager = await session(null);
  await login(manager, "manager@example.test", "/");
  assert.equal((await browserRequest(manager, "/api/bootstrap")).data.user.id, "replace_manager_a");
  const admin = await session(null, "/admin");
  await login(admin, "admin@example.test", "/admin");
  assert.equal((await browserRequest(admin, "/api/admin")).status, 200);
  console.log("PASS email login through TLS proxy: secure session, UUID member, trusted manager mapping, existing admin permissions and safe deep-link return");

  const date = new Date(Date.now() + (6 * 24 + 8) * 3600000).toISOString().slice(0, 10);
  const booking = await browserRequest(employee, "/api/bookings", {
    requestId: randomUUID(), roomId: "a-201", date, start: "17:00", end: "17:30",
    purpose: "登录验收", people: 2, needs: "白板", contactName: "邮箱成员", contactInfo: "分机100",
  });
  assert.equal(booking.status, 200, JSON.stringify(booking.data));
  assert.equal(booking.data.status, "pending");
  const approve = await browserRequest(manager, "/api/bookings/" + booking.data.id + "/actions", {
    action: "approve", version: booking.data.version,
  });
  assert.equal(approve.status, 200, JSON.stringify(approve.data));
  assert.equal(approve.data.status, "approved");
  await promisify(execFile)(process.execPath, ["scripts/notify.mjs"], { env: childEnv });
  assert.equal(fixture.state.notificationClaims, 0);
  assert.equal(fixture.state.wecomRequests, 0);
  const pending = await browserRequest(employee, "/api/bookings", {
    requestId: randomUUID(), roomId: "a-201", date, start: "17:30", end: "18:00",
    purpose: "切换企微验收", people: 2, needs: "无", contactName: "邮箱成员", contactInfo: "分机100",
  });
  assert.equal(pending.status, 200, JSON.stringify(pending));
  await runSuperAdminScenarios({ session, fixture, origin, admin, employee, manager, password });
  // Simulate the operator checking the directory and linking the existing email member before cutover.
  await query("insert into mr_private.wecom_identities values('fake-enterprise','wx-linked-employee','" + employeeId + "')");
  const deniedLogout = await request.post(origin + "/auth/logout", {
    headers: { Origin: "https://other.example" }, maxRedirects: 0,
  });
  assert.equal(deniedLogout.status(), 403);
  assert.equal((await request.get(origin + "/api/bootstrap")).status(), 200);
  const logout = await request.post(origin + "/auth/logout", { headers: { Origin: origin }, maxRedirects: 0 });
  assert.equal(logout.status(), 303);
  assert.equal(new URL(logout.headers().location, origin).pathname, "/auth/login");
  assert.equal((await request.get(origin + "/api/bootstrap")).status(), 401);
  console.log("PASS Supabase-only employee booking and manager approval, inactive WeCom queue worker, logout clears access");
  await Promise.all([employee, manager, admin].map((page) => page.context().close()));
}

export async function runCutoverScenarios({ session, fixture, origin, childEnv }) {
  const memberId = await query("select member_id from mr_private.wecom_identities where corp_id='fake-enterprise' and wecom_userid='wx-linked-employee'");
  const employee = await session("wx-linked-employee");
  const manager = await session("replace_manager_a");
  try {
    const { data } = await browserRequest(employee, "/api/bootstrap");
    assert.equal(data.user.id, memberId);
    const approved = data.bookings.find(b => b.ownerId === memberId && b.purpose === "登录验收");
    const pending = data.bookings.find(b => b.ownerId === memberId && b.purpose === "切换企微验收");
    assert.equal(approved?.status, "approved");
    assert.equal(pending?.status, "pending");
    const cards = () => fixture.state.notices.filter(n =>
      [approved.id, pending.id].includes(new URL(n.textcard.url).searchParams.get("booking")));
    await promisify(execFile)(process.execPath, ["scripts/notify.mjs"], { env: childEnv });
    assert.deepEqual(cards(), []);
    const result = await browserRequest(manager, "/api/bookings/" + pending.id + "/actions", {
      action: "approve", version: pending.version,
    });
    assert.equal(result.status, 200, JSON.stringify(result));
    for (let n = 0; n < 50 && !cards().length; n++) await sleep(100);
    assert.deepEqual(cards().map(n => [n.touser, n.textcard.url]), [
      ["wx-linked-employee", origin + "/?booking=" + pending.id],
    ]);
    console.log("PASS password-to-WeCom restart: original UUID and bookings preserved, zero historical cards, new approval sent only to the linked WeCom UserID");
  } finally {
    await Promise.all([employee, manager].map(page => page.context().close()));
  }
}
