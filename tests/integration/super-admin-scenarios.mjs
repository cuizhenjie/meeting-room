import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { browserRequest } from "./scenarios.mjs";

const accounts = "/api/admin/accounts";
const menus = "/api/admin/menus";
const defaultMenus = ["overview", "bookings"];
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const request = (page) => page.context().request;
const post = (page, origin, path, data, from = origin) =>
  request(page).post(origin + path, { headers: { Origin: from }, data });
async function dashboard(page, origin) {
  const response = await request(page).get(origin + "/api/admin");
  assert.equal(response.status(), 200);
  return response.json();
}

async function screenshot(page, name, { fullPage = false } = {}) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  if (!process.env.ADMIN_QA_DIR) return;
  await mkdir(process.env.ADMIN_QA_DIR, { recursive: true });
  await page.screenshot({ path: resolve(process.env.ADMIN_QA_DIR, name + ".png"), animations: "disabled", fullPage });
}

const memberType = (dialog) => dialog.getByRole("combobox", { name: "成员类型", exact: true });
async function openMemberDialog(page) {
  await button(page, "新增成员").waitFor();
  assert.equal(await button(page, "新增管理员").count(), 0);
  await button(page, "新增成员").click();
  const dialog = page.getByRole("dialog");
  await memberType(dialog).filter({ hasText: "普通成员" }).waitFor();
  return dialog;
}

async function selectMemberType(dialog, name) {
  await memberType(dialog).click();
  await dialog.getByRole("option").filter({ hasText: name }).click();
  await memberType(dialog).filter({ hasText: name }).waitFor();
}

async function grantExisting(dialog, origin, name) {
  await dialog.locator(".adm-account").getByRole("combobox").click();
  await dialog.getByRole("option").filter({ hasText: name }).click();
  assert.equal(await dialog.locator('input[type="password"]').count(), 0);
  assert.equal(await submitAccount(dialog.page(), origin, "确认授权"), "grant");
}

async function signInNewAccount(page, origin, { email, password, name }) {
  await page.getByLabel("邮箱", { exact: true }).fill(email);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await button(page, "登录").click();
  await page.waitForURL(origin + "/");
  await page.getByRole("banner").getByText(name, { exact: true }).waitFor();
}

export async function runWeComSuperAdminScenarios({ page, fixture, origin }) {
  const data = await dashboard(page, origin);
  assert.equal(data.user.isSuperAdmin, true);
  assert.equal(data.passwordMode, false);
  assert.ok(data.members.every((member) => member.email === null));
  await button(page, "企业成员").click();
  await button(page, "新增成员").waitFor();
  assert.equal(await button(page, "修改我的密码").count(), 0);
  assert.equal(await button(page, "重置密码").count(), 0);
  const secret = randomUUID();
  for (const data of [
    { action: "change", currentPassword: secret, password: randomUUID() },
    { action: "create", name: "无效账号", email: "blocked@example.test", password: secret },
    { action: "createMember", name: "无效成员", email: "blocked@example.test", password: secret },
    { action: "reset", id: "replace_employee_a", email: "employee@example.test", password: secret },
  ]) {
    assert.equal((await post(page, origin, accounts, data)).status(), 403);
  }
  assert.equal(fixture.state.passwordRequests, 0);
  assert.equal(fixture.state.authWriteRequests, 0);
  const member = data.members.find((m) => m.id === "replace_employee_a");
  const deletion = { action: "previewDeleteMember", id: member.id, version: member.version };
  const preview = await post(page, origin, accounts, deletion);
  assert.equal(preview.status(), 200);
  const { impact, stamp } = await preview.json();
  assert.equal(impact.email, null);
  assert.ok(impact.bindingCount > 0);
  const dialog = await openMemberDialog(page);
  await dialog.getByLabel("成员标识", { exact: true }).waitFor();
  assert.equal(await dialog.locator('input[type="password"],input[type="email"]').count(), 0);
  await selectMemberType(dialog, "场地管理员");
  await grantExisting(dialog, origin, /replace_employee_a/);
  const target = (await dashboard(page, origin)).members.find((m) => m.id === "replace_employee_a");
  assert.ok(target.isAdmin && !target.isSuperAdmin && !target.canGrant);
  assert.deepEqual(target.menuKeys, defaultMenus);
  assert.equal((await post(page, origin, accounts, { ...deletion, version: target.version })).status(), 403);
  const stale = { ...deletion, action: "deleteMember", confirmed: true, stamp, replacementId: null };
  assert.ok([403, 409].includes((await post(page, origin, accounts, stale)).status()));
  assert.ok((await dashboard(page, origin)).members.find((m) => m.id === target.id).isAdmin);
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
  return response.request().postDataJSON().action;
}

async function createOrdinaryMember({ admin, ordinary, employee, member, origin, fixture, login }) {
  const name = "新建普通成员", email = "new-member@example.test", password = randomUUID();
  const payload = { action: "createMember", name, email, password };
  const writes = fixture.state.authWriteRequests;
  for (const viewer of [ordinary, employee])
    assert.equal((await post(viewer, origin, accounts, payload)).status(), 403);
  assert.equal((await post(admin, origin, accounts, { ...payload, isAdmin: true })).status(), 400);

  await admin.goto(origin + "/admin#members", { waitUntil: "networkidle" });
  const dialog = await openMemberDialog(admin);
  const input = (key) => dialog.locator('input[name="' + key + '"]');
  await input("name").waitFor();
  await screenshot(admin, "super-create-member");
  const desktop = admin.viewportSize();
  await admin.setViewportSize({ width: 390, height: 844 });
  await screenshot(admin, "super-create-member-mobile");
  assert.ok(await dialog.evaluate((node) => {
    const { left, right } = node.getBoundingClientRect();
    return left >= 0 && right <= window.innerWidth && node.scrollWidth <= node.clientWidth;
  }), "member dialog must fit the mobile viewport without horizontal overflow");
  await admin.setViewportSize(desktop);
  let posts = 0;
  const countWrites = (r) => {
    if (r.method() === "POST" && r.url().startsWith(origin + "/api/admin")) posts++;
  };
  admin.on("request", countWrites);
  try {
    await dialog.getByText("登记已有账号", { exact: true }).click();
    const registrationId = dialog.getByLabel("成员标识", { exact: true });
    const newAccount = dialog.getByText("新建邮箱账号", { exact: true });
    const draftId = randomUUID();
    await registrationId.fill(draftId);
    assert.equal(await dialog.locator('input[type="password"]').count(), 0);
    await newAccount.click();
    await button(dialog, "放弃修改").waitFor();
    await button(dialog, "继续编辑").click();
    assert.equal(await registrationId.inputValue(), draftId);
    await newAccount.click();
    await button(dialog, "放弃修改").click();
    await input("password").waitFor();
    assert.equal(await registrationId.count(), 0);
    assert.equal(posts, 0, "switching away from a registration draft must not submit it");
    assert.equal(fixture.state.authWriteRequests, writes);
    await input("name").fill(name);
    await input("email").fill(email);
    await input("password").fill(password);
    await input("confirmPassword").fill(randomUUID());
    await button(dialog, "确认新增").click();
    await dialog.getByRole("alert").filter({ hasText: "密码不一致" }).waitFor();
    assert.equal(posts, 0);
    assert.equal(fixture.state.authWriteRequests, writes);
  } finally {
    admin.off("request", countWrites);
  }
  await input("confirmPassword").fill(password);
  for (const role of ["场地管理员", "普通成员"]) {
    await selectMemberType(dialog, role);
    assert.equal(await input("name").inputValue(), name);
    assert.equal(await input("email").inputValue(), email);
    for (const key of ["password", "confirmPassword"])
      assert.ok(await input(key).inputValue() === password, "type change must preserve " + key);
  }
  assert.equal(await submitAccount(admin, origin, "确认新增"), "createMember");
  assert.equal(fixture.state.authWriteRequests, writes + 1);
  const row = admin.getByRole("row").filter({ hasText: email });
  await button(row, "重置密码").waitFor();
  const snapshot = await dashboard(admin, origin);
  const target = snapshot.members.find((m) => m.email === email);
  assert.ok(target.active && target.canGrant && !target.isAdmin && !target.isSuperAdmin);
  assert.deepEqual(snapshot.audit.filter((a) => a.targetId === target.id).map((a) => a.action), ["member.create"]);
  assert.ok(!JSON.stringify(snapshot).includes(password));

  await signInNewAccount(member, origin, payload);
  const profile = (await browserRequest(member, "/api/bootstrap")).data.user;
  assert.equal(profile.id, target.id);
  assert.equal(profile.isAdmin, false);
  assert.equal(await member.getByRole("link", { name: "管理后台", exact: true }).count(), 0);
  assert.equal((await request(member).get(origin + "/api/admin")).status(), 403);
  const date = new Date(Date.now() + (26 * 24 + 8) * 3600000).toISOString().slice(0, 10);
  const booking = await browserRequest(member, "/api/bookings", {
    requestId: randomUUID(), roomId: "a-201", date, start: "11:00", end: "11:30",
    purpose: "普通成员登录验收", people: 2, needs: "无", contactName: name, contactInfo: "分机2882",
  });
  assert.equal(booking.status, 200);
  assert.equal(booking.data.status, "pending");
  const cancelled = await browserRequest(member, "/api/bookings/" + booking.data.id + "/actions", {
    action: "cancel", version: booking.data.version,
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, "cancelled");
  const reset = randomUUID();
  await button(row, "重置密码").click();
  await submitAccount(admin, origin, "确认重置", { password: reset });
  assert.equal((await request(member).get(origin + "/api/bootstrap")).status(), 401);
  await login(member, email, password, 401);
  await login(member, email, reset);
  assert.equal((await request(member).get(origin + "/api/admin")).status(), 403);
  console.log("PASS unified member dialog, retained fields, password confirmation, member sign-in, booking, reset and admin denial");
}

async function menuPermissions({ admin, ordinary, employee, origin, id }) {
  const before = await dashboard(admin, origin);
  const target = before.members.find((m) => m.id === id);
  assert.deepEqual(target.menuKeys, defaultMenus);
  assert.ok(Number.isInteger(target.menuVersion) && target.menuVersion > 0);
  const payload = { id, menuVersion: target.menuVersion, menuKeys: ["sites"] };
  for (const viewer of [ordinary, employee])
    assert.equal((await post(viewer, origin, menus, payload)).status(), 403);
  const peer = before.members.find((m) => m.id !== id && m.active && m.isAdmin && !m.isSuperAdmin);
  assert.equal((await post(ordinary, origin, menus, {
    id: peer.id, menuVersion: peer.menuVersion, menuKeys: ["sites"],
  })).status(), 403, "ordinary administrators cannot configure another administrator's menus");
  assert.equal((await post(admin, origin, menus, payload, "https://other.example")).status(), 403);
  assert.equal((await post(admin, origin, menus, { ...payload, id: before.user.id })).status(), 403);
  for (const extra of [{ isSuperAdmin: true }, { menuKeys: ["review"] }, { menuKeys: ["sites", "sites"] }])
    assert.equal((await post(admin, origin, menus, { ...payload, ...extra })).status(), 400);

  await admin.goto(origin + "/admin#permissions");
  await admin.getByRole("heading", { name: "菜单权限", level: 1 }).waitFor();
  const tree = admin.getByRole("group", { name: "可用菜单", exact: true });
  const checkbox = (name) => tree.getByRole("checkbox", { name, exact: true });
  const venue = tree.getByRole("treeitem", { name: "场地管理", exact: true });
  assert.ok(await checkbox("场地管理").isDisabled());
  assert.ok(await checkbox("办公地点").isDisabled());
  await screenshot(admin, "super-permissions-preview", { fullPage: true });
  await admin.getByRole("combobox", { name: "选择管理员" }).click();
  await admin.getByRole("option", { name: /新增管理员甲/ }).click();
  await admin.getByRole("combobox", { name: "选择管理员" }).filter({ hasText: "新增管理员甲" }).waitFor();
  assert.ok(await checkbox("总览与预约").isChecked());
  assert.ok(await checkbox("管理总览").isChecked());
  assert.ok(await checkbox("全站预约").isChecked());
  await button(admin, "全选").click();
  assert.equal(await tree.getByRole("checkbox", { checked: true }).count(), 9, "three groups and six menus");
  await button(admin, "清空").click();
  assert.equal(await tree.getByRole("checkbox", { checked: true }).count(), 0);
  await checkbox("场地管理").press("Space");
  assert.ok(await checkbox("办公地点").isChecked());
  assert.ok(await checkbox("会议室").isChecked());
  assert.equal(await checkbox("成员与审计").isChecked(), false);
  await checkbox("场地管理").press("Space");
  assert.equal(await tree.getByRole("checkbox", { checked: true }).count(), 0);
  await tree.getByText("办公地点", { exact: true }).click();
  assert.ok(await checkbox("办公地点").isChecked());
  assert.equal(await venue.getAttribute("aria-checked"), "mixed");
  const description = await checkbox("场地管理").evaluate((node) =>
    document.getElementById(node.getAttribute("aria-describedby"))?.textContent ?? "");
  assert.match(description, /部分选中/);
  await tree.getByText("场地管理", { exact: true }).click();
  assert.ok(await checkbox("办公地点").isChecked());
  assert.ok(await checkbox("会议室").isChecked());
  await tree.getByText("会议室", { exact: true }).click();
  assert.equal(await venue.getAttribute("aria-checked"), "mixed");
  await button(admin, "企业成员").click();
  await admin.getByRole("heading", { name: "企业成员", level: 1 }).waitFor();
  await button(admin, "菜单权限").click();
  await admin.getByRole("heading", { name: "菜单权限", level: 1 }).waitFor();
  assert.ok(await checkbox("办公地点").isChecked());
  assert.equal(await checkbox("全站预约").isChecked(), false);
  await screenshot(admin, "super-permissions", { fullPage: true });
  const desktop = admin.viewportSize();
  try {
    await admin.setViewportSize({ width: 390, height: 844 });
    await button(tree, "收起场地管理").click();
    await checkbox("办公地点").waitFor({ state: "hidden" });
    assert.equal(await venue.getAttribute("aria-checked"), "mixed");
    await button(tree, "展开场地管理").click();
    assert.ok(await checkbox("办公地点").isChecked());
    assert.equal(await checkbox("会议室").isChecked(), false);
    const discard = await button(admin, "放弃修改").boundingBox();
    const save = await button(admin, "保存权限").boundingBox();
    assert.ok(discard && save, "mobile permission actions must be visible");
    assert.ok(Math.abs(discard.y - save.y) <= 1, "mobile permission actions must share a row");
    assert.ok(Math.abs(discard.width - save.width) <= 1, "mobile permission actions must be equally wide");
    await screenshot(admin, "super-permissions-mobile", { fullPage: true });
    await button(tree, "收起场地管理").click();
  } finally {
    await admin.setViewportSize(desktop);
  }
  assert.equal(await venue.getAttribute("aria-expanded"), "false");
  const saved = admin.waitForResponse((r) => r.url() === origin + menus && r.request().method() === "POST");
  const refreshed = admin.waitForResponse((r) => r.url() === origin + "/api/admin" && r.request().method() === "GET");
  await button(admin, "保存权限").click();
  const response = await saved;
  assert.deepEqual(response.request().postDataJSON(), payload);
  assert.equal(response.status(), 200);
  const latest = await (await refreshed).json();
  const updated = latest.members.find((m) => m.id === id);
  assert.deepEqual(updated.menuKeys, ["sites"]);
  assert.equal(updated.menuVersion, target.menuVersion + 1);
  await admin.getByText("菜单权限已保存", { exact: true }).waitFor();
  assert.ok(await button(admin, "保存权限").isDisabled());
  assert.equal(await venue.getAttribute("aria-checked"), "mixed");
  if (await venue.getAttribute("aria-expanded") === "false") await button(tree, "展开场地管理").click();
  assert.ok(await checkbox("办公地点").isChecked());
  assert.ok(latest.audit.some((a) => a.action === "admin.menus" && a.targetId === id && a.actor === before.user.id));
  assert.equal((await post(admin, origin, menus, { ...payload, menuKeys: [] })).status(), 409);

  // Reuse the signed-in browser. A forbidden deep link must not restore a hidden menu.
  await ordinary.goto(origin + "/admin#permissions");
  await ordinary.waitForURL(origin + "/admin#sites");
  await ordinary.getByRole("heading", { name: "办公地点", level: 1 }).waitFor();
  const navigation = ordinary.getByRole("navigation", { name: "管理导航" });
  assert.deepEqual(await navigation.getByRole("button").allTextContents(), ["办公地点"]);
  assert.equal(await button(ordinary, "保存权限").count(), 0);
  const limited = await dashboard(ordinary, origin);
  assert.deepEqual(limited.user.menuKeys, ["sites"]);
  for (const key of ["rooms", "members", "bookings", "audit"]) assert.deepEqual(limited[key], []);
  const site = limited.sites[0];
  const edit = { action: "site.save", id: site.id, name: site.name, version: site.version };
  assert.equal((await post(ordinary, origin, "/api/admin", edit)).status(), 200);

  // Revoke all menus while the old dashboard is still on screen.
  assert.equal((await post(admin, origin, menus, { id, menuVersion: updated.menuVersion, menuKeys: [] })).status(), 200);
  assert.equal((await post(ordinary, origin, "/api/admin", edit)).status(), 403);
  await button(ordinary, "刷新管理数据").click();
  await ordinary.getByRole("heading", { name: "暂无可用菜单", level: 1 }).waitFor();
  await ordinary.waitForURL(origin + "/admin");
  assert.equal(await navigation.count(), 0);
  const empty = await dashboard(ordinary, origin);
  assert.deepEqual(empty.user.menuKeys, []);
  for (const key of ["sites", "rooms", "members", "bookings", "audit"]) assert.deepEqual(empty[key], []);
  await ordinary.goto(origin + "/");
  await ordinary.getByRole("banner").getByText("新增管理员甲", { exact: true }).waitFor();
  for (const name of ["管理后台", "预约审核"])
    assert.equal(await ordinary.getByRole("link", { name, exact: true }).count(), 0);
  const revoked = (await dashboard(admin, origin)).members.find((m) => m.id === id);
  assert.equal((await post(admin, origin, menus, { id, menuVersion: revoked.menuVersion, menuKeys: defaultMenus })).status(), 200);
  assert.deepEqual((await dashboard(ordinary, origin)).user.menuKeys, defaultMenus);
  await ordinary.goto(origin + "/admin");
  await ordinary.getByRole("heading", { name: "管理总览", level: 1 }).waitFor();
  console.log("PASS menu defaults, super-admin configuration, stale updates, filtered reads and immediate revocation");
}

function homeSlot(page, { roomId, date, start }) {
  return page.locator(`.slot-cell[data-room="${roomId}"][data-date="${date}"][data-start="${start}"]`);
}

async function openHomeDay(page, origin, booking) {
  await page.goto(origin + "/");
  await page.getByLabel("查看日期", { exact: true }).fill(booking.date);
  await homeSlot(page, booking).waitFor();
}

async function checkReviewList(page, origin, booking) {
  await page.waitForURL(origin + "/admin#review");
  await page.getByRole("heading", { name: "预约审核", level: 1 }).waitFor();
  assert.equal(await page.getByLabel("筛选预约日期").inputValue(), booking?.date ?? "");
  assert.equal(await page.getByLabel("筛选会议室").inputValue(), booking?.roomId ?? "");
  assert.equal(await page.getByRole("dialog").count(), 0);
  if (booking) {
    const row = page.getByRole("row").filter({ hasText: booking.date })
      .filter({ hasText: booking.start + "–" + booking.end });
    await row.getByRole("button", { name: /^(审批|代审)$/ }).waitFor();
  }
}

async function reviewFromHome({ admin, ordinary, origin, snapshot, booking, own }) {
  const reminder = (page) => page.getByRole("link", { name: /有\s*\d+\s*条预约待审核/ });
  await openHomeDay(ordinary, origin, booking);
  assert.equal(await reminder(ordinary).count(), 0);
  await homeSlot(ordinary, booking).click();
  await ordinary.getByTestId("booking-detail").waitFor();
  await button(ordinary.getByRole("dialog"), "关闭").click();
  await ordinary.goto(origin + "/admin#review/" + booking.id);
  await ordinary.waitForURL(origin + "/admin#overview");
  await ordinary.getByRole("heading", { name: "管理总览", level: 1 }).waitFor();
  assert.equal(await ordinary.locator(".adm-agenda-row").filter({ hasText: "去审核" }).count(), 0);

  const reviewable = snapshot.bookings.filter((b) => b.canReview);
  const desktop = admin.viewportSize();
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.goto(origin + "/");
  const link = reminder(admin);
  await link.waitFor();
  assert.equal(await link.getAttribute("href"), "/admin#review");
  const text = (await link.innerText()).replace(/\s/g, "");
  assert.ok(text.includes(`有${reviewable.length}条预约待审核`) && text.includes("查看列表"), text);
  await screenshot(admin, "super-home-review-mobile");
  await link.click();
  await checkReviewList(admin, origin);

  await openHomeDay(admin, origin, own);
  const daySlot = homeSlot(admin, booking);
  assert.equal(await daySlot.innerText(), "待审核");
  assert.equal(await admin.locator(".legend").getByText("待审核", { exact: true }).count(), 1);
  assert.doesNotMatch(await admin.locator("main").innerText(), /每格\s*30\s*分钟|点首末格连选|电脑可拖动|手机长按后滑动/);
  await daySlot.scrollIntoViewIfNeeded();
  await screenshot(admin, "super-home-pending-mobile");
  await homeSlot(admin, own).click();
  const dialog = admin.getByRole("dialog");
  await dialog.getByRole("heading", { name: "本人预约不可自审" }).waitFor();
  await button(dialog, "关闭").click();
  await daySlot.click();
  await checkReviewList(admin, origin, booking);
  await screenshot(admin, "super-home-review-filtered-mobile");
  await button(admin, "清空筛选").click();
  await checkReviewList(admin, origin);
  await admin.setViewportSize(desktop);

  await openHomeDay(admin, origin, booking);
  await button(admin, "周视图").click();
  const weekday = (new Date(booking.date).getUTCDay() + 6) % 7;
  const week = admin.locator(".week tbody tr").filter({ has: admin.locator(`a[href^="/rooms/${booking.roomId}"]`) });
  const weekSlot = week.locator("td").nth(weekday).locator(".tile.pending")
    .filter({ hasText: booking.start + "–" + booking.end });
  const weekText = await weekSlot.innerText();
  assert.equal(weekText.match(/待审核/g)?.length, 1);
  assert.doesNotMatch(weekText, /待审批|去审批|去审核|›/);
  await weekSlot.scrollIntoViewIfNeeded();
  await screenshot(admin, "super-home-pending-week");
  await weekSlot.click();
  await checkReviewList(admin, origin, booking);

  // The first six upcoming slots depend on the time of day and earlier scenarios.
  await admin.getByLabel("筛选预约日期").fill("2035-12-31");
  await button(admin, "管理总览").click();
  const agenda = admin.locator("button.adm-agenda-row").filter({ hasText: "去审核" }).first();
  const roomName = await agenda.locator("b").innerText();
  const slot = await agenda.locator("small").innerText();
  const target = reviewable.find((b) => snapshot.rooms.some((r) => r.id === b.roomId && r.name === roomName)
    && slot === `${b.date} · ${b.start}–${b.end}`);
  assert.ok(target, roomName + " " + slot);
  await agenda.click();
  await checkReviewList(admin, origin, target);
  console.log("PASS home review count, mobile day, week, recent schedule, filter reset, own and ordinary access");
}

async function reviewBooking({ admin, ordinary, employee, origin }) {
  const date = new Date(Date.now() + (23 * 24 + 8) * 3600000).toISOString().slice(0, 10);
  const input = {
    requestId: randomUUID(), roomId: "a-201", date, start: "11:00", end: "11:30",
    purpose: "超管代审测试", people: 2, needs: "白板", contactName: "邮箱成员", contactInfo: "分机2873",
  };
  const booking = await browserRequest(employee, "/api/bookings", input);
  assert.equal(booking.status, 200);
  const own = await browserRequest(admin, "/api/bookings", {
    ...input, requestId: randomUUID(), start: "11:30", end: "12:00", purpose: "本人预约不可自审",
  });
  assert.equal(own.status, 200);
  const id = booking.data.id;
  const detail = origin + "/api/admin/bookings/" + id;
  const actions = "/api/bookings/" + id + "/actions";
  assert.equal((await request(ordinary).get(detail)).status(), 403);
  const approval = { action: "approve", version: booking.data.version };
  assert.equal((await post(ordinary, origin, actions, approval)).status(), 403);
  const snapshot = await dashboard(admin, origin);
  const otherBooking = snapshot.bookings.find((b) => b.id === id);
  const ownBooking = snapshot.bookings.find((b) => b.id === own.data.id);
  assert.ok(otherBooking.canReview && otherBooking.isOwn === false);
  assert.ok(ownBooking.isOwn && ownBooking.canReview === false);
  assert.ok(snapshot.bookings.every((b) => !Object.hasOwn(b, "ownerId")));
  assert.ok(!JSON.stringify(snapshot).includes(input.contactInfo));
  const rowFor = (page, time) => page.getByRole("row").filter({ hasText: date }).filter({ hasText: time });
  await button(ordinary, "全站预约").click();
  await button(ordinary, "刷新管理数据").click();
  await ordinary.getByLabel("筛选预约日期").fill(date);
  await rowFor(ordinary, "11:00–11:30").getByText("待审批", { exact: true }).waitFor();
  assert.equal(await ordinary.getByRole("button", { name: /^(审核|代审|审批)$/ }).count(), 0);

  await reviewFromHome({ admin, ordinary, origin, snapshot, booking: otherBooking, own: ownBooking });
  await admin.goto(origin + "/");
  const link = admin.getByRole("link", { name: "预约审核", exact: true });
  await link.waitFor();
  assert.equal(await link.getAttribute("href"), "/admin#review");
  await link.click();
  await admin.waitForURL(origin + "/admin#review");
  await admin.getByRole("heading", { name: "预约审核", level: 1 }).waitFor();
  await admin.getByLabel("筛选预约日期").fill(date);
  const pending = rowFor(admin, "11:00–11:30");
  const ownRow = rowFor(admin, "11:30–12:00");
  await button(pending, "代审").waitFor();
  assert.equal(await ownRow.count(), 0);
  await screenshot(admin, "super-review-list");

  await button(admin, "全站预约").click();
  await admin.waitForURL(origin + "/admin#bookings");
  await admin.getByLabel("筛选预约日期").fill(date);
  await ownRow.getByText("本人预约，不能自审", { exact: true }).waitFor();
  assert.equal(await button(ownRow, "审核").count(), 0);
  const review = button(pending, "审核");
  await review.waitFor();
  await screenshot(admin, "super-bookings");
  const desktop = admin.viewportSize();
  await admin.setViewportSize({ width: 390, height: 844 });
  await review.scrollIntoViewIfNeeded();
  await screenshot(admin, "super-bookings-mobile");
  await admin.setViewportSize(desktop);
  await review.click();
  const dialog = admin.getByRole("dialog");
  await dialog.getByText(input.contactInfo, { exact: true }).waitFor();
  await dialog.getByRole("heading", { name: input.purpose }).waitFor();
  await screenshot(admin, "super-review");
  await button(dialog, "通过预约").click();
  const decision = admin.waitForResponse((r) => r.url() === origin + actions && r.request().method() === "POST");
  await button(dialog, "确认通过").click();
  assert.equal((await (await decision).json()).status, "approved");
  await dialog.waitFor({ state: "hidden" });
  await pending.getByText("已通过", { exact: true }).waitFor();
  assert.equal(await review.count(), 0);
  assert.equal(admin.url(), origin + "/admin#bookings");
  assert.equal((await request(admin).get(detail)).status(), 409);
  assert.equal((await post(admin, origin, actions, approval)).status(), 409);
  const current = await dashboard(admin, origin);
  assert.equal(current.bookings.find((b) => b.id === id).canReview, false);
  assert.ok(current.audit.some((a) => a.action === "booking.approve" && a.targetId === id && a.actor === current.user.id));
  await openHomeDay(admin, origin, otherBooking);
  await homeSlot(admin, otherBooking).click();
  await admin.getByTestId("booking-detail").getByText("已通过", { exact: true }).waitFor();
  await admin.goto(origin + "/admin#review/" + id);
  await checkReviewList(admin, origin);
  await admin.getByText(/该预约当前不可审核/).waitFor();
  console.log("PASS 全站预约 review, own and ordinary restrictions, detail privacy, refreshed status and real actor audit");
}

async function reserveWithAttachment(page, origin, daysAhead) {
  const date = new Date(Date.now() + (daysAhead * 24 + 8) * 3600000).toISOString().slice(0, 10);
  const booking = await browserRequest(page, "/api/bookings", {
    requestId: randomUUID(), roomId: "a-201", date, start: "11:00", end: "11:30",
    purpose: "账号删除回归", people: 2, needs: "无", contactName: "测试", contactInfo: "分机2881",
  });
  assert.equal(booking.status, 200, JSON.stringify(booking.data));
  const file = await request(page).post(origin + "/api/bookings/" + booking.data.id + "/attachments", {
    headers: { Origin: origin },
    multipart: {
      requestId: randomUUID(),
      file: { name: "测试.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") },
    },
  });
  assert.equal(file.status(), 200, await file.text());
  return { bookingId: booking.data.id, key: booking.data.id + "/" + (await file.json()).attachment.id };
}

async function deleteActiveMember({ admin, ordinary, employee, member, origin, fixture, login }) {
  // Register a disposable Auth user as a member, without ever granting admin rights.
  const email = "outsider@example.test";
  const { user, password } = fixture.state.authAccounts.get(email);
  const registration = {
    action: "member.save", id: user.id, name: "可删除的企业成员", active: true, version: 0,
  };
  assert.equal((await post(admin, origin, "/api/admin", registration)).status(), 200);
  await login(member, email, password);
  assert.equal((await request(member).get(origin + "/api/admin")).status(), 403);
  const before = await dashboard(admin, origin);
  const target = before.members.find((m) => m.email === email);
  const self = before.members.find((m) => m.id === before.user.id);
  const administrator = before.members.find((m) => m.email === "added@example.test");
  assert.ok(target.active && !target.isAdmin && !target.isSuperAdmin);
  assert.ok(administrator.isAdmin && !administrator.isSuperAdmin);
  const preview = ({ id, version }) => ({ action: "previewDeleteMember", id, version });
  const confirm = (stamp) => ({
    ...preview(target), action: "deleteMember", confirmed: true, stamp, replacementId: null,
  });
  const writes = fixture.state.authWriteRequests;
  const legacyPreview = { ...preview(administrator), action: "previewDelete" };
  const legacyDelete = { ...legacyPreview, action: "delete", confirmed: true, stamp: "0".repeat(64), replacementId: null };
  for (const payload of [legacyPreview, legacyDelete]) {
    assert.equal((await post(admin, origin, accounts, payload)).status(), 400);
    assert.equal((await post(ordinary, origin, accounts, payload)).status(), 403);
  }
  for (const viewer of [ordinary, employee]) {
    assert.equal((await post(viewer, origin, accounts, preview(target))).status(), 403);
    assert.equal((await post(viewer, origin, accounts, confirm("0".repeat(64)))).status(), 403);
  }
  for (const protectedMember of [self, administrator]) {
    const denied = await post(admin, origin, accounts, preview(protectedMember));
    assert.equal(denied.status(), 403, "self and other administrators cannot be deleted");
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
  const { bookingId, key } = await reserveWithAttachment(member, origin, 24);
  assert.ok(fixture.state.objects.has(key));
  assert.equal((await post(admin, origin, accounts, confirm(stamp))).status(), 409);

  await admin.goto(origin + "/admin", { waitUntil: "networkidle" });
  await button(admin, "企业成员").click();
  const row = admin.getByRole("row").filter({ hasText: email });
  await button(row, "删除成员").waitFor();
  await row.getByText("已启用", { exact: true }).waitFor();
  assert.equal(await button(admin, "删除管理员").count(), 0);
  for (const protectedMember of [self, administrator]) {
    const protectedRow = admin.getByRole("row").filter({ hasText: protectedMember.email });
    await protectedRow.waitFor();
    assert.equal(await button(protectedRow, "删除成员").count(), 0);
  }
  await screenshot(admin, "member-active");
  const dialog = admin.getByRole("dialog");
  const open = async () => {
    const pending = admin.waitForResponse((r) => r.url() === origin + accounts &&
      r.request().postDataJSON().action === "previewDeleteMember");
    await button(row, "删除成员").click();
    const response = await pending;
    assert.equal(response.status(), 200);
    assert.deepEqual(response.request().postDataJSON(), preview(target));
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
  await screenshot(admin, "member-active-delete");
  await button(dialog, "取消").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(fixture.state.authWriteRequests, writes);
  assert.ok(fixture.state.objects.has(key));
  const cancelled = await dashboard(admin, origin);
  assert.deepEqual(cancelled.members.find((m) => m.id === target.id), target);
  assert.ok(cancelled.bookings.some((b) => b.id === bookingId));
  assert.equal((await request(member).get(origin + "/api/bootstrap")).status(), 200);
  await open();
  await submitAccount(admin, origin, "确认删除");
  await row.waitFor({ state: "detached" });
  const after = await dashboard(admin, origin);
  assert.ok(!after.members.some((m) => m.id === target.id));
  assert.ok(!after.bookings.some((b) => b.id === bookingId));
  assert.ok(before.bookings.every((b) => after.bookings.some((other) => other.id === b.id)));
  const audit = after.audit.filter((a) => a.targetId === target.id && a.actor === self.id);
  assert.equal(audit.filter((a) => a.action === "member.delete").length, 1);
  assert.ok(!audit.some((a) => a.action === "member.disable" || a.action === "admin.delete"));
  assert.deepEqual(after.members.find((m) => m.id === administrator.id), administrator);
  assert.equal(fixture.state.authWriteRequests, writes + 1);
  assert.ok(!fixture.state.objects.has(key) && !fixture.state.authAccounts.has(email));
  assert.equal((await request(member).get(origin + "/api/bootstrap")).status(), 401);
  await login(member, email, password, 401);

  const freshPassword = randomUUID();
  const created = await post(admin, origin, accounts, {
    action: "create", name: "重建管理员", email, password: freshPassword,
  });
  assert.equal(created.status(), 200);
  assert.equal((await request(member).get(origin + "/api/bootstrap")).status(), 401);
  await login(member, email, freshPassword);
  const fresh = await dashboard(member, origin);
  assert.notEqual(fresh.user.id, target.id);
  assert.ok(fresh.user.isAdmin && !fresh.user.isSuperAdmin);
  console.log("PASS direct active-member deletion, protected administrators, stale preview, cancel, cleanup, revoked session and email reuse");
}

async function disabledMember({ admin, ordinary, employee, member, origin, fixture, login }) {
  const email = "lifecycle@example.test";
  const password = randomUUID();
  const name = "临时场地管理员";
  const created = await post(admin, origin, accounts, { action: "create", name, email, password });
  assert.equal(created.status(), 200);
  await login(member, email, password);
  const before = await dashboard(admin, origin);
  const target = before.members.find((m) => m.email === email);
  const self = before.members.find((m) => m.id === before.user.id);
  const { id, version } = target;
  assert.equal((await dashboard(member, origin)).user.id, id);
  const { bookingId, key } = await reserveWithAttachment(member, origin, 25);
  const writes = fixture.state.authWriteRequests;
  const disable = { action: "disable", id, version, name: null, replacementId: null };
  for (const viewer of [ordinary, employee])
    assert.equal((await post(viewer, origin, accounts, disable)).status(), 403);
  assert.equal((await post(admin, origin, accounts, { ...disable, id: self.id, version: self.version })).status(), 403);
  assert.equal((await post(admin, origin, accounts, disable, "https://other.example")).status(), 403);
  assert.equal((await post(admin, origin, accounts, { ...disable, version: version + 1 })).status(), 409);

  // The password directory intentionally stops returning email once a member is disabled.
  const row = admin.getByRole("row").filter({ hasText: id });
  const dialog = admin.getByRole("dialog");
  const actionResponse = (action) => admin.waitForResponse((r) => r.url() === origin + accounts &&
    r.request().method() === "POST" && r.request().postDataJSON().action === action);
  await admin.goto(origin + "/admin#members", { waitUntil: "networkidle" });
  await button(admin, "刷新管理数据").click();
  await button(row, "停用").waitFor();
  const selfRow = admin.getByRole("row").filter({ hasText: self.email });
  await selfRow.waitFor();
  assert.equal(await button(selfRow, "停用").count(), 0);
  assert.equal(await button(row, "删除成员").count(), 0);
  await admin.getByRole("searchbox", { name: "搜索姓名或成员标识" }).fill(email);
  const pending = actionResponse("disable");
  await button(row, "停用").click();
  const response = await pending;
  assert.equal(response.status(), 200);
  assert.deepEqual(response.request().postDataJSON(), disable);
  const result = await response.json();
  assert.ok(result.ok && result.revoked && result.id === id && result.version === version + 1);
  await button(row, "删除成员").waitFor();
  await row.getByText("已停用", { exact: true }).waitFor();
  assert.ok(!(await row.innerText()).includes(email));
  assert.equal(await button(row, "删除管理员").count(), 0);
  await screenshot(admin, "member-disabled");
  const disabled = (await dashboard(admin, origin)).members.find((m) => m.id === id);
  assert.ok(!disabled.active && !disabled.isAdmin && !disabled.email && !disabled.menuKeys);
  for (const path of ["/api/bootstrap", "/api/admin"])
    assert.equal((await request(member).get(origin + path)).status(), 401);

  const preview = { action: "previewDeleteMember", id, version: disabled.version };
  for (const viewer of [ordinary, employee])
    assert.equal((await post(viewer, origin, accounts, preview)).status(), 403);
  const openDelete = async () => {
    const pending = actionResponse("previewDeleteMember");
    await button(row, "删除成员").click();
    const response = await pending;
    assert.equal(response.status(), 200);
    const { stamp, impact } = await response.json();
    assert.equal(impact.email, email);
    assert.equal(impact.authRetained, false);
    assert.equal(impact.bookingCount, 1);
    assert.equal(impact.attachmentCount, 1);
    await dialog.getByText(email, { exact: false }).waitFor();
    assert.ok(await button(dialog, "确认删除").isEnabled());
    return stamp;
  };
  const stamp = await openDelete();
  await screenshot(admin, "member-delete");
  await button(dialog, "取消").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(fixture.state.authWriteRequests, writes);
  assert.ok(fixture.state.authAccounts.has(email) && fixture.state.objects.has(key));
  assert.ok((await dashboard(admin, origin)).bookings.some((b) => b.id === bookingId));

  // Restore only the member, explicitly regrant, then exercise the original edit form.
  await button(row, "编辑" + name).click();
  await dialog.getByLabel("成员状态", { exact: true }).selectOption("true");
  await button(dialog, "保存").click();
  await dialog.waitFor({ state: "hidden" });
  const restored = (await dashboard(admin, origin)).members.find((m) => m.id === id);
  assert.ok(restored.active && !restored.isAdmin && restored.canGrant);
  await login(member, email, password);
  assert.equal((await request(member).get(origin + "/api/bootstrap")).status(), 200);
  assert.equal((await request(member).get(origin + "/api/admin")).status(), 403);
  assert.equal((await post(admin, origin, accounts, { action: "grant", id, email })).status(), 200);
  await button(admin, "刷新管理数据").click();
  await row.getByText("场地管理员", { exact: true }).waitFor();
  assert.equal(await button(row, "删除管理员").count(), 0);
  assert.equal(await button(row, "删除成员").count(), 0);
  await button(row, "编辑" + name).click();
  const updatedName = "已交接的管理员";
  await dialog.getByLabel("成员姓名", { exact: true }).fill(updatedName);
  await dialog.getByLabel("成员状态", { exact: true }).selectOption("false");
  const saved = actionResponse("disable");
  await button(dialog, "保存").click();
  assert.equal((await saved).status(), 200);
  await dialog.waitFor({ state: "hidden" });
  await row.getByText(updatedName, { exact: true }).waitFor();
  await button(row, "删除成员").waitFor();
  assert.equal((await request(member).get(origin + "/api/bootstrap")).status(), 401);
  const expired = { ...preview, action: "deleteMember", stamp, confirmed: true, replacementId: null };
  assert.equal((await post(admin, origin, accounts, expired)).status(), 409);
  assert.notEqual(await openDelete(), stamp);
  await submitAccount(admin, origin, "确认删除");
  await row.waitFor({ state: "detached" });
  const after = await dashboard(admin, origin);
  assert.ok(!after.members.some((m) => m.id === id));
  assert.ok(!after.bookings.some((b) => b.id === bookingId));
  assert.ok(before.bookings.every((b) => after.bookings.some((other) => other.id === b.id)));
  const audit = after.audit.filter((a) => a.targetId === id && a.actor === self.id);
  assert.equal(audit.filter((a) => a.action === "member.disable").length, 2);
  assert.equal(audit.filter((a) => a.action === "member.delete").length, 1);
  assert.equal(fixture.state.authWriteRequests, writes + 1);
  assert.ok(!fixture.state.authAccounts.has(email) && !fixture.state.objects.has(key));
  console.log("PASS one-click and editor disable, role revocation, member-only restore, deletion preview, cancel and cleanup");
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
    const dialog = await openMemberDialog(admin);
    await selectMemberType(dialog, "场地管理员");
    await dialog.locator('input[name="password"]').waitFor();
    await screenshot(admin, "super-create");
    assert.equal(await submitAccount(admin, origin, "确认新增", fields), "create");
    const row = admin.getByRole("row").filter({ hasText: email });
    await button(row, "重置密码").waitFor();
    await screenshot(admin, "super-members");
    assert.equal((await post(admin, origin, accounts, { ...create, password: reset })).status(), 409);
    await signInNewAccount(ordinary, origin, fields);
    const plain = await dashboard(ordinary, origin);
    assert.ok(plain.user.isAdmin && !plain.user.isSuperAdmin);
    assert.deepEqual(plain.user.menuKeys, defaultMenus);
    assert.deepEqual(plain.members, []);
    assert.deepEqual(plain.audit, []);
    const grant = { action: "grant", id: "replace_manager_a", email: "manager@example.test" };
    assert.equal((await post(ordinary, origin, accounts, grant)).status(), 403);
    assert.equal((await request(manager).get(origin + "/api/admin")).status(), 403);
    const grantDialog = await openMemberDialog(admin);
    await selectMemberType(grantDialog, "场地管理员");
    await grantDialog.getByText("授权已有成员", { exact: true }).click();
    await grantExisting(grantDialog, origin, /manager@example\.test/);
    const promoted = await dashboard(manager, origin);
    assert.ok(promoted.user.isAdmin && !promoted.user.isSuperAdmin);
    assert.deepEqual(promoted.user.menuKeys, defaultMenus);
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
    await menuPermissions({ admin, ordinary, employee, origin, id: plain.user.id });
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
    const member = await session(null);
    try {
      await createOrdinaryMember({ admin, ordinary, employee, member, origin, fixture, login });
      await deleteActiveMember({ admin, ordinary, employee, member, origin, fixture, login });
      await disabledMember({ admin, ordinary, employee, member, origin, fixture, login });
    } finally {
      await member.context().close();
    }
  } finally {
    await Promise.all([ordinary, otherBrowser].map((p) => p.context().close()));
  }
}
