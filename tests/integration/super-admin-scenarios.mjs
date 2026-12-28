import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { browserRequest } from "./scenarios.mjs";

const accounts = "/api/admin/accounts";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const request = (page) => page.context().request;
const post = (page, origin, path, data, from = origin) =>
  request(page).post(origin + path, { headers: { Origin: from }, data });
async function dashboard(page, origin) {
  const response = await request(page).get(origin + "/api/admin");
  assert.equal(response.status(), 200);
  return response.json();
}

async function screenshot(page, name) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  if (!process.env.ADMIN_QA_DIR) return;
  await mkdir(process.env.ADMIN_QA_DIR, { recursive: true });
  await page.screenshot({ path: resolve(process.env.ADMIN_QA_DIR, name + ".png"), animations: "disabled" });
}

export async function runWeComSuperAdminScenarios({ page, fixture, origin }) {
  const data = await dashboard(page, origin);
  assert.equal(data.user.isSuperAdmin, true);
  assert.equal(data.passwordMode, false);
  assert.ok(data.members.every((member) => member.email === null));
  await button(page, "企业成员").click();
  await button(page, "新增管理员").waitFor();
  assert.equal(await button(page, "修改我的密码").count(), 0);
  assert.equal(await button(page, "重置密码").count(), 0);
  const secret = randomUUID();
  for (const data of [
    { action: "change", currentPassword: secret, password: randomUUID() },
    { action: "create", name: "无效账号", email: "blocked@example.test", password: secret },
    { action: "reset", id: "replace_employee_a", email: "employee@example.test", password: secret },
  ]) {
    assert.equal((await post(page, origin, accounts, data)).status(), 403);
  }
  assert.equal(fixture.state.passwordRequests, 0);
  assert.equal(fixture.state.authWriteRequests, 0);
  await button(page, "新增管理员").click();
  await page.getByRole("dialog").getByRole("combobox").click();
  await page.getByRole("option", { name: /replace_employee_a/ }).click();
  await submitAccount(page, origin, "确认授权");
  const target = (await dashboard(page, origin)).members.find((m) => m.id === "replace_employee_a");
  assert.ok(target.isAdmin && !target.isSuperAdmin && !target.canGrant);
  const preview = await post(page, origin, accounts, {
    action: "previewDelete", id: target.id, version: target.version,
  });
  assert.equal(preview.status(), 200);
  const { impact } = await preview.json();
  assert.equal(impact.email, null);
  assert.ok(impact.bindingCount > 0);
  assert.equal(fixture.state.authWriteRequests, 0);
  console.log("PASS WeCom super admin grants a bound member, hides passwords and blocks Auth operations");
}

async function submitAccount(page, origin, label, fields) {
  const dialog = page.getByRole("dialog");
  if (fields) {
    for (const [key, value] of Object.entries({ ...fields, confirmPassword: fields.password }))
      await dialog.locator('input[name="' + key + '"]').fill(value);
  }
  const pending = page.waitForResponse((r) => r.url() === origin + accounts && r.request().method() === "POST");
  await button(dialog, label).click();
  const response = await pending;
  assert.equal(response.status(), 200);
  // Navigation can release Chromium's response body immediately after a password change.
  // The caller verifies the login redirect and invalidation of both existing sessions.
  if (label !== "确认修改") assert.deepEqual(await response.json(), { ok: true });
  await dialog.waitFor({ state: "hidden" });
}

async function reviewBooking({ admin, ordinary, employee, origin }) {
  const date = new Date(Date.now() + (23 * 24 + 8) * 3600000).toISOString().slice(0, 10);
  const input = {
    requestId: randomUUID(), roomId: "a-201", date, start: "11:00", end: "11:30",
    purpose: "超管代审测试", people: 2, needs: "白板", contactName: "邮箱成员", contactInfo: "分机2873",
  };
  const booking = await browserRequest(employee, "/api/bookings", input);
  assert.equal(booking.status, 200);
  const id = booking.data.id;
  const detail = origin + "/api/admin/bookings/" + id;
  const actions = "/api/bookings/" + id + "/actions";
  assert.equal((await request(ordinary).get(detail)).status(), 403);
  const approval = { action: "approve", version: booking.data.version };
  assert.equal((await post(ordinary, origin, actions, approval)).status(), 403);
  const snapshot = await dashboard(admin, origin);
  assert.ok(snapshot.bookings.find((b) => b.id === id).canReview);
  assert.ok(!JSON.stringify(snapshot).includes(input.contactInfo));
  await admin.reload({ waitUntil: "networkidle" });
  await button(admin, "全站预约").click();
  await admin.getByLabel("筛选预约日期").fill(date);
  await button(admin.getByRole("row").filter({ hasText: date }), "代审").click();
  const dialog = admin.getByRole("dialog");
  await dialog.getByText(input.contactInfo, { exact: true }).waitFor();
  await dialog.getByRole("heading", { name: input.purpose }).waitFor();
  await screenshot(admin, "super-review");
  await button(dialog, "通过预约").click();
  const decision = admin.waitForResponse((r) => r.url() === origin + actions && r.request().method() === "POST");
  await button(dialog, "确认通过").click();
  assert.equal((await (await decision).json()).status, "approved");
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await request(admin).get(detail)).status(), 409);
  assert.equal((await post(admin, origin, actions, approval)).status(), 409);
  const current = await dashboard(admin, origin);
  assert.equal(current.bookings.find((b) => b.id === id).canReview, false);
  assert.ok(current.audit.some((a) => a.action === "booking.approve" && a.targetId === id && a.actor === current.user.id));
  console.log("PASS delegated review through dashboard, detail privacy, stale action rejection and real actor audit");
}

async function deleteAdmin({ admin, ordinary, employee, origin, fixture, email, password, login }) {
  const before = await dashboard(admin, origin);
  const target = before.members.find((m) => m.email === email);
  const self = before.members.find((m) => m.id === before.user.id);
  const member = before.members.find((m) => m.email === "employee@example.test");
  assert.ok(target.isAdmin && !target.isSuperAdmin && !member.isAdmin);
  const preview = ({ id, version }) => ({ action: "previewDelete", id, version });
  const confirm = (stamp) => ({
    ...preview(target), action: "delete", confirmed: true, stamp, replacementId: null,
  });
  const writes = fixture.state.authWriteRequests;
  for (const viewer of [ordinary, employee]) {
    assert.equal((await post(viewer, origin, accounts, preview(target))).status(), 403);
    assert.equal((await post(viewer, origin, accounts, confirm("0".repeat(64)))).status(), 403);
  }
  for (const protectedMember of [self, member]) {
    const denied = await post(admin, origin, accounts, preview(protectedMember));
    assert.equal(denied.status(), 403, "self or non-admin cannot be deleted");
    const forged = { ...confirm("0".repeat(64)), id: protectedMember.id, version: protectedMember.version };
    assert.equal((await post(admin, origin, accounts, forged)).status(), 403);
  }
  const initial = await post(admin, origin, accounts, preview(target));
  assert.equal(initial.status(), 200);
  const { stamp, impact } = await initial.json();
  assert.match(stamp, /^[0-9a-f]{64}$/);
  assert.equal(impact.bookingCount, 0);
  assert.equal((await post(admin, origin, accounts, { ...confirm(stamp), confirmed: false })).status(), 400);
  assert.equal((await post(admin, origin, accounts, confirm(stamp), "https://other.example")).status(), 403);

  // Change the impact after preview, without changing the member's version.
  const date = new Date(Date.now() + (24 * 24 + 8) * 3600000).toISOString().slice(0, 10);
  const booking = await browserRequest(ordinary, "/api/bookings", {
    requestId: randomUUID(), roomId: "a-201", date, start: "11:00", end: "11:30",
    purpose: "账号删除回归", people: 2, needs: "无", contactName: "测试", contactInfo: "分机2881",
  });
  assert.equal(booking.status, 200, JSON.stringify(booking.data));
  const file = await request(ordinary).post(origin + "/api/bookings/" + booking.data.id + "/attachments", {
    headers: { Origin: origin },
    multipart: {
      requestId: randomUUID(),
      file: { name: "测试.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") },
    },
  });
  assert.equal(file.status(), 200, await file.text());
  const key = booking.data.id + "/" + (await file.json()).attachment.id;
  assert.ok(fixture.state.objects.has(key));
  assert.equal((await post(admin, origin, accounts, confirm(stamp))).status(), 409);

  await admin.goto(origin + "/admin", { waitUntil: "networkidle" });
  await button(admin, "企业成员").click();
  const row = admin.getByRole("row").filter({ hasText: email });
  for (const protectedMember of [self, member]) {
    const protectedRow = admin.getByRole("row").filter({ hasText: protectedMember.email });
    await protectedRow.waitFor();
    assert.equal(await button(protectedRow, "删除管理员").count(), 0);
  }
  const dialog = admin.getByRole("dialog");
  const open = async () => {
    const pending = admin.waitForResponse((r) => r.url() === origin + accounts &&
      r.request().postDataJSON().action === "previewDelete");
    await button(row, "删除管理员").click();
    const response = await pending;
    assert.equal(response.status(), 200);
    const { impact, stamp: fresh } = await response.json();
    assert.notEqual(fresh, stamp);
    assert.equal(impact.email, email);
    assert.equal(impact.authRetained, false);
    assert.equal(impact.bookingCount, 1);
    assert.equal(impact.attachmentCount, 1);
    await dialog.getByText(/1 条预约、1 个附件/).waitFor();
    await dialog.getByText(email, { exact: false }).waitFor();
    assert.ok(await button(dialog, "确认删除").isEnabled());
  };
  await open();
  await screenshot(admin, "super-delete");
  await button(dialog, "取消").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(fixture.state.authWriteRequests, writes);
  assert.ok(fixture.state.objects.has(key));
  assert.ok((await dashboard(ordinary, origin)).bookings.some((b) => b.id === booking.data.id));
  await open();
  await submitAccount(admin, origin, "确认删除");
  await row.waitFor({ state: "detached" });
  const after = await dashboard(admin, origin);
  assert.ok(!after.members.some((m) => m.id === target.id));
  assert.ok(!after.bookings.some((b) => b.id === booking.data.id));
  assert.ok(before.bookings.every((b) => after.bookings.some((other) => other.id === b.id)));
  assert.ok(after.audit.some((a) => a.action === "admin.delete" && a.targetId === target.id && a.actor === self.id));
  assert.equal(fixture.state.authWriteRequests, writes + 1);
  assert.ok(!fixture.state.objects.has(key) && !fixture.state.authAccounts.has(email));
  assert.equal((await request(ordinary).get(origin + "/api/admin")).status(), 401);
  await login(ordinary, email, password, 401);

  const freshPassword = randomUUID();
  const created = await post(admin, origin, accounts, {
    action: "create", name: "重建管理员", email, password: freshPassword,
  });
  assert.equal(created.status(), 200);
  assert.equal((await request(ordinary).get(origin + "/api/admin")).status(), 401);
  await login(ordinary, email, freshPassword);
  const fresh = await dashboard(ordinary, origin);
  assert.notEqual(fresh.user.id, target.id);
  assert.ok(fresh.user.isAdmin && !fresh.user.isSuperAdmin);
  console.log("PASS admin deletion permissions, stale preview, cancel, booking and object cleanup, revoked session and email reuse");
}

export async function runSuperAdminScenarios({ session, fixture, origin, admin, employee, manager, password }) {
  const login = async (page, email, password, expected = 200) => {
    const response = await post(page, origin, "/auth/password", { email, password });
    assert.equal(response.status(), expected);
  };
  const ordinary = await session(null);
  const otherBrowser = await session(null);
  try {
    const current = await dashboard(admin, origin);
    assert.ok(current.user.isSuperAdmin && current.passwordMode);
    const supervisor = "admin@example.test";
    await login(otherBrowser, supervisor, password);
    const email = "added@example.test";
    const initial = randomUUID(), reset = randomUUID(), replacement = randomUUID();
    const fields = { name: "新增管理员甲", email, password: initial };
    const create = { action: "create", ...fields };
    assert.equal((await post(admin, origin, accounts, create, "https://other.example")).status(), 403);
    assert.equal((await post(employee, origin, accounts, create)).status(), 403);
    assert.equal((await post(admin, origin, accounts, { ...create, isSuperAdmin: true })).status(), 400);
    assert.equal(fixture.state.authWriteRequests, 0);

    await button(admin, "企业成员").click();
    await button(admin, "新增管理员").click();
    await admin.getByRole("dialog").getByText("新建邮箱账号", { exact: true }).click();
    await screenshot(admin, "super-create");
    await submitAccount(admin, origin, "确认新增", fields);
    const row = admin.getByRole("row").filter({ hasText: email });
    await button(row, "重置密码").waitFor();
    await screenshot(admin, "super-members");
    assert.equal((await post(admin, origin, accounts, { ...create, password: reset })).status(), 409);
    await login(ordinary, email, initial);
    const plain = await dashboard(ordinary, origin);
    assert.ok(plain.user.isAdmin && !plain.user.isSuperAdmin);
    assert.ok(!plain.members.some((m) => Object.hasOwn(m, "email")));
    const grant = { action: "grant", id: "replace_manager_a", email: "manager@example.test" };
    assert.equal((await post(ordinary, origin, accounts, grant)).status(), 403);
    assert.equal((await request(manager).get(origin + "/api/admin")).status(), 403);
    assert.equal((await post(admin, origin, accounts, grant)).status(), 200);
    const promoted = await dashboard(manager, origin);
    assert.ok(promoted.user.isAdmin && !promoted.user.isSuperAdmin);
    assert.equal((await post(admin, origin, accounts, grant)).status(), 409);
    const forbidden = { action: "reset", id: current.user.id, email: supervisor, password: reset };
    assert.equal((await post(admin, origin, accounts, forbidden)).status(), 403);
    assert.equal((await post(ordinary, origin, accounts, forbidden)).status(), 403);
    assert.equal((await post(admin, origin, accounts, { ...forbidden, id: plain.user.id })).status(), 409);
    assert.equal(fixture.state.authWriteRequests, 2);

    await button(row, "重置密码").click();
    await submitAccount(admin, origin, "确认重置", { password: reset });
    assert.equal((await request(ordinary).get(origin + "/api/admin")).status(), 401);
    await login(ordinary, email, initial, 401);
    await login(ordinary, email, reset);
    await reviewBooking({ admin, ordinary, employee, origin });

    const wrong = { action: "change", currentPassword: randomUUID(), password: replacement };
    assert.equal((await post(admin, origin, accounts, wrong)).status(), 400);
    assert.equal(fixture.state.authWriteRequests, 3);
    assert.equal((await request(otherBrowser).get(origin + "/api/admin")).status(), 200);
    const desktop = admin.viewportSize();
    await admin.setViewportSize({ width: 390, height: 844 });
    await button(admin, "修改我的密码").click();
    await admin.getByRole("dialog").locator('input[name="currentPassword"]').waitFor();
    await screenshot(admin, "super-change-mobile");
    await submitAccount(admin, origin, "确认修改", { currentPassword: password, password: replacement });
    await admin.waitForURL((url) => url.pathname === "/auth/login");
    await admin.setViewportSize(desktop);
    assert.equal((await request(admin).get(origin + "/api/admin")).status(), 401);
    assert.equal((await request(otherBrowser).get(origin + "/api/admin")).status(), 401);
    await login(admin, supervisor, password, 401);
    await login(admin, supervisor, replacement);
    const { user, audit } = await dashboard(admin, origin);
    assert.equal(user.id, current.user.id);
    for (const [action, target] of [
      ["admin.create", plain.user.id], ["admin.grant", grant.id],
      ["password.reset", plain.user.id], ["password.change", user.id],
    ]) {
      assert.equal(audit.filter((a) => a.actor === user.id && a.action === action && a.targetId === target).length, 1);
    }
    for (const sample of [initial, reset, password, replacement])
      assert.equal(JSON.stringify(audit).includes(sample), false);
    console.log("PASS admin creation, existing-member grant, reset, own change, password and stale session rejection, no secrets in audit");
    await deleteAdmin({ admin, ordinary, employee, origin, fixture, email, password: reset, login });
  } finally {
    await Promise.all([ordinary, otherBrowser].map((p) => p.context().close()));
  }
}
