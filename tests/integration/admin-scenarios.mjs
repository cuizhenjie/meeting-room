import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { query } from "./gateway.mjs";
import { browserRequest } from "./scenarios.mjs";

const adminId = "test_admin";
const employeeId = "replace_employee_a";
const firstManager = "replace_manager_a";
const secondManager = "replace_manager_b";
const newMember = "desk-coordinator";
const originalSite = "中关村协作中心";
const renamedSite = "中关村办公点";
const roomName = "云杉会议室";
const firstName = "陆晴";
const revisedName = "陆晴（行政）";
const nextWeek = () =>
  new Date(Date.now() + (8 * 24 + 8) * 3600000).toISOString().slice(0, 10);
const adminRequest = (page, payload) =>
  browserRequest(page, "/api/admin", payload);
const tabs = (page) => page.getByRole("navigation", { name: "管理导航" });

async function tab(page, name) {
  await tabs(page).getByRole("button", { name, exact: true }).click();
  await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
}
async function dialogFor(page, button) {
  await page.getByRole("button", { name: button, exact: true }).click();
  const panel = page.getByRole("dialog");
  await panel.waitFor();
  return panel;
}
async function save(page, origin, dialog) {
  const request = page.waitForResponse(
    (r) => r.url() === origin + "/api/admin" && r.request().method() === "POST",
  );
  const refresh = page.waitForResponse(
    (r) => r.url() === origin + "/api/admin" && r.request().method() === "GET",
  );
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  const response = await request;
  const data = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(data));
  assert.equal((await refresh).status(), 200, "saved catalog refresh succeeds");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => !document.querySelector('button[aria-label="刷新管理数据"]')?.disabled);
  return data;
}
async function screenshot(page, name, width) {
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    width,
    name + " horizontal overflow",
  );
  if (!process.env.ADMIN_QA_DIR) return;
  await mkdir(process.env.ADMIN_QA_DIR, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: resolve(process.env.ADMIN_QA_DIR, name + ".png"),
    animations: "disabled",
  });
}
function roomPayload(room, changes = {}) {
  return {
    action: "room.save",
    id: room.id,
    name: room.name,
    siteId: room.siteId,
    location: room.location,
    capacity: room.capacity,
    equipment: room.equipment,
    managerIds: room.managerIds,
    active: room.active,
    version: room.version,
    ...changes,
  };
}
async function ensurePrivateSnapshot(page) {
  const response = await adminRequest(page);
  assert.equal(response.status, 200, JSON.stringify(response));
  const snapshot = response.data;
  assert.equal(snapshot.user.id, adminId);
  assert.equal(snapshot.user.isAdmin, true);
  const allowed = new Set([
    "id",
    "roomId",
    "date",
    "start",
    "end",
    "status",
    "people",
  ]);
  for (const booking of snapshot.bookings) {
    for (const key of Object.keys(booking))
      assert.ok(
        allowed.has(key),
        "unexpected private booking property: " + key,
      );
  }
  const serialized = JSON.stringify(snapshot);
  for (const sensitive of [
    "测试私密会议事项",
    "测试分机001",
    "内部联络分机·6519",
    "访客接待材料",
    "保密联系分机",
  ]) {
    assert.ok(
      !serialized.includes(sensitive),
      "private booking field exposed to operational admin",
    );
  }
  return snapshot;
}

export async function runAdminScenarios({ session, origin }) {
  // The daily schedule should contain real rows even when the suite runs late in the day.
  // Only the disposable database is seeded directly; edits below drive the shipped UI/API.
  const fixtureDay = await query(`
    insert into mr_private.bookings(room_id,owner_id,request_id,original_payload,start_at,end_at,
      purpose,people,needs,contact_name,contact_info,status)
    select room_id,'replace_employee_a',gen_random_uuid()::text,'{}',
      timezone('Asia/Shanghai',now())::date + t0,timezone('Asia/Shanghai',now())::date + t1,
      '内部活动示例',n,'无','演示联系人','保密联系分机',st
    from (values ('a-201',time '09:30',time '10:30',8,'approved'),
      ('b-301',time '10:30',time '11:00',4,'pending'),
      ('c-401',time '14:00',time '15:30',12,'approved')) x(room_id,t0,t1,n,st);
    select to_char(timezone('Asia/Shanghai',now()), 'YYYY-MM-DD')`);
  const admin = await session(adminId, "/admin");
  const secondAdmin = await session("test_admin_b", "/admin");
  const employee = await session(employeeId, "/admin");
  const reviewer = await session(firstManager);
  assert.equal(new URL(admin.url()).pathname, "/admin");
  await tabs(admin).waitFor();
  assert.notEqual(new URL(employee.url()).pathname, "/admin");
  for (const user of [employee, reviewer]) {
    assert.equal(
      (await browserRequest(user, "/api/bootstrap")).data.user.isAdmin,
      false,
    );
    assert.equal(
      await user.getByRole("link", { name: "管理后台", exact: true }).count(),
      0,
    );
    assert.equal((await adminRequest(user)).status, 403);
    assert.equal(
      (
        await adminRequest(user, {
          action: "site.save",
          version: 0,
          id: "no-site",
          name: "试点地点",
        })
      ).status,
      403,
    );
  }
  const adminProfile = (await browserRequest(admin, "/api/bootstrap")).data
    .user;
  assert.equal(adminProfile.isAdmin, true);
  const anonymous = await admin
    .context()
    .request.get(origin + "/api/admin", { headers: { cookie: "" } });
  assert.equal(anonymous.status(), 401);
  const adminHome = await session(adminId);
  await adminHome.getByRole("link", { name: "管理后台", exact: true }).click();
  await tabs(adminHome).waitFor();
  await adminHome.context().close();
  const baseline = await ensurePrivateSnapshot(admin);
  assert.deepEqual(baseline.user.menuKeys.toSorted(), [
    "audit", "bookings", "members", "overview", "rooms", "sites",
  ], "an ordinary administrator created before migration 011 keeps all six menus");
  assert.ok(baseline.bookings.length >= 3 && baseline.rooms.length >= 4);
  for (const room of baseline.rooms) {
    assert.ok(
      room.siteId &&
        baseline.sites.some(
          (site) => site.id === room.siteId && site.name === room.site,
        ),
    );
  }
  console.log(
    "PASS admin authorization: OAuth deep link, role-specific navigation, anonymous rejection, employee and room-manager read/write denial; migrated sites mapped",
  );

  await tab(admin, "办公地点");
  let editor = await dialogFor(admin, "新增地点");
  await editor.getByLabel("地点名称", { exact: true }).fill(originalSite);
  const site = await save(admin, origin, editor);
  await tab(admin, "企业成员");
  editor = await dialogFor(admin, "新增成员");
  await editor.getByLabel("成员标识", { exact: true }).fill(newMember);
  await editor.getByLabel("成员姓名", { exact: true }).fill(firstName);
  await save(admin, origin, editor);
  await query("insert into mr_private.wecom_identities(corp_id,wecom_userid,member_id) values ('fake-enterprise','desk-coordinator','desk-coordinator')");
  editor = await dialogFor(admin, "编辑" + firstName);
  await editor.getByLabel("成员姓名", { exact: true }).fill(revisedName);
  await save(admin, origin, editor);

  editor = await dialogFor(admin, "新增成员");
  await editor.getByLabel("成员标识", { exact: true }).fill(newMember);
  await editor.getByLabel("成员姓名", { exact: true }).fill("重复登记");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await editor
    .getByRole("button", { name: "载入最新资料", exact: true })
    .click();
  await editor.getByRole("button", { name: "覆盖当前修改", exact: true }).click();
  await editor
    .getByRole("button", { name: "载入最新资料", exact: true })
    .waitFor({ state: "hidden" });
  assert.equal(
    await editor.getByLabel("成员姓名", { exact: true }).inputValue(),
    revisedName,
  );
  assert.equal(await editor.getByLabel("成员标识", { exact: true }).evaluate((input) => input.readOnly), true);
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  await tab(admin, "会议室");
  editor = await dialogFor(admin, "新增会议室");
  await editor.getByLabel("会议室名称", { exact: true }).fill(roomName);
  await editor.getByLabel("所属地点", { exact: true }).selectOption(site.id);
  await editor.getByLabel("具体位置", { exact: true }).fill("创新楼 · 2 层");
  await editor.getByLabel("座位容量", { exact: true }).fill("16");
  await editor
    .getByRole("textbox", { name: "配备设备", exact: true })
    .fill("无线投屏");
  await editor.getByRole("button", { name: "添加设备", exact: true }).click();
  await editor.getByRole("textbox", { name: "配备设备", exact: true }).fill("电子白板");
  await editor
    .getByRole("checkbox", { name: revisedName, exact: true })
    .check();
  await editor.getByRole("checkbox", { name: "孙宁", exact: true }).check();
  const newRoom = await save(admin, origin, editor);
  editor = await dialogFor(admin, "编辑" + roomName);
  await editor
    .getByLabel("具体位置", { exact: true })
    .fill("创新楼 · 2 层东侧");
  await save(admin, origin, editor);
  await tab(admin, "办公地点");
  editor = await dialogFor(admin, "编辑" + originalSite);
  await editor.getByLabel("地点名称", { exact: true }).fill(renamedSite);
  const renamed = await save(admin, origin, editor);
  assert.equal(site.id, renamed.id);
  await tab(admin, "会议室");
  let snapshot = await ensurePrivateSnapshot(admin);
  let room = snapshot.rooms.find((r) => r.id === newRoom.id);
  assert.equal(room.site, renamedSite);
  assert.equal(room.location, "创新楼 · 2 层东侧");
  assert.equal(room.capacity, 16);
  assert.deepEqual(
    [...room.managerIds].sort(),
    [newMember, secondManager].sort(),
  );
  const bootstrap = (await browserRequest(employee, "/api/bootstrap")).data;
  assert.ok(
    bootstrap.rooms.some(
      (r) =>
        r.id === newRoom.id &&
        r.site === renamedSite &&
        r.managerIds.includes(newMember),
    ),
  );
  await employee.reload();
  await employee
    .locator('a[href^="/rooms/' + newRoom.id + '"]')
    .first()
    .waitFor();
  await screenshot(admin, "desktop-rooms", 1440);
  editor = await dialogFor(admin, "编辑" + roomName);
  await screenshot(admin, "desktop-room-editor", 1440);
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  console.log(
    "PASS management UI: create and rename site, register and rename member, create and edit room with two coordinators, employee booking directory updates",
  );

  const input = {
    roomId: room.id,
    date: nextWeek(),
    start: "10:00",
    end: "11:00",
    purpose: "访客接待材料",
    people: 6,
    needs: "会务接待",
    contactName: "演示联系人",
    contactInfo: "保密联系分机",
    requestId: randomUUID(),
  };
  const created = await browserRequest(employee, "/api/bookings", input);
  assert.equal(created.status, 200, JSON.stringify(created));
  const booking = created.data;
  const actionPath = "/api/bookings/" + booking.id + "/actions";
  assert.equal(
    (
      await browserRequest(admin, actionPath, {
        action: "approve",
        version: booking.version,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await browserRequest(
        admin,
        "/api/bookings/" + booking.id + "/attachments",
      )
    ).status,
    403,
  );
  const disable = await adminRequest(
    admin,
    roomPayload(room, { active: false }),
  );
  assert.equal(disable.status, 409, JSON.stringify(disable));
  assert.equal(
    (await adminRequest(admin, roomPayload(room, { capacity: 3 }))).status,
    409,
  );
  assert.equal(
    (await adminRequest(admin, roomPayload(room, { managerIds: [employeeId] })))
      .status,
    409,
  );
  const member = snapshot.members.find((m) => m.id === newMember);
  const disableMember = () =>
    adminRequest(admin, {
      action: "member.save",
      id: member.id,
      name: member.name,
      active: false,
      version: member.version,
    });
  assert.equal((await disableMember()).status, 409);
  snapshot = await ensurePrivateSnapshot(admin);
  assert.ok(
    snapshot.bookings.some(
      (b) =>
        b.id === booking.id &&
        b.people === input.people &&
        b.roomId === room.id &&
        b.status === "pending",
    ),
  );

  // Same stored version is sent on both writes, as happens in two administrative tabs.
  const race = await Promise.all(
    ["创新楼 · 2 层西侧", "创新楼 · 2 层南侧"].map((location, i) =>
      adminRequest(
        i === 0 ? admin : secondAdmin,
        roomPayload(room, { location }),
      ),
    ),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  snapshot = await ensurePrivateSnapshot(admin);
  const afterRace = snapshot.rooms.find((r) => r.id === room.id);
  assert.equal(afterRace.version, room.version + 1);
  assert.equal(
    snapshot.audit.filter(
      (e) => e.targetId === room.id && e.version === afterRace.version,
    ).length,
    1,
  );
  editor = await dialogFor(admin, "编辑" + roomName);
  await editor.getByLabel("具体位置", { exact: true }).fill("另一位管理员尚未看到的位置");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await editor
    .getByRole("button", { name: "载入最新资料", exact: true })
    .click();
  await editor.getByRole("button", { name: "覆盖当前修改", exact: true }).click();
  await editor
    .getByRole("button", { name: "载入最新资料", exact: true })
    .waitFor({ state: "hidden" });
  assert.equal(
    await editor.getByLabel("具体位置", { exact: true }).inputValue(),
    afterRace.location,
  );
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  // Changing or removing an external identity immediately invalidates its existing privileged session.
  await query("delete from mr_private.wecom_identities where corp_id='fake-enterprise' and wecom_userid='test_admin'");
  assert.equal((await admin.context().request.get(origin + "/api/admin")).status(), 401);
  await query("insert into mr_private.members(userid,display_name) values ('qa-replacement','改绑测试成员'); insert into mr_private.wecom_identities values ('fake-enterprise','test_admin','qa-replacement')");
  assert.equal((await admin.context().request.get(origin + "/api/bootstrap")).status(), 401);
  await query("update mr_private.wecom_identities set member_id='test_admin' where corp_id='fake-enterprise' and wecom_userid='test_admin'");
  const coordinator = await session(newMember);
  await coordinator.goto(origin + "/?booking=" + booking.id);
  await coordinator
    .getByRole("button", { name: "通过预约", exact: true })
    .waitFor();
  const moved = await adminRequest(
    admin,
    roomPayload(afterRace, { managerIds: [firstManager] }),
  );
  assert.equal(moved.status, 200, JSON.stringify(moved));
  const handover = (await ensurePrivateSnapshot(admin)).audit.find(
    (e) => e.targetId === room.id && e.version === moved.data.version,
  );
  assert.deepEqual(
    [...handover.changes.managerIds.before].sort(),
    [newMember, secondManager].sort(),
  );
  assert.deepEqual(handover.changes.managerIds.after, [firstManager]);
  assert.equal(
    await query(
      "select count(*) from mr_private.notifications where booking_id='" +
        booking.id +
        "' and recipient='replace_manager_a' and version=1",
    ),
    "1",
  );
  assert.equal(
    (
      await browserRequest(coordinator, actionPath, {
        action: "approve",
        version: booking.version,
      })
    ).status,
    403,
  );
  const approved = await browserRequest(reviewer, actionPath, {
    action: "approve",
    version: booking.version,
  });
  assert.equal(approved.status, 200, JSON.stringify(approved));
  assert.equal((await disableMember()).status, 200);
  assert.equal(
    (await browserRequest(coordinator, "/api/bootstrap")).status,
    401,
  );
  console.log(
    "PASS live admin safeguards: occupied room and assigned member protected; single concurrent edit accepted, assignment handover, revoked access and booking privacy",
  );

  const cancelled = await browserRequest(employee, actionPath, {
    action: "cancel",
    version: approved.data.version,
  });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
  snapshot = await ensurePrivateSnapshot(admin);
  room = snapshot.rooms.find((r) => r.id === room.id);
  const archived = await adminRequest(
    admin,
    roomPayload(room, { active: false }),
  );
  assert.equal(archived.status, 200, JSON.stringify(archived));
  const retry = await browserRequest(employee, "/api/bookings", {
    ...input,
    requestId: randomUUID(),
  });
  assert.equal(retry.status, 409, JSON.stringify(retry));
  await employee.goto(origin + "/");
  await employee.locator(".slot-cell").first().waitFor();
  assert.equal(
    await employee.locator('.slot-cell[data-room="' + room.id + '"]').count(),
    0,
  );
  await employee.goto(origin + "/#mine");
  await employee.getByRole("button", { name: "全部记录", exact: true }).click();
  await employee.getByText(input.purpose, { exact: true }).waitFor();
  snapshot = await ensurePrivateSnapshot(admin);
  const savedRoom = snapshot.rooms.find((r) => r.id === room.id);
  assert.equal(savedRoom.active, false);
  assert.ok(
    snapshot.bookings.some(
      (b) => b.id === booking.id && b.status === "cancelled",
    ),
  );
  const lastAudit = snapshot.audit.find((a) => a.targetId === room.id);
  assert.equal(lastAudit.version, archived.data.version);
  assert.equal(lastAudit.actor, adminId);
  const restored = await adminRequest(
    admin,
    roomPayload(savedRoom, { active: true }),
  );
  assert.equal(restored.status, 200, JSON.stringify(restored));
  assert.ok(
    (await browserRequest(employee, "/api/bootstrap")).data.rooms.some(
      (r) => r.id === room.id && r.active === true,
    ),
  );
  // A simultaneous booking and retirement must not leave a live booking in a closed room.
  const activeRoom = (await ensurePrivateSnapshot(admin)).rooms.find(
    (r) => r.id === room.id,
  );
  const [reservation, closure] = await Promise.all([
    browserRequest(employee, "/api/bookings", {
      ...input,
      requestId: randomUUID(),
    }),
    adminRequest(secondAdmin, roomPayload(activeRoom, { active: false })),
  ]);
  assert.deepEqual([reservation.status, closure.status].sort(), [200, 409]);
  if (reservation.status === 200) {
    const undo = await browserRequest(
      employee,
      "/api/bookings/" + reservation.data.id + "/actions",
      { action: "cancel", version: reservation.data.version },
    );
    assert.equal(undo.status, 200);
  } else {
    const reopen = await adminRequest(
      admin,
      roomPayload(
        { ...activeRoom, version: closure.data.version },
        { active: true },
      ),
    );
    assert.equal(reopen.status, 200);
  }
  console.log(
    "PASS room lifecycle: archive after cancellation, server rejects new bookings, employee matrix hides archived room, history and audit remain, reactivation succeeds",
  );

  // Advance the browser across the fixture's start without changing the database clock.
  await admin.goto("about:blank");
  await admin.clock.install({ time: new Date(fixtureDay + "T10:00:00+08:00") });
  await admin.goto(origin + "/admin");
  await tab(admin, "管理总览");
  const todayCard = admin.getByRole("button", { name: /今日有效预约/ });
  const pendingCard = admin.getByRole("button", { name: /待负责人审批/ });
  const agenda = admin.locator(".adm-agenda-row").filter({ hasText: fixtureDay + " · 10:30–11:00" });
  await agenda.getByText("待审批", { exact: true }).waitFor();
  assert.equal(await todayCard.locator("strong").textContent(), "3场");
  const pendingBefore = parseInt(await pendingCard.locator("strong").textContent(), 10);
  await screenshot(admin, "desktop-overview", 1440);
  await todayCard.click();
  assert.equal(await admin.locator(".adm-table tbody tr").count(), 3);
  assert.equal(await admin.getByLabel("筛选预约状态").inputValue(), "active");
  await tab(admin, "管理总览");
  const recheck = admin.waitForResponse(
    (r) => r.url() === origin + "/api/admin" && r.request().method() === "GET",
  );
  await admin.clock.pauseAt(new Date(fixtureDay + "T10:30:00+08:00"));
  assert.equal((await recheck).status(), 200);
  await agenda.getByText("已过期", { exact: true }).waitFor();
  await admin.clock.resume();
  await admin.locator('button[aria-label="刷新管理数据"]:enabled').waitFor();
  assert.equal(await todayCard.locator("strong").textContent(), "2场");
  assert.equal(await pendingCard.locator("strong").textContent(), (pendingBefore - 1) + "条");
  await todayCard.click();
  const rows = admin.locator(".adm-table tbody tr");
  assert.equal(await rows.count(), 2);
  assert.equal(await rows.filter({ hasText: "已通过" }).count(), 2);
  await tab(admin, "管理总览");
  await pendingCard.click();
  await admin.getByLabel("筛选预约日期").fill(fixtureDay);
  const status = admin.getByLabel("筛选预约状态");
  assert.equal(await status.inputValue(), "pending");
  assert.equal(await rows.count(), 0);
  await status.selectOption("expired");
  assert.equal(await rows.count(), 1);
  await rows.filter({ hasText: "10:30–11:00" }).getByText("已过期", { exact: true }).waitFor();
  await status.selectOption("pending");
  assert.equal(await rows.count(), 0);
  console.log("PASS admin pending expiry at the start minute, overview counts and booking filters");
  await admin.getByRole("button", { name: "清空筛选", exact: true }).click();
  await screenshot(admin, "desktop-bookings", 1440);
  await admin.getByLabel("筛选办公地点").selectOption(site.id);
  await admin.getByLabel("筛选会议室").selectOption(room.id);
  await admin.getByLabel("筛选预约状态").selectOption("cancelled");
  await admin.getByLabel("筛选预约日期").fill(input.date);
  assert.ok((await admin.locator(".adm-table tbody tr").count()) >= 1);
  const visible = await admin.locator(".adm-table tbody").innerText();
  assert.ok(visible.includes(roomName) && !visible.includes("青禾厅"));

  await tab(admin, "操作记录");
  await admin.getByRole("searchbox", { name: "搜索操作人、动作或对象" }).fill(roomName);
  assert.ok((await admin.locator("body").innerText()).includes(roomName));
  const handoverRow = admin
    .getByRole("row")
    .filter({ hasText: roomName })
    .filter({
      has: admin.getByRole("cell", {
        name: "v" + moved.data.version,
        exact: true,
      }),
    });
  await handoverRow
    .getByLabel("查看" + roomName + "的变更内容", { exact: true })
    .click();
  const changeText = await handoverRow.innerText();
  assert.ok(
    changeText.includes("变更前 · ") &&
      changeText.includes("变更后 · 陈静（" + firstManager + "）"),
  );
  assert.ok(
    changeText.includes(revisedName + "（" + newMember + "）") &&
      changeText.includes("孙宁（" + secondManager + "）"),
  );
  await screenshot(admin, "desktop-audit", 1440);
  await admin
    .getByRole("searchbox", { name: "搜索操作人、动作或对象" })
    .fill(roomName);
  assert.ok((await admin.locator(".adm-table tbody tr").count()) >= 4);
  assert.ok(
    !(await admin.locator(".adm-table tbody").innerText()).includes("新增地点"),
  );
  await tab(admin, "企业成员");
  await screenshot(admin, "desktop-members", 1440);
  const mobile = await session(adminId, "/admin", true);
  await tabs(mobile).waitFor();
  await screenshot(mobile, "mobile-overview", 390);
  await tab(mobile, "会议室");
  await screenshot(mobile, "mobile-rooms", 390);
  const mobileEditor = await dialogFor(mobile, "编辑" + roomName);
  await screenshot(mobile, "mobile-room-editor", 390);
  await mobileEditor.getByRole("button", { name: "取消", exact: true }).click();
  await tab(mobile, "企业成员");
  await screenshot(mobile, "mobile-members", 390);
  await tab(mobile, "办公地点");
  await screenshot(mobile, "mobile-sites", 390);
  if (process.env.ADMIN_QA_DIR) {
    const data = await ensurePrivateSnapshot(admin);
    await writeFile(
      resolve(process.env.ADMIN_QA_DIR, "demo-snapshot.json"),
      JSON.stringify(data, null, 2) + "\n",
    );
  }
  await query("delete from mr_private.admins where userid='test_admin'");
  await mobile
    .getByRole("button", { name: "刷新管理数据", exact: true })
    .click();
  await mobile.getByRole("heading", { name: "管理员身份已失效" }).waitFor();
  assert.equal(await tabs(mobile).count(), 0);
  assert.equal((await adminRequest(admin)).status, 403);
  console.log(
    "PASS administrative operational booking and audit views, 1440px desktop and 390px touch layouts without page overflow; revoked administrator loses access",
  );
  await Promise.all(
    [admin, secondAdmin, employee, reviewer, coordinator, mobile].map((page) =>
      page.context().close(),
    ),
  );
}
