import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { query } from "./gateway.mjs";
import { browserRequest, chooseOption } from "./scenarios.mjs";
import { runCalendarScenarios } from "./calendar-scenarios.mjs";

const shanghaiDate = (offset) =>
  new Date(Date.now() + (offset * 24 + 8) * 3600000).toISOString().slice(0, 10);
const stamp = (date, days) =>
  new Date(Date.parse(date + "T12:00:00Z") + days * 86400000)
    .toISOString()
    .slice(0, 10);
const pick = (page, room, date, start) =>
  page.locator(
    `.slot-cell[data-room="${room}"][data-date="${date}"][data-start="${start}"]`,
  );
const selected = (page) => page.locator('.slot-cell[aria-pressed="true"]');
const cta = (page) =>
  page.getByRole("button", { name: "填写预约", exact: true });
const rail = (page, date) => page.locator(`.date-chip[data-date="${date}"]`);
const geometry = {};
async function screenshot(page, name, options = {}) {
  if (!process.env.DESIGN_QA_DIR) return;
  await mkdir(process.env.DESIGN_QA_DIR, { recursive: true });
  await page.screenshot({
    path: resolve(process.env.DESIGN_QA_DIR, name + ".png"),
    animations: "disabled",
    ...options,
  });
  if (/^(mobile|desktop)-(booking|room)$/.test(name)) {
    geometry[name] = await page.evaluate(() => {
      const bounds = (selector) => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return Object.fromEntries(["x", "y", "width", "height"].map(k => [k, Math.round(rect[k])]));
      };
      return {
        viewport: [innerWidth, innerHeight],
        date: bounds(".day-strip, .week-switch"),
        matrix: bounds(".matrix-scroll"),
        firstTime: bounds(".slot-matrix tbody th"),
        summary: bounds(".slot-summary"),
        submit: bounds(".summary-actions .primary"),
      };
    });
    const { viewport, date, matrix, summary, submit } = geometry[name];
    assert.ok(date.y + date.height <= matrix.y + 1);
    assert.ok(matrix.y < summary.y && summary.y + summary.height === viewport[1]);
    assert.ok(submit.y >= summary.y && submit.y + submit.height <= viewport[1]);
  }
}
async function assertNoPageOverflow(page, width) {
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    width,
  );
}
async function checkStickyTimeColumn(page) {
  const scroller = page.locator(".matrix-scroll");
  const result = await scroller.evaluate((el) => {
    const col = el.querySelector("tbody th");
    const before = col.getBoundingClientRect().left,
      original = el.scrollLeft;
    el.scrollLeft = Math.min(160, el.scrollWidth - el.clientWidth);
    const after = col.getBoundingClientRect().left,
      distance = el.scrollLeft;
    el.scrollLeft = original;
    return { distance, delta: Math.abs(after - before) };
  });
  assert.ok(result.distance > 50 && result.delta <= 2, JSON.stringify(result));
}
async function assertCount(page, count) {
  assert.equal(await selected(page).count(), count, "selected half-hour count");
}
async function seedSchedule(session, date) {
  await query(`
    update mr_private.members set display_name=case userid
      when 'replace_employee_a' then '林晓' when 'replace_manager_a' then '陈静'
      when 'replace_manager_b' then '孙宁' end where userid in ('replace_employee_a','replace_manager_a','replace_manager_b');
    update mr_private.sites set name='朝阳办公区' where name='A 区';
    update mr_private.sites set name='海淀办公区' where name='B 区';
    update mr_private.rooms set name='青禾厅',site='朝阳办公区',location='A 座 · 3 层',capacity=12,
      equipment=array['投屏','视频会议','白板'] where id='a-201';
    update mr_private.rooms set name='梧桐间',site='朝阳办公区',location='A 座 · 4 层',capacity=6
      where id='b-301';
    insert into mr_private.rooms(id,name,site,location,capacity,equipment) values
      ('c-401','远山厅','海淀办公区','B 座 · 3 层',20,array['投屏','视频会议']),
      ('d-501','晴川间','海淀办公区','B 座 · 4 层',8,array['白板']);
    insert into mr_private.room_managers values ('c-401','replace_manager_b'),('d-501','replace_manager_a');
  `);
  const owner = await session("replace_employee_a"),
    manager = await session("replace_manager_a"),
    other = await session("replace_manager_b");
  const secretPurpose = "未公开的合同复核事项",
    secretContact = "内部联络分机·6519";
  async function create(page, roomId, start, end, purpose) {
    const result = await browserRequest(page, "/api/bookings", {
      roomId,
      date,
      start,
      end,
      purpose,
      needs: "投屏",
      people: 3,
      contactName: "示例联络人",
      contactInfo: secretContact,
      requestId: randomUUID(),
    });
    assert.equal(result.status, 200, JSON.stringify(result));
    return result.data;
  }
  async function approve(page, record) {
    const r = await browserRequest(
      page,
      "/api/bookings/" + record.id + "/actions",
      { action: "approve", version: record.version },
    );
    assert.equal(r.status, 200, JSON.stringify(r));
  }
  const a = await create(other, "a-201", "10:00", "11:00", secretPurpose);
  await approve(manager, a);
  const b = await create(owner, "b-301", "09:30", "10:00", "线上客户沟通");
  const applicant = await openBeforeStart(owner, date, "b-301", "09:30");
  await applicant.dialog.getByText("待审批", { exact: true }).waitFor();
  await approve(other, b);
  await owner.clock.pauseAt(applicant.startAt);
  await applicant.dialog.getByText("已通过", { exact: true }).waitFor();
  assert.equal(await applicant.cell.getAttribute("data-state"), "approved");
  console.log("PASS open applicant detail picks up another session's approval at the start time");
  const pending = await create(
    owner,
    "c-401",
    "12:00",
    "13:30",
    "讨论会物料确认",
  );
  // 直接写入一条营业时间之外的旧预约，绕过服务端时段校验。
  // 与营业时间重叠的格子必须仍显示占用，否则用户会选到服务端必然拒绝的时段。
  await query(`
    insert into mr_private.bookings(room_id,owner_id,request_id,original_payload,start_at,end_at,
      purpose,people,needs,contact_name,contact_info,status)
    values ('d-501','replace_employee_a',gen_random_uuid()::text,'{}',
      timezone('Asia/Shanghai',now())::date + 1 + time '08:00',
      timezone('Asia/Shanghai',now())::date + 1 + time '10:00',
      '营业时间之外的旧预约',2,'无','演示联系人','分机 6100','approved');
  `);
  await checkReviewExpiry(other, date, pending.id);
  await Promise.all([owner, manager, other].map((p) => p.context().close()));
  return { secretContact, secretPurpose, pendingId: pending.id };
}
async function openBeforeStart(page, date, room, start) {
  // 各会话使用独立时钟，服务器和其他页面的时间不变。
  const startAt = Date.parse(date + "T" + start + ":00+08:00");
  const home = page.url();
  await page.goto("about:blank");
  await page.clock.install({ time: startAt - 120000 });
  await page.goto(home);
  const cell = pick(page, room, date, start);
  assert.equal(await cell.innerText(), "待审核");
  await cell.click();
  return { cell, dialog: page.getByRole("dialog"), startAt };
}
async function checkReviewExpiry(page, date, id) {
  const { cell, dialog, startAt } = await openBeforeStart(page, date, "c-401", "12:00");
  await dialog.getByRole("button", { name: "通过预约" }).click();
  await dialog.getByRole("button", { name: "确认通过" }).waitFor();
  await page.clock.pauseAt(startAt);
  await dialog.getByText("已过期", { exact: true }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: /确认通过|通过预约|建议新时段|驳回预约/ }).count(), 0);
  assert.equal(await cell.innerText(), "已过期");
  assert.equal(await pick(page, "c-401", date, "13:00").innerText(), "已过期");
  await page.clock.resume();
  await page.goto(new URL("/calendar", page.url()).href);
  await page.getByRole("button", { name: "日", exact: true }).click();
  const event = page.locator(`.fc-timegrid-event.cal-expired[href="/?booking=${id}"]`);
  assert.equal(await event.locator(".cal-status").textContent(), "已过期");
  console.log("PASS pending booking expires in the approval dialog, all its time slots and the calendar");
}
async function selectDay(page, date) {
  const chip = rail(page, date);
  if (await chip.count()) {
    await chip.click();
    return;
  }
  await page.getByLabel("查看日期", { exact: true }).fill(date);
}
async function roomWeek(page, date) {
  const target = page.locator(`.slot-cell[data-date="${date}"]`).first();
  for (let i = 0; i < 3; i++) {
    if (await target.count()) return;
    const dates = await page.locator(".slot-cell").evaluateAll((nodes) =>
      nodes
        .map((x) => x.dataset.date)
        .filter(Boolean)
        .sort(),
    );
    assert.ok(dates.length, "room week grid ready before navigation");
    const rx = dates[0] > date ? /上(?:一)?周/ : /下(?:一)?周/;
    await page.getByRole("button", { name: rx }).first().click();
  }
  await target.waitFor();
}
async function ensureChrome(page) {
  await page.locator(".slot-cell").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
}
async function formMatches(page, room, date, start, end) {
  await cta(page).click();
  const dialog = page.getByRole("dialog");
  for (const [name, value] of Object.entries({
    roomId: room,
    date,
    start,
    end,
  })) {
    assert.equal(
      await dialog.locator("[name=" + name + "]").inputValue(),
      value,
      name,
    );
  }
  return dialog;
}

export async function runScheduleScenarios({ session, origin }) {
  const date = shanghaiDate(1),
    nextDate = stamp(date, 1),
    secret = await seedSchedule(session, date);
  const mobile = await session("replace_employee_a", "/", true);
  await ensureChrome(mobile);
  await selectDay(mobile, date);
  assert.equal(
    await mobile
      .locator(`.slot-cell[data-room="a-201"][data-date="${date}"]`)
      .count(),
    17,
  );
  assert.equal(await pick(mobile, "a-201", date, "18:00").count(), 0);
  assert.equal(await pick(mobile, "a-201", date, "09:30").count(), 1);
  assert.equal(
    await pick(mobile, "a-201", date, "10:00").getAttribute("data-state"),
    "approved",
  );
  assert.equal(
    await pick(mobile, "c-401", date, "12:00").getAttribute("data-state"),
    "pending",
  );
  // 旧预约落在 08:00–10:00，其 09:30 一格仍须显示占用。
  assert.equal(
    await pick(mobile, "d-501", date, "09:30").getAttribute("data-state"),
    "approved",
  );
  assert.ok(await cta(mobile).isDisabled());
  await checkStickyTimeColumn(mobile);
  const yesterday = shanghaiDate(-1);
  await selectDay(mobile, yesterday);
  assert.ok(await pick(mobile, "a-201", yesterday, "09:30").isDisabled());
  assert.ok(await cta(mobile).isDisabled());
  await mobile.reload();
  await ensureChrome(mobile);
  await selectDay(mobile, date);
  await pick(mobile, "a-201", date, "09:30").click();
  await pick(mobile, "a-201", date, "12:00").click();
  await assertCount(mobile, 1);
  assert.equal(
    await pick(mobile, "a-201", date, "09:30").getAttribute("aria-pressed"),
    "true",
  );
  const conflictAlert = mobile.getByRole("alert").filter({ hasText: /不可用|冲突/ });
  assert.ok(await conflictAlert.isVisible());
  await mobile.getByRole("button", { name: "清空", exact: true }).click();
  await pick(mobile, "a-201", date, "13:00").focus();
  await mobile.keyboard.press("Space");
  await pick(mobile, "a-201", date, "13:30").click();
  await assertCount(mobile, 2);
  await assertNoPageOverflow(mobile, 390);
  await mobile.evaluate(() => scrollTo(0, 0));
  await screenshot(mobile, "mobile-booking");
  const draft = await formMatches(mobile, "a-201", date, "13:00", "14:00");
  if (process.env.DESIGN_QA_DIR) {
    for (const [field, value] of Object.entries({
      purpose: "产品体验评审",
      people: "8",
      contactInfo: "企业微信 · 林晓",
      needs: "投屏、白板，预留线上参会通道。",
    })) await draft.locator("[name=" + field + "]").fill(value);
    await draft.locator("[name=purpose]").evaluate((el) => {
      document.activeElement?.blur();
      el.closest("dialog").scrollTop = 0;
    });
    await screenshot(mobile, "mobile-form");
  }
  await mobile
    .getByRole("dialog")
    .getByRole("button", { name: "返回", exact: true })
    .click();
  await pick(mobile, "b-301", date, "11:00").click();
  await assertCount(mobile, 1);
  assert.equal(
    await pick(mobile, "b-301", date, "11:00").getAttribute("aria-pressed"),
    "true",
  );
  await chooseOption(mobile, "地点", "海淀办公区");
  await assertCount(mobile, 0);
  assert.equal(await pick(mobile, "a-201", date, "11:00").count(), 0);
  await chooseOption(mobile, "地点", "全部地点");
  await pick(mobile, "a-201", date, "11:30").click();
  await selectDay(mobile, nextDate);
  await assertCount(mobile, 0);
  assert.ok(await cta(mobile).isDisabled());
  await pick(mobile, "a-201", nextDate, "17:30").click();
  await formMatches(mobile, "a-201", nextDate, "17:30", "18:00");
  await mobile
    .getByRole("dialog")
    .getByRole("button", { name: "返回", exact: true })
    .click();
  console.log(
    "PASS mobile multi-room matrix: 17 half-hours, keyboard selection, overlap guard, room/date reset, closing boundary, exact form prefill and no page overflow",
  );

  const originalRoomLink = mobile.locator('a[href^="/rooms/a-201"]').first();
  await originalRoomLink.click();
  await ensureChrome(mobile);
  assert.equal(new URL(mobile.url()).pathname, "/rooms/a-201");
  assert.equal(new URL(mobile.url()).searchParams.get("date"), nextDate);
  assert.equal(await pick(mobile, "a-201", nextDate, "09:30").count(), 1);
  const deepLink = "/rooms/a-201?date=" + date;
  const room = await session("replace_employee_a", deepLink, true);
  await ensureChrome(room);
  assert.equal(
    new URL(room.url()).pathname,
    "/rooms/a-201",
    "OAuth deep link must return to same room",
  );
  assert.equal(new URL(room.url()).searchParams.get("date"), date);
  assert.equal(await pick(room, "a-201", date, "09:30").count(), 1);
  await roomWeek(room, date);
  const roomDates = await room
    .locator(".slot-cell")
    .evaluateAll((nodes) => [...new Set(nodes.map((n) => n.dataset.date))]);
  assert.equal(roomDates.length, 7);
  assert.equal(await room.locator(".slot-cell").count(), 7 * 17);
  assert.equal(
    await room.locator('.slot-cell:not([data-room="a-201"])').count(),
    0,
  );
  const view = await room.locator("body").innerText();
  for (const text of ["青禾厅", "朝阳办公区", "陈静", "白板", "12"])
    assert.ok(view.includes(text), text);
  await pick(room, "a-201", date, "13:00").click();
  await pick(room, "a-201", date, "13:30").click();
  await room.evaluate(() => scrollTo(0, 0));
  await assertNoPageOverflow(room, 390);
  await screenshot(room, "mobile-room");
  await formMatches(room, "a-201", date, "13:00", "14:00");
  await room
    .getByRole("dialog")
    .getByRole("button", { name: "返回", exact: true })
    .click();
  const nextDay = roomDates.find((d) => d > date);
  if (nextDay) {
    await pick(room, "a-201", nextDay, "14:00").click();
    await assertCount(room, 1);
    await pick(room, "a-201", nextDay, "14:00").click();
    await assertCount(room, 0);
  }
  await room.getByRole("button", { name: "下一周", exact: true }).click();
  await assertCount(room, 0);
  await roomWeek(room, date);
  await pick(room, "a-201", date, "10:00").click();
  const details = await room.getByRole("dialog").innerText();
  assert.ok(
    !details.includes(secret.secretContact) &&
      !details.includes(secret.secretPurpose),
  );
  assert.ok(
    !(await room.locator("body").innerText()).includes(secret.secretContact),
  );
  console.log(
    "PASS single-room OAuth deep link and weekly matrix: 7 days x 17 half-hours, correct metadata and prefill, unrelated meeting stays private",
  );

  const desktop = await session("replace_employee_a");
  await ensureChrome(desktop);
  await selectDay(desktop, date);
  await pick(desktop, "a-201", date, "13:00").click();
  await pick(desktop, "a-201", date, "13:30").click();
  await desktop.evaluate(() => scrollTo(0, 0));
  await assertNoPageOverflow(desktop, 1440);
  await screenshot(desktop, "desktop-booking");
  await desktop.locator('a[href^="/rooms/a-201"]').first().click();
  await ensureChrome(desktop);
  await roomWeek(desktop, date);
  await pick(desktop, "a-201", date, "13:00").click();
  await pick(desktop, "a-201", date, "13:30").click();
  await desktop.evaluate(() => scrollTo(0, 0));
  await assertNoPageOverflow(desktop, 1440);
  await screenshot(desktop, "desktop-room");
  console.log(
    "PASS desktop cross-room and weekly room matrices at 1440px, no document overflow",
  );
  // Assertions always run; DESIGN_QA_DIR controls evidence output only.
  await runCalendarScenarios({ session, date: stamp(date, 4), screenshot });
  // Capture secondary pages with synthetic business records. These use normal UI routes.
  if (process.env.DESIGN_QA_DIR) {
    await mobile.goto(origin + "/#mine");
    await mobile.getByText("讨论会物料确认", { exact: false }).first().waitFor();
    await screenshot(mobile, "mobile-mine");
    await desktop.goto(origin + "/calendar");
    await desktop.locator(".fc-dayGridMonth-view").waitFor();
    // 排期是异步载入的，等事件真正渲染再截图，避免停在「正在读取排期…」。
    await desktop.locator(".fc-event").first().waitFor();
    await screenshot(desktop, "desktop-calendar");
    await desktop.getByRole("button", { name: "周", exact: true }).click();
    await desktop.locator(".fc-timeGridWeek-view").waitFor();
    await screenshot(desktop, "desktop-calendar-week");
    await desktop.getByRole("button", { name: "日", exact: true }).click();
    await desktop.locator(".fc-timeGridDay-view").waitFor();
    await screenshot(desktop, "desktop-calendar-day");
    const reviewer = await session("replace_manager_b", "/", true);
    await reviewer
      .getByRole("link", { name: "负责人审批", exact: true })
      .click();
    await reviewer
      .getByText("讨论会物料确认", { exact: false })
      .first()
      .waitFor();
    await screenshot(reviewer, "mobile-review");
    await reviewer.goto(origin + "/?booking=" + secret.pendingId);
    await reviewer
      .getByRole("button", { name: "建议新时段", exact: true })
      .waitFor();
    await screenshot(reviewer, "mobile-detail");
    await reviewer
      .getByRole("button", { name: "建议新时段", exact: true })
      .click();
    await reviewer
      .getByRole("button", { name: "提交新时段", exact: true })
      .waitFor();
    await screenshot(reviewer, "mobile-proposal");
    await reviewer.context().close();
    await writeFile(resolve(process.env.DESIGN_QA_DIR, "layout.json"), JSON.stringify(geometry, null, 2) + "\n");
  }
  await Promise.all([mobile, room, desktop].map((p) => p.context().close()));
}
