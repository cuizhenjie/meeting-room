import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { query } from "./gateway.mjs";
import { browserRequest } from "./scenarios.mjs";

const account = "test_admin_b";
const exact = (name) => ({ name, exact: true });
// The equipment section and its input share the accessible name deliberately.
// Target the input role so field operations never select the surrounding region.
const field = (dialog, name) => name === "配备设备"
  ? dialog.getByRole("textbox", exact(name))
  : dialog.getByLabel(name, { exact: true });
const button = (scope, name) => scope.getByRole("button", exact(name));
const sql = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const rows = (page) => page.getByRole("row").filter({ has: page.getByRole("button", { name: /^编辑/ }) });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function idle(page) {
  const refresh = button(page, "刷新管理数据");
  await refresh.waitFor();
  await page.waitForFunction((node) => !node.matches(":disabled"), await refresh.elementHandle());
}
async function focused(locator) {
  await locator.page().waitForFunction((node) => document.activeElement === node, await locator.elementHandle());
}
async function describedError(dialog, name) {
  return field(dialog, name).evaluate((node) => {
    const message = document.getElementById(node.getAttribute("aria-describedby"));
    if (!message || !node.closest("dialog").contains(message))
      throw Error("invalid field must reference its visible error description");
    return message.textContent.trim();
  });
}
async function tab(page, name) {
  await idle(page);
  await page.getByRole("navigation", exact("管理导航")).getByRole("button", exact(name)).click();
  await page.getByRole("heading", { ...exact(name), level: 1 }).waitFor();
}
async function open(page, trigger, title, touch = false) {
  await idle(page);
  await button(page, trigger)[touch ? "tap" : "click"]();
  const dialog = page.getByRole("dialog", exact(title));
  await dialog.waitFor();
  return dialog;
}
const responseFor = (page, origin, method) => page.waitForResponse((response) =>
  response.url() === origin + "/api/admin" && response.request().method() === method);
async function snapshot(page) {
  const response = await browserRequest(page, "/api/admin");
  assert.equal(response.status, 200, JSON.stringify(response));
  assert.equal(response.data.user.id, account);
  assert.equal(response.data.user.isAdmin, true);
  return response.data;
}
async function save(page, origin, dialog, name, touch = false) {
  const post = responseFor(page, origin, "POST");
  const read = responseFor(page, origin, "GET");
  await button(dialog, "保存")[touch ? "tap" : "click"]();
  const response = await post;
  const result = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(result));
  assert.equal((await read).status(), 200, "read after successful save");
  await dialog.waitFor({ state: "hidden" });
  await idle(page);
  await page.getByRole("status").filter({ hasText: "已保存" }).filter({ hasText: name }).waitFor();
  return result;
}
async function rejectedSave(page, origin, dialog, status) {
  const post = responseFor(page, origin, "POST");
  await button(dialog, "保存").click();
  const response = await post;
  assert.equal(response.status(), status, await response.text());
  await dialog.getByRole("alert").waitFor();
  await idle(page);
  assert.equal(await dialog.isVisible(), true);
}
async function refresh(page, origin) {
  const read = responseFor(page, origin, "GET");
  await button(page, "刷新管理数据").click();
  assert.equal((await read).status(), 200);
  await idle(page);
}
async function ordered(page, dialog, names) {
  const handles = await Promise.all(names.map((name) => field(dialog, name).elementHandle()));
  assert.equal(await page.evaluate((nodes) => nodes.slice(1).every((node, index) =>
    Boolean(nodes[index].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)), handles),
  true, "field reading/tab order: " + names.join(" → "));
}
function roomPayload(room, changes = {}) {
  return { action: "room.save", id: room.id, version: room.version, name: room.name,
    siteId: room.siteId, location: room.location, capacity: room.capacity,
    equipment: room.equipment, managerIds: room.managerIds, active: room.active, ...changes };
}

// Only one matching browser Request is intercepted. Fetching via route.fetch()
// still executes the real Next handler, RPC, transaction and audit write.
async function once(page, origin, method, handler) {
  const done = deferred();
  // Preserve the rejection until the caller awaits done, without an unhandled promise.
  done.promise.catch(() => {});
  let used = false;
  const routeHandler = async (route) => {
    if (used || route.request().method() !== method) return route.fallback();
    used = true;
    try {
      done.resolve(await handler(route));
    } catch (error) {
      done.reject(error);
      await route.abort("failed").catch(() => {});
    }
  };
  await page.route(origin + "/api/admin", routeHandler);
  return { done: done.promise, dispose: () => page.unroute(origin + "/api/admin", routeHandler) };
}

export async function runAdminUxScenarios({ session, origin, expectAdminFault }) {
  const token = randomUUID().slice(0, 8);
  const prefix = "ux-" + token;
  const twinName = "同名负责人 " + token;
  const managerA = prefix + "-manager-a";
  const managerB = prefix + "-manager-b";
  const twinLabel = (id) => twinName + "（" + id + "）";
  const memberId = prefix + "-member";
  const memberName = "交互成员 " + token;
  const siteName = "交互办公点 " + token;
  const roomName = "交互会议室 " + token;
  const pageMembers = Array.from({ length: 22 }, (_, index) => ({
    id: prefix + "-page-" + String(index + 1).padStart(2, "0"),
    name: "分页成员 " + token + " " + String(index + 1).padStart(2, "0"),
  }));
  const memberIds = [managerA, managerB, memberId, prefix + "-unknown", ...pageMembers.map((member) => member.id)];
  const siteIds = [];
  const roomIds = [];
  const evidence = { passed: false, checkedAt: new Date().toISOString(), cases: [], viewports: [] };
  const pages = [];
  const artifactDir = process.env.ADMIN_QA_DIR;
  let desktop;
  const record = (name, details = {}) => {
    evidence.cases.push({ name, passed: true, ...details });
    console.log("PASS admin UX: " + name);
  };
  async function screenshot(page, name) {
    if (!artifactDir) return;
    await mkdir(artifactDir, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: resolve(artifactDir, name + ".png"), animations: "disabled" });
  }
  async function geometry(page, dialog, name) {
    const measured = await dialog.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const area = (selector) => {
        const element = node.querySelector(selector);
        if (!element) return null;
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom,
          height: box.height, scrollTop: element.scrollTop,
          clientHeight: element.clientHeight, scrollHeight: element.scrollHeight };
      };
      const controls = [...node.querySelectorAll("input:not([type=hidden]), select, textarea, button")]
        .filter((control) => control.getClientRects().length)
        .map((control) => {
          const box = control.getBoundingClientRect();
          return { name: control.getAttribute("aria-label") || control.name || control.textContent.trim(),
            left: box.left, right: box.right, width: box.width };
        });
      return { viewport: { width: innerWidth, height: innerHeight }, pageWidth: document.documentElement.scrollWidth,
        dialog: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          clientWidth: node.clientWidth, scrollWidth: node.scrollWidth },
        form: area(".adm-form"), body: area(".adm-editor-body"), footer: area(".adm-editor-footer"), controls };
    });
    evidence.viewports.push({ name, ...measured });
    assert.ok(measured.pageWidth <= measured.viewport.width + 1, name + " page overflow");
    assert.ok(measured.dialog.left >= -1 && measured.dialog.right <= measured.viewport.width + 1,
      name + " dialog horizontal bounds");
    assert.ok(measured.dialog.top >= -1 && measured.dialog.bottom <= measured.viewport.height + 1,
      name + " dialog vertical bounds");
    assert.ok(measured.dialog.scrollWidth <= measured.dialog.clientWidth + 1, name + " dialog content overflow");
    assert.ok(measured.form && measured.body && measured.footer, name + " form/body/footer layout nodes");
    assert.equal(measured.form.scrollTop, 0, name + " form must not scroll its footer over fields");
    assert.ok(measured.body.bottom <= measured.footer.top + 1, name + " body overlaps footer");
    assert.ok(Math.abs(measured.footer.bottom - measured.dialog.bottom) <= 2, name + " footer detached from dialog bottom");
    for (const control of measured.controls)
      assert.ok(control.left >= measured.dialog.left - 2 && control.right <= measured.dialog.right + 2,
        name + " clipped control " + control.name);
  }
  try {
    // Disposable fixture rows only. These do not add bookings or change the
    // existing suite's today-count assumptions, identities or administrator roles.
    const members = [{ id: managerA, name: twinName }, { id: managerB, name: twinName }, ...pageMembers];
    await query("insert into mr_private.members(userid,display_name) values " +
      members.map((member) => "(" + sql(member.id) + "," + sql(member.name) + ")").join(","));
    desktop = await session(account, "/admin");
    pages.push(desktop);
    const counts = { GET: 0, POST: 0 };
    desktop.on("request", (request) => {
      if (request.url() === origin + "/api/admin" && request.method() in counts) counts[request.method()]++;
    });

    await tab(desktop, "企业成员");
    let dialog = await open(desktop, "新增成员", "新增成员");
    await focused(field(dialog, "成员姓名"));
    await ordered(desktop, dialog, ["成员姓名", "成员标识", "成员状态"]);
    await field(dialog, "成员标识").fill(memberId);
    await field(dialog, "成员姓名").fill("   ");
    let before = counts.POST;
    await button(dialog, "保存").click();
    await dialog.getByRole("alert").waitFor();
    await focused(field(dialog, "成员姓名"));
    assert.equal(counts.POST, before, "invalid form sends no mutation");
    assert.equal(await field(dialog, "成员标识").inputValue(), memberId);
    assert.equal(await field(dialog, "成员姓名").inputValue(), "   ");
    await field(dialog, "成员姓名").fill(memberName);
    await screenshot(desktop, "desktop-admin-ux-member-editor");
    await save(desktop, origin, dialog, memberName);
    await desktop.getByRole("searchbox", exact("搜索姓名或成员标识")).fill(memberId);
    dialog = await open(desktop, "编辑" + memberName, "编辑成员");
    assert.equal(await field(dialog, "成员标识").evaluate((node) => node.readOnly), true);
    await button(dialog, "取消").click();
    await dialog.waitFor({ state: "hidden" });
    await focused(button(desktop, "编辑" + memberName));
    record("member field order, first invalid focus, retained input and immutable identity");

    await tab(desktop, "办公地点");
    dialog = await open(desktop, "新增地点", "新增地点");
    await field(dialog, "地点名称").fill(siteName);
    await screenshot(desktop, "desktop-admin-ux-site-editor");
    let site = await save(desktop, origin, dialog, siteName);
    siteIds.push(site.id);
    dialog = await open(desktop, "新增地点", "新增地点");
    const concurrentSiteName = siteName + "（并发登记）";
    const concurrentSiteId = prefix + "-concurrent-site";
    // Create after the editor opens: its old snapshot cannot reject the name
    // locally, so the next UI submission exercises the real database 409.
    const concurrentSite = await browserRequest(desktop, "/api/admin", {
      action: "site.save", id: concurrentSiteId, version: 0, name: concurrentSiteName,
    });
    assert.equal(concurrentSite.status, 200, JSON.stringify(concurrentSite));
    siteIds.push(concurrentSiteId);
    await field(dialog, "地点名称").fill(concurrentSiteName);
    await rejectedSave(desktop, origin, dialog, 409);
    assert.equal(await field(dialog, "地点名称").inputValue(), concurrentSiteName);
    assert.match(await describedError(dialog, "地点名称"), /名称已存在/);
    assert.equal(await dialog.getByRole("alert").innerText(), "有 1 项内容需要完善。");
    assert.equal(await button(dialog, "载入最新资料").count(), 0, "business conflict is not a version reload");
    await button(dialog, "取消").click();
    await button(dialog, "放弃修改").click();
    await dialog.waitFor({ state: "hidden" });
    record("real duplicate-site 409 keeps input and does not offer version replacement");

    await tab(desktop, "会议室");
    dialog = await open(desktop, "新增会议室", "新增会议室");
    await focused(field(dialog, "会议室名称"));
    await ordered(desktop, dialog, ["会议室名称", "所属地点", "具体位置", "座位容量", "配备设备", "搜索负责人", "开放状态"]);
    await field(dialog, "会议室名称").fill(roomName);
    await field(dialog, "所属地点").selectOption(site.id);
    await field(dialog, "具体位置").fill("交互楼 2 层东侧");
    for (const invalid of ["0", "1.5"]) {
      await field(dialog, "座位容量").fill(invalid);
      before = counts.POST;
      await button(dialog, "保存").click();
      await dialog.getByRole("alert").waitFor();
      await focused(field(dialog, "座位容量"));
      assert.equal(counts.POST, before);
      assert.equal(await field(dialog, "具体位置").inputValue(), "交互楼 2 层东侧");
      assert.equal(await field(dialog, "座位容量").evaluate((node) => node.validity.valid), false);
    }
    await field(dialog, "座位容量").fill("12");
    await field(dialog, "开放状态").selectOption("true");
    await button(dialog, "保存").click();
    await focused(field(dialog, "搜索负责人"));
    assert.match(await describedError(dialog, "搜索负责人"), /至少.*负责人/);
    assert.equal(counts.POST, before);
    const equipment = ["视频会议，双屏", "USB-C, HDMI", "移动白板"];
    await field(dialog, "配备设备").fill(equipment[0]);
    await field(dialog, "配备设备").press("Enter");
    await button(dialog, "移除设备" + equipment[0]).waitFor();
    assert.equal(counts.POST, before, "adding an equipment tag with Enter must not submit");
    await field(dialog, "配备设备").fill(equipment[1]);
    await button(dialog, "添加设备").click();
    await field(dialog, "配备设备").fill(equipment[2]); // Save includes an uncommitted final tag.
    await field(dialog, "搜索负责人").fill(managerA);
    await dialog.getByRole("checkbox", exact(twinLabel(managerA))).check();
    await field(dialog, "搜索负责人").fill(managerB);
    await dialog.getByRole("checkbox", exact(twinLabel(managerB))).check();
    await field(dialog, "搜索负责人").fill("不存在的负责人 " + token);
    await button(dialog, "移除负责人" + twinLabel(managerA)).waitFor();
    await button(dialog, "移除负责人" + twinLabel(managerB)).waitFor();
    await field(dialog, "搜索负责人").fill(twinName);
    assert.equal(await dialog.getByRole("checkbox", exact(twinLabel(managerA))).isChecked(), true);
    assert.equal(await dialog.getByRole("checkbox", exact(twinLabel(managerB))).isChecked(), true);
    await geometry(desktop, dialog, "1440x900 selected managers");
    await screenshot(desktop, "desktop-admin-ux-room-editor");

    const arrived = deferred();
    const release = deferred();
    const delayed = await once(desktop, origin, "POST", async (route) => {
      arrived.resolve();
      await release.promise;
      const response = await route.fetch();
      assert.equal(response.status(), 200, await response.text());
      const data = await response.json();
      await route.fulfill({ response });
      return data;
    });
    const post = responseFor(desktop, origin, "POST");
    const read = responseFor(desktop, origin, "GET");
    before = counts.POST;
    await button(dialog, "保存").click();
    await arrived.promise;
    try {
      assert.equal(await dialog.locator("input:not([type=hidden]), select, textarea")
        .evaluateAll((nodes) => nodes.every((node) => node.matches(":disabled"))), true, "all save-time fields frozen");
      const submit = dialog.locator('button[type="submit"]');
      assert.equal(await submit.isDisabled(), true);
      const box = await submit.boundingBox();
      await desktop.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await desktop.keyboard.press("Enter");
      await desktop.keyboard.press("Escape");
      assert.equal(await dialog.isVisible(), true);
      assert.equal(counts.POST, before + 1, "slow save has one browser mutation");
    } finally {
      release.resolve();
    }
    let room = await delayed.done;
    roomIds.push(room.id);
    assert.equal((await post).status(), 200);
    assert.equal((await read).status(), 200);
    await dialog.waitFor({ state: "hidden" });
    await idle(desktop);
    await delayed.dispose();
    await desktop.getByRole("status").filter({ hasText: roomName }).waitFor();
    room = (await snapshot(desktop)).rooms.find((item) => item.id === room.id);
    assert.deepEqual(room.equipment, equipment, "equipment punctuation and pending tag survive the real RPC");
    assert.deepEqual([...room.managerIds].sort(), [managerA, managerB].sort());
    assert.equal(await query("select count(*) from mr_private.admin_audit where target_id=" + sql(room.id)), "1");
    record("room order and validation; punctuation-safe tags; same-name manager search keeps selections; slow save freezes fields and writes once");

    // Each closing mechanism must preserve draft changes when the user stays.
    for (const close of ["取消", "关闭", "Escape"]) {
      dialog = await open(desktop, "编辑" + roomName, "编辑会议室");
      await focused(field(dialog, "会议室名称"));
      for (const item of equipment) await button(dialog, "移除设备" + item).waitFor();
      await field(dialog, "具体位置").fill("尚未保存 · " + close);
      before = counts.POST;
      if (close === "Escape") await desktop.keyboard.press("Escape");
      else await button(dialog, close).click();
      await button(dialog, "继续编辑").click();
      await desktop.waitForFunction((node) => node.contains(document.activeElement), await dialog.elementHandle());
      assert.equal(await field(dialog, "具体位置").inputValue(), "尚未保存 · " + close);
      assert.equal(counts.POST, before);
      await button(dialog, "保存").focus();
      await desktop.keyboard.press("Tab");
      assert.equal(await dialog.evaluate((node) => node.contains(document.activeElement)), true);
      await button(dialog, "关闭").focus();
      await desktop.keyboard.press("Shift+Tab");
      assert.equal(await dialog.evaluate((node) => node.contains(document.activeElement)), true);
      if (close === "Escape") await desktop.keyboard.press("Escape");
      else await button(dialog, close).click();
      await button(dialog, "放弃修改").click();
      await dialog.waitFor({ state: "hidden" });
      await focused(button(desktop, "编辑" + roomName));
      assert.equal(counts.POST, before);
    }
    record("cancel, close and Escape protect drafts; keyboard remains modal and focus returns to the editor trigger");

    dialog = await open(desktop, "编辑" + roomName, "编辑会议室");
    const localDraft = "保留本地修改 " + token;
    const externalLocation = "另一管理员已保存 " + token;
    await field(dialog, "具体位置").fill(localDraft);
    const concurrent = await browserRequest(desktop, "/api/admin", roomPayload(room, { location: externalLocation }));
    assert.equal(concurrent.status, 200, JSON.stringify(concurrent));
    await rejectedSave(desktop, origin, dialog, 409);
    assert.equal(await field(dialog, "具体位置").inputValue(), localDraft);
    const readsBeforeReload = counts.GET;
    await button(dialog, "载入最新资料").click();
    await button(dialog, "继续编辑").click();
    assert.equal(await field(dialog, "具体位置").inputValue(), localDraft);
    assert.equal(counts.GET, readsBeforeReload, "no reload before the user confirms replacement");
    await button(dialog, "载入最新资料").click();
    const reloaded = responseFor(desktop, origin, "GET");
    await button(dialog, "覆盖当前修改").click();
    assert.equal((await reloaded).status(), 200);
    await idle(desktop);
    await focused(field(dialog, "会议室名称"));
    assert.equal(await field(dialog, "具体位置").inputValue(), externalLocation);
    for (const item of equipment) await button(dialog, "移除设备" + item).waitFor();
    await button(dialog, "取消").click();
    await dialog.waitFor({ state: "hidden" });
    room = (await snapshot(desktop)).rooms.find((item) => item.id === room.id);
    record("real stale-version conflict preserves the draft until explicit replacement, then loads current fields and tags");

    await tab(desktop, "企业成员");
    dialog = await open(desktop, "新增成员", "新增成员");
    const unknownName = "回执核对成员 " + token;
    const unknownId = prefix + "-unknown";
    await field(dialog, "成员姓名").fill(unknownName);
    await field(dialog, "成员标识").fill(unknownId);
    const lostAck = await once(desktop, origin, "POST", async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200, await response.text());
      expectAdminFault(desktop, route.request(), 502, "admin mutation committed, acknowledgment lost");
      await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "测试：写入回执丢失" }) });
    });
    before = counts.POST;
    await rejectedSave(desktop, origin, dialog, 502);
    await lostAck.done;
    await lostAck.dispose();
    assert.match(await dialog.getByRole("alert").innerText(), /无法确认.*保存/);
    assert.equal(await field(dialog, "成员姓名").inputValue(), unknownName);
    assert.equal(await field(dialog, "成员姓名").isDisabled(), true);
    assert.equal(await button(dialog, "保存").isDisabled(), true);
    await screenshot(desktop, "desktop-admin-ux-unknown-save");
    const malformedRead = await once(desktop, origin, "GET", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: "null" });
    });
    const checked = responseFor(desktop, origin, "GET");
    await button(dialog, "核对保存结果").click();
    assert.equal((await checked).status(), 200);
    await malformedRead.done;
    await malformedRead.dispose();
    await dialog.getByRole("alert").filter({ hasText: "暂时无法核对保存结果" }).waitFor();
    await idle(desktop);
    assert.equal(await desktop.getByRole("heading", exact("管理员身份已失效")).count(), 0,
      "malformed HTTP 200 is a read failure, not an authorization failure");
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await field(dialog, "成员姓名").inputValue(), unknownName);
    assert.equal(await field(dialog, "成员标识").inputValue(), unknownId);
    assert.equal(await field(dialog, "成员姓名").isDisabled(), true);
    assert.equal(await button(dialog, "保存").isDisabled(), true);
    assert.equal(counts.POST, before + 1);
    record("malformed HTTP 200 reconciliation keeps the unknown draft and does not revoke administrator access");

    await button(dialog, "取消").click();
    await button(dialog, "放弃修改").click();
    await dialog.waitFor({ state: "hidden" });
    await idle(desktop);
    const unresolved = desktop.getByRole("alert").filter({ hasText: "保存结果尚未确认，请先刷新列表核对" });
    await unresolved.waitFor();
    assert.equal(await button(desktop, "新增成员").isDisabled(), true);
    assert.equal(await button(desktop, "编辑" + memberName).isDisabled(), true);
    await refresh(desktop, origin);
    await unresolved.waitFor({ state: "hidden" });
    await desktop.getByRole("status").filter({ hasText: "已确认保存" }).filter({ hasText: unknownName }).waitFor();
    assert.equal(await button(desktop, "新增成员").isEnabled(), true);
    assert.equal(await button(desktop, "编辑" + memberName).isEnabled(), true);
    assert.equal(counts.POST, before + 1, "unknown acknowledgment reconciliation performs no extra write");
    assert.equal(await query("select count(*) from mr_private.admin_audit where target_id=" + sql(unknownId)), "1");
    record("closing an unknown save locks further edits until read-only refresh confirms exactly one committed write");

    await tab(desktop, "办公地点");
    dialog = await open(desktop, "编辑" + siteName, "编辑地点");
    const renamedSite = siteName + "（已改名）";
    await field(dialog, "地点名称").fill(renamedSite);
    const failedRead = await once(desktop, origin, "GET", async (route) => {
      expectAdminFault(desktop, route.request(), 503, "catalog read fails once after a confirmed successful write");
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "测试：最新列表暂不可读" }) });
    });
    const savedPost = responseFor(desktop, origin, "POST");
    const failedGet = responseFor(desktop, origin, "GET");
    before = counts.POST;
    await button(dialog, "保存").click();
    assert.equal((await savedPost).status(), 200);
    assert.equal((await failedGet).status(), 503);
    await failedRead.done;
    await failedRead.dispose();
    await dialog.waitFor({ state: "hidden" });
    await idle(desktop);
    await desktop.getByRole("status").filter({ hasText: "已保存" }).filter({ hasText: renamedSite }).waitFor();
    const refreshError = desktop.getByRole("alert").filter({ hasText: "变更已保存" });
    await refreshError.waitFor();
    await refresh(desktop, origin);
    await refreshError.waitFor({ state: "hidden" });
    await button(desktop, "编辑" + renamedSite).waitFor();
    assert.equal(counts.POST, before + 1);
    site = (await snapshot(desktop)).sites.find((item) => item.id === site.id);
    record("successful write plus failed follow-up read stays saved, then manual refresh recovers without resubmission");

    await tab(desktop, "会议室");
    for (const active of [false, true]) {
      dialog = await open(desktop, "编辑" + roomName, "编辑会议室");
      await field(dialog, "开放状态").selectOption(String(active));
      await save(desktop, origin, dialog, roomName);
      await desktop.getByLabel("筛选会议室状态", { exact: true }).selectOption(String(active));
      const row = rows(desktop).filter({ hasText: roomName });
      await row.waitFor();
      assert.match(await row.innerText(), active ? /开放预约/ : /暂停预约/);
      await button(desktop, "清空筛选").click();
    }
    await desktop.getByRole("searchbox", exact("搜索会议室")).fill("USB-C, HDMI");
    await desktop.getByLabel("筛选办公地点", { exact: true }).selectOption(site.id);
    await desktop.getByLabel("筛选会议室状态", { exact: true }).selectOption("true");
    assert.equal(await rows(desktop).count(), 1);
    assert.match(await rows(desktop).innerText(), new RegExp(token));
    await tab(desktop, "办公地点");
    await tab(desktop, "会议室");
    assert.equal(await desktop.getByRole("searchbox", exact("搜索会议室")).inputValue(), "USB-C, HDMI");
    assert.equal(await desktop.getByLabel("筛选办公地点", { exact: true }).inputValue(), site.id);
    assert.equal(await desktop.getByLabel("筛选会议室状态", { exact: true }).inputValue(), "true");
    await desktop.getByRole("searchbox", exact("搜索会议室")).fill("没有匹配项 " + token);
    await desktop.getByText(/^没有符合条件的会议室，/).waitFor();
    assert.equal(await rows(desktop).count(), 0);
    await screenshot(desktop, "desktop-admin-ux-no-results");
    await button(desktop, "清空筛选").click();
    assert.equal(await desktop.getByRole("searchbox", exact("搜索会议室")).inputValue(), "");
    assert.equal(await desktop.getByLabel("筛选办公地点", { exact: true }).inputValue(), "");
    assert.equal(await desktop.getByLabel("筛选会议室状态", { exact: true }).inputValue(), "");
    await button(desktop, "编辑" + roomName).waitFor();
    record("UI room lifecycle, combined equipment/site/status filters, no-match state and one-action filter reset");

    await tab(desktop, "企业成员");
    const memberSearch = desktop.getByRole("searchbox", exact("搜索姓名或成员标识"));
    await memberSearch.fill(prefix + "-page-");
    await desktop.getByText(/^共\s+22\s+位成员$/).waitFor();
    assert.equal(await rows(desktop).count(), 20);
    assert.equal(await button(desktop, "上一页").isDisabled(), true);
    const firstIds = await rows(desktop).allTextContents();
    await button(desktop, "下一页").click();
    assert.equal(await rows(desktop).count(), 2);
    assert.equal(await button(desktop, "下一页").isDisabled(), true);
    const lastIds = await rows(desktop).allTextContents();
    assert.equal(new Set([...firstIds, ...lastIds]).size, 22, "pagination has no duplicate rows");
    await memberSearch.fill(pageMembers[0].id);
    assert.equal(await rows(desktop).count(), 1, "search resets the second-page position");
    assert.match(await rows(desktop).innerText(), new RegExp(pageMembers[0].id));
    await memberSearch.fill(prefix + "-page-");
    assert.equal(await rows(desktop).count(), 20);
    assert.equal(await button(desktop, "上一页").isDisabled(), true);
    await button(desktop, "清空筛选").click();
    assert.equal(await memberSearch.inputValue(), "");
    record("22-member pagination has no missing/duplicate records and filtering resets to the first page");

    const mobile = await session(account, "/admin", true);
    pages.push(mobile);
    await tab(mobile, "会议室");
    dialog = await open(mobile, "编辑" + roomName, "编辑会议室", true);
    await field(dialog, "具体位置").fill("手机 390 完整编辑后的位置");
    await field(dialog, "配备设备").fill("触屏演示设备");
    await button(dialog, "添加设备").tap();
    await field(dialog, "搜索负责人").fill(managerA);
    await dialog.getByRole("checkbox", exact(twinLabel(managerA))).uncheck();
    await dialog.getByRole("checkbox", exact(twinLabel(managerA))).check();
    await field(dialog, "开放状态").selectOption("false");
    await geometry(mobile, dialog, "390x844 complete edit");
    await button(dialog, "保存").scrollIntoViewIfNeeded();
    await screenshot(mobile, "mobile-admin-ux-390-editor");
    await save(mobile, origin, dialog, roomName, true);
    await mobile.setViewportSize({ width: 320, height: 568 });
    dialog = await open(mobile, "编辑" + roomName, "编辑会议室", true);
    assert.equal(await field(dialog, "具体位置").inputValue(), "手机 390 完整编辑后的位置");
    await button(dialog, "移除设备触屏演示设备").waitFor();
    await field(dialog, "具体位置").fill("   ");
    await button(dialog, "保存").tap();
    await focused(field(dialog, "具体位置"));
    await dialog.getByRole("alert").waitFor();
    assert.equal(await describedError(dialog, "具体位置"), "请填写具体位置。");
    assert.equal(await dialog.getByText("请填写具体位置。", { exact: true }).count(), 1,
      "field guidance is not repeated in the footer");
    assert.equal(await dialog.getByRole("alert").innerText(), "有 1 项内容需要完善。");
    await geometry(mobile, dialog, "320x568 invalid field focus");
    await screenshot(mobile, "mobile-admin-ux-320-validation");
    await field(dialog, "具体位置").fill("手机 320 修正后保存的位置");
    await field(dialog, "开放状态").selectOption("true");
    await button(dialog, "保存").scrollIntoViewIfNeeded();
    const saveBox = await button(dialog, "保存").boundingBox();
    assert.ok(saveBox.y >= 0 && saveBox.y + saveBox.height <= 569, "short-screen save button remains reachable");
    await save(mobile, origin, dialog, roomName, true);
    const mobileSnapshot = await snapshot(mobile);
    const mobileRoom = mobileSnapshot.rooms.find((item) => item.id === room.id);
    assert.equal(mobileRoom.location, "手机 320 修正后保存的位置");
    assert.equal(mobileRoom.active, true);
    assert.deepEqual(mobileRoom.equipment, [...equipment, "触屏演示设备"]);
    await screenshot(mobile, "mobile-admin-ux-320-saved");
    record("390px touch edit and 320px short-screen validation recovery both save real data without clipping");

    // Only the next GET's presentation snapshot is replaced for prerequisite
    // states; the database, credentials and real mutation contract stay intact.
    await tab(desktop, "会议室");
    const noSites = await once(desktop, origin, "GET", async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      const data = await response.json();
      await route.fulfill({ response, json: { ...data, sites: [], rooms: [], bookings: [] } });
    });
    await refresh(desktop, origin);
    await noSites.done;
    await noSites.dispose();
    assert.equal(await button(desktop, "新增会议室").isDisabled(), true);
    await button(desktop, "管理地点").click();
    await desktop.getByRole("heading", { ...exact("办公地点"), level: 1 }).waitFor();
    await refresh(desktop, origin);
    await tab(desktop, "会议室");
    const noManagers = await once(desktop, origin, "GET", async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      const data = await response.json();
      await route.fulfill({ response, json: { ...data, rooms: [], bookings: [],
        members: data.members.map((member) => ({ ...member, active: false })) } });
    });
    await refresh(desktop, origin);
    await noManagers.done;
    await noManagers.dispose();
    await button(desktop, "管理成员").waitFor();
    dialog = await open(desktop, "新增会议室", "新增会议室");
    assert.equal(await field(dialog, "开放状态").inputValue(), "false");
    assert.equal(await dialog.getByRole("checkbox").count(), 0);
    await button(dialog, "取消").click();
    await dialog.waitFor({ state: "hidden" });
    await button(desktop, "管理成员").click();
    await desktop.getByRole("heading", { ...exact("企业成员"), level: 1 }).waitFor();
    await refresh(desktop, origin);
    record("missing-site action guides setup and no-active-manager room defaults to paused using isolated display snapshots");

    // Commit a real edit, then deny only its follow-up read in a separate UI
    // session. The database administrator grant and other sessions stay valid.
    const denied = await session(account, "/admin");
    pages.push(denied);
    await tab(denied, "办公地点");
    const deniedEditor = await open(denied, "编辑" + site.name, "编辑地点");
    const committedName = site.name + "（保存后读取失权）";
    await field(deniedEditor, "地点名称").fill(committedName);
    const deniedRead = await once(denied, origin, "GET", async (route) => {
      await route.fulfill({ status: 403, contentType: "application/json",
        body: JSON.stringify({ error: "测试：后续读取时管理员身份失效" }) });
    });
    const committedPost = responseFor(denied, origin, "POST");
    const deniedGet = responseFor(denied, origin, "GET");
    await button(deniedEditor, "保存").click();
    assert.equal((await committedPost).status(), 200, "edit committed before access-loss response");
    assert.equal((await deniedGet).status(), 403);
    await deniedRead.done;
    await deniedRead.dispose();
    await denied.getByRole("heading", { ...exact("管理员身份已失效"), level: 1 }).waitFor();
    await denied.getByRole("alert").filter({ hasText: "变更已保存，随后读取台账时管理员身份失效" }).waitFor();
    assert.equal(await denied.getByRole("navigation", exact("管理导航")).count(), 0);
    assert.equal(await button(denied, "新增地点").count(), 0);
    assert.equal(await denied.getByRole("button", { name: /^编辑/ }).count(), 0);
    assert.equal(await denied.getByRole("dialog").count(), 0);
    const actualAfterDenial = await snapshot(desktop);
    assert.equal(actualAfterDenial.sites.find((item) => item.id === site.id).name, committedName);
    await denied.context().close();
    pages.pop();
    record("a committed edit followed by one denied read reports saved access loss and removes editing controls without revoking the real grant");

    // Remove this suite's fixture rows before later auth/cutover phases.
    await query("begin; delete from mr_private.room_managers where room_id in (" + roomIds.map(sql).join(",") + ");" +
      "delete from mr_private.rooms where id in (" + roomIds.map(sql).join(",") + ");" +
      "delete from mr_private.sites where id in (" + siteIds.map(sql).join(",") + ");" +
      "delete from mr_private.members where userid in (" + memberIds.map(sql).join(",") + ");" +
      "delete from mr_private.admin_audit where target_id in (" + [...roomIds, ...siteIds, ...memberIds].map(sql).join(",") + "); commit;");
    await Promise.all(pages.map((page) => page.context().close()));
    evidence.passed = true;
  } catch (error) {
    evidence.failure = error.stack || error.message;
    if (artifactDir && desktop && !desktop.isClosed())
      await screenshot(pages.at(-1) || desktop, "admin-ux-failure").catch(() => {});
    throw error;
  } finally {
    if (artifactDir) {
      await mkdir(artifactDir, { recursive: true });
      await writeFile(resolve(artifactDir, "admin-ux.json"), JSON.stringify(evidence, null, 2) + "\n");
    }
  }
}
