import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { query } from "./gateway.mjs";

const cell = (room, date, start) =>
  `.slot-cell[data-room="${room}"][data-date="${date}"][data-start="${start}"]`;
const chosen = '.slot-cell[aria-pressed="true"]';
const futureDate = () =>
  new Date(Date.now() + (10 * 24 + 8) * 3600000).toISOString().slice(0, 10);

async function chooseDate(page, date) {
  await page.getByLabel("查看日期", { exact: true }).fill(date);
  await page.locator(cell("a-201", date, "09:30")).waitFor();
}

async function expectSelection(page, room, date, starts) {
  const expected = starts.map((start) => `${room}/${date}/${start}`).sort();
  await page.waitForFunction(({ selector, expected }) => {
    const actual = [...document.querySelectorAll(selector)]
      .map((node) => `${node.dataset.room}/${node.dataset.date}/${node.dataset.start}`)
      .sort();
    return JSON.stringify(actual) === JSON.stringify(expected);
  }, { selector: chosen, expected });
  assert.deepEqual(await page.locator(chosen).evaluateAll((nodes) => nodes.map((node) =>
    `${node.dataset.room}/${node.dataset.date}/${node.dataset.start}`).sort()), expected);
}

async function clear(page) {
  const button = page.getByRole("button", { name: "清空", exact: true });
  if (await button.count()) await button.click();
  await expectSelection(page, "", "", []);
}

// Placement only: expected selected slots are explicit in each scenario below.
async function points(page, from, to) {
  await page.locator(".matrix-scroll").scrollIntoViewIfNeeded();
  await page.evaluate(({ from, to }) => {
    const first = document.querySelector(from), last = document.querySelector(to);
    const scroller = first.closest(".matrix-scroll"), box = scroller.getBoundingClientRect();
    const top = Math.min(first.getBoundingClientRect().top, last.getBoundingClientRect().top);
    const head = scroller.querySelector("thead").getBoundingClientRect().height;
    scroller.scrollTop = Math.max(0, scroller.scrollTop + top - box.top - head - 18);
  }, { from, to });
  const [a, b] = await Promise.all([
    page.locator(from).boundingBox(), page.locator(to).boundingBox(),
  ]);
  assert.ok(a && b, "both gesture endpoints exist");
  return [a, b].map(({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 }));
}

async function mouseDrag(page, from, to, cancel = false) {
  const [start, end] = await points(page, from, to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  if (cancel) await page.keyboard.press("Escape");
  await page.mouse.up();
}

async function holdAtBottom(page, from) {
  const root = page.locator(".matrix-scroll");
  await root.evaluate((node) => {
    node.scrollTop = 0;
    node.scrollIntoView({ block: "center" });
  });
  const start = await page.locator(from).boundingBox();
  assert.ok(start);
  const edge = await root.evaluate((node) => {
    const box = node.getBoundingClientRect(), footer = document.querySelector(".slot-summary").getBoundingClientRect();
    return { y: Math.min(box.bottom, footer.top, innerHeight) - 12, remaining: node.scrollHeight - node.clientHeight };
  });
  assert.ok(edge.remaining > 150, "edge-scroll scenario has several off-screen rows");
  const x = start.x + start.width / 2;
  await page.mouse.move(x, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, edge.y, { steps: 12 });
  // No more pointer moves: a stationary edge hold must pass row padding and keep
  // scrolling until the 18:00 closing edge, without selecting a nonexistent slot.
  await page.waitForFunction(() => {
    const node = document.querySelector(".matrix-scroll");
    return node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
  }, null, { timeout: 5000 });
  await page.mouse.up();
}

async function touch(client, type, point) {
  await client.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: point ? [{ ...point, id: 0, radiusX: 3, radiusY: 3, force: 1 }] : [],
  });
}

async function touchDrag(page, client, from, to, cancel = false) {
  const [start, end] = await points(page, from, to);
  await touch(client, "touchStart", start);
  await page.locator('.matrix-scroll[data-selecting="true"]').waitFor({ timeout: 2000 });
  for (let step = 1; step <= 8; step++) {
    await touch(client, "touchMove", {
      x: start.x + (end.x - start.x) * step / 8,
      y: start.y + (end.y - start.y) * step / 8,
    });
    await page.waitForTimeout(20);
  }
  await touch(client, cancel ? "touchCancel" : "touchEnd");
}

export async function runSelectionScenarios({ session, origin }) {
  const date = futureDate(), bookingId = randomUUID(), pages = [];
  const checks = [];
  let desktop, mobile;
  try {
    // Independent future fixture, removed before the administrative scenarios run.
    await query(`insert into mr_private.bookings
      (id,room_id,owner_id,request_id,original_payload,start_at,end_at,
       purpose,people,needs,contact_name,contact_info,status)
      values ('${bookingId}','a-201','replace_employee_a','${bookingId}','{}',
        '${date} 12:00','${date} 13:00','滑动选时回归',2,'无','合成人员','合成联系方式','approved')`);

    desktop = await session("replace_employee_a");
    pages.push(desktop);
    await chooseDate(desktop, date);
    await mouseDrag(desktop, cell("a-201", date, "09:30"), cell("a-201", date, "11:00"));
    await expectSelection(desktop, "a-201", date, ["09:30", "10:00", "10:30", "11:00"]);
    assert.match(await desktop.locator(".slot-summary").innerText(), /09:30–11:30/);
    await desktop.getByRole("button", { name: "填写预约", exact: true }).click();
    const form = desktop.getByRole("dialog");
    for (const [name, value] of Object.entries({ roomId: "a-201", date, start: "09:30", end: "11:30" }))
      assert.equal(await form.locator(`[name="${name}"]`).inputValue(), value);
    await form.getByRole("button", { name: "返回", exact: true }).click();
    checks.push("mouse forward drag and exact form prefill");

    await clear(desktop);
    await mouseDrag(desktop, cell("a-201", date, "11:00"), cell("a-201", date, "09:30"));
    await expectSelection(desktop, "a-201", date, ["09:30", "10:00", "10:30", "11:00"]);
    checks.push("mouse reverse drag and no trailing click reset");

    await clear(desktop);
    await holdAtBottom(desktop, cell("b-301", date, "09:30"));
    await expectSelection(desktop, "b-301", date, [
      "09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30",
      "14:00", "14:30", "15:00", "15:30", "16:00", "16:30", "17:00", "17:30",
    ]);
    checks.push("stationary edge hold continuously scrolls across cell padding to the 18:00 boundary");

    await clear(desktop);
    await desktop.locator(cell("a-201", date, "09:30")).click();
    await desktop.locator(cell("a-201", date, "10:00")).click();
    await desktop.locator(cell("a-201", date, "10:30")).focus();
    await desktop.keyboard.press("Space");
    await expectSelection(desktop, "a-201", date, ["09:30", "10:00", "10:30"]);
    checks.push("original endpoint clicks and keyboard selection remain usable");

    await clear(desktop);
    await desktop.locator(cell("b-301", date, "09:30")).click();
    await mouseDrag(desktop, cell("a-201", date, "11:30"), cell("a-201", date, "13:00"));
    await expectSelection(desktop, "b-301", date, ["09:30"]);
    assert.match(await desktop.locator('.matrix-issue[role="alert"]').innerText(), /不可用|占用/);
    assert.equal(await desktop.getByRole("dialog").count(), 0, "drag over booking does not open it");
    checks.push("occupied interval rejects the gesture and preserves prior selection");

    await mouseDrag(desktop, cell("a-201", date, "09:30"), cell("b-301", date, "10:30"));
    await expectSelection(desktop, "b-301", date, ["09:30"]);
    await mouseDrag(desktop, cell("a-201", date, "09:30"), cell("a-201", date, "11:00"), true);
    await expectSelection(desktop, "b-301", date, ["09:30"]);
    checks.push("cross-room rejection and Escape restore the previous selection");

    const weekly = await session("replace_employee_a", "/rooms/a-201?date=" + date);
    pages.push(weekly);
    await weekly.locator(cell("a-201", date, "09:30")).waitFor();
    const otherDate = await weekly.locator(".slot-cell").evaluateAll((nodes, date) =>
      nodes.find((node) => node.dataset.date !== date)?.dataset.date, date);
    assert.ok(otherDate);
    await mouseDrag(weekly, cell("a-201", date, "09:30"), cell("a-201", otherDate, "10:30"));
    await expectSelection(weekly, "", "", []);
    checks.push("single-room weekly drag never crosses a date column");

    mobile = await session("replace_employee_a", "/", true);
    pages.push(mobile);
    await chooseDate(mobile, date);
    const client = await mobile.context().newCDPSession(mobile);
    await touchDrag(mobile, client, cell("a-201", date, "09:30"), cell("a-201", date, "11:00"));
    await expectSelection(mobile, "a-201", date, ["09:30", "10:00", "10:30", "11:00"]);
    await clear(mobile);
    await touchDrag(mobile, client, cell("a-201", date, "11:00"), cell("a-201", date, "09:30"));
    await expectSelection(mobile, "a-201", date, ["09:30", "10:00", "10:30", "11:00"]);
    checks.push("real CDP touch long-press forward and reverse selection");

    await touchDrag(mobile, client, cell("b-301", date, "10:00"), cell("b-301", date, "11:00"), true);
    await expectSelection(mobile, "a-201", date, ["09:30", "10:00", "10:30", "11:00"]);
    checks.push("native touchCancel restores the pre-gesture selection");

    await mobile.locator(".matrix-scroll").evaluate((node) => { node.scrollTop = 0; });
    const [swipe] = await points(mobile, cell("a-201", date, "11:30"), cell("a-201", date, "11:30"));
    const before = await mobile.locator(".matrix-scroll").evaluate((node) => node.scrollTop);
    await touch(client, "touchStart", swipe);
    for (let step = 1; step <= 6; step++) {
      await touch(client, "touchMove", { x: swipe.x, y: swipe.y - step * 22 });
      await mobile.waitForTimeout(20);
    }
    await touch(client, "touchEnd");
    await mobile.waitForFunction((before) => document.querySelector(".matrix-scroll").scrollTop > before + 20, before);
    await expectSelection(mobile, "a-201", date, ["09:30", "10:00", "10:30", "11:00"]);
    assert.equal(await mobile.getByRole("dialog").count(), 0);
    checks.push("ordinary touch scrolling moves the matrix without changing selection or opening details");

    await clear(mobile);
    const nextDate = new Date(Date.parse(date + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);
    const [pendingStart] = await points(mobile, cell("a-201", date, "09:30"), cell("a-201", date, "09:30"));
    await touch(client, "touchStart", pendingStart);
    await chooseDate(mobile, nextDate);
    await mobile.waitForTimeout(500);
    await touch(client, "touchEnd");
    await expectSelection(mobile, "", "", []);
    assert.equal(await mobile.locator('.matrix-scroll[data-selecting="true"]').count(), 0);
    checks.push("changing date during a pending long press cannot restore an old-date selection");

    // Chromium can retarget a released touch's compatibility click to a new
    // date's cell. Replay that old pointer sequence deterministically as DOM
    // events as well as the real CDP touch above. Workspace changes SlotMatrix's
    // key on this date change, so the guard must survive a complete remount.
    // No production hook or internal state is exposed to this test.
    await mobile.locator(cell("a-201", nextDate, "09:30")).evaluate((node) => {
      const box = node.getBoundingClientRect();
      node.dispatchEvent(new PointerEvent("pointerdown", {
        bubbles: true, cancelable: true, isPrimary: true, button: 0,
        pointerId: 7301, pointerType: "touch", clientX: box.x + box.width / 2, clientY: box.y + box.height / 2,
      }));
    });
    await chooseDate(mobile, date);
    await expectSelection(mobile, "", "", []);
    // Keyboard activation stays usable while an old compatibility click is
    // pending, and must not consume the guard for that old pointer sequence.
    await mobile.locator(cell("a-201", date, "10:00")).focus();
    await mobile.keyboard.press("Space");
    await expectSelection(mobile, "a-201", date, ["10:00"]);
    await mobile.locator(cell("a-201", date, "09:30")).evaluate((node) => {
      const box = node.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, isPrimary: true, button: 0,
        pointerId: 7301, pointerType: "touch", clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
      node.dispatchEvent(new PointerEvent("pointerup", init));
      node.dispatchEvent(new PointerEvent("click", { ...init, detail: 1 }));
    });
    await expectSelection(mobile, "a-201", date, ["10:00"]);
    await mobile.locator(cell("a-201", date, "09:30")).tap();
    await expectSelection(mobile, "a-201", date, ["09:30", "10:00"]);
    await clear(mobile);
    checks.push("discarded context consumes one retargeted compatibility click while keyboard and a fresh real tap remain usable");

    await chooseDate(mobile, date);
    const bootstrap = await mobile.evaluate(async () => (await fetch("/api/bootstrap")).json());
    const selectedDate = mobile.getByLabel("查看日期", { exact: true });
    for (const alreadyActive of [false, true]) {
      const hideRooms = (route) => route.fulfill({ json: { ...bootstrap, rooms: [], bookings: [] } });
      await mobile.route("**/api/bootstrap", hideRooms);
      try {
        // Keep the document anchored when the grid disappears. Otherwise the
        // shortened page can put a different date button under the finger.
        const start = await mobile.locator(cell("a-201", date, "09:30")).evaluate((slot) => {
          window.scrollTo({ top: 0, behavior: "instant" });
          slot.closest(".matrix-scroll").scrollTop = 0;
          const { left, top, width, height } = slot.getBoundingClientRect();
          const x = left + width / 2, y = top + height / 2;
          if (!slot.contains(document.elementFromPoint(x, y)))
            throw new Error("Expected the touch to hit the 09:30 cell");
          return { x, y };
        });
        await touch(client, "touchStart", start);
        if (alreadyActive)
          await mobile.locator('.matrix-scroll[data-selecting="true"]').waitFor({ timeout: 2000 });
        // Exercise a real reload response whose room list changed while a touch
        // is pending/active. Only this browser's response is replaced; no shared
        // fixture room or account is removed from the disposable database.
        await mobile.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await mobile.getByText("当前筛选下没有会议室。", { exact: true }).waitFor();
        await mobile.waitForTimeout(500);
        assert.equal(await selectedDate.inputValue(), date, "removing rooms preserves the date");
        await touch(client, "touchEnd");
        assert.equal(await selectedDate.inputValue(), date, "releasing the discarded gesture preserves the date");
      } finally {
        await mobile.unroute("**/api/bootstrap", hideRooms);
      }
      await mobile.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await mobile.locator(cell("a-201", date, "09:30")).waitFor();
      await expectSelection(mobile, "", "", []);
      assert.equal(await mobile.locator('.matrix-scroll[data-selecting="true"]').count(), 0);
    }
    checks.push("removing and restoring columns cancels pending/active gestures and clears stale highlights");

    await client.detach();
    if (process.env.DESIGN_QA_DIR) {
      await mkdir(process.env.DESIGN_QA_DIR, { recursive: true });
      await writeFile(resolve(process.env.DESIGN_QA_DIR, "selection-gestures.json"),
        JSON.stringify({ date, passed: true, checks, touchViewport: [390, 844], desktopViewport: [1440, 900] }, null, 2) + "\n");
    }
    console.log("PASS selection gestures: mouse/touch forward and reverse, click/keyboard, form prefill, occupied/cross-column rejection, cancellation, edge scrolling and context resets");
  } catch (error) {
    if (process.env.DESIGN_QA_DIR) {
      await mkdir(process.env.DESIGN_QA_DIR, { recursive: true });
      const page = mobile || desktop;
      await page?.screenshot({ path: resolve(process.env.DESIGN_QA_DIR, "selection-failure.png"), fullPage: true }).catch(() => {});
    }
    throw error;
  } finally {
    await Promise.allSettled(pages.map((page) => page.context().close()));
    await query(`delete from mr_private.bookings where id='${bookingId}'`);
  }
}
