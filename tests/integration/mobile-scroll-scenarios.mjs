import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chooseOption } from "./scenarios.mjs";

const futureDate = () =>
  new Date(Date.now() + (23 * 24 + 8) * 3600000).toISOString().slice(0, 10);

async function swipe(page, client, start, end) {
  const send = (type, point) => client.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: point ? [{ ...point, id: 0, radiusX: 3, radiusY: 3, force: 1 }] : [],
  });
  await send("touchStart", start);
  // Move immediately: this is a native scroll, not the 400 ms selection hold.
  for (let step = 1; step <= 8; step++) {
    await send("touchMove", {
      x: start.x + (end.x - start.x) * step / 8,
      y: start.y + (end.y - start.y) * step / 8,
    });
    await page.waitForTimeout(16);
  }
  // Finish with a stationary finger so a previous inertial fling cannot race
  // the next scenario's programmatic starting position on the compositor.
  await page.waitForTimeout(150);
  await send("touchEnd");
  await page.waitForTimeout(250);
}

async function noAccidentalSelection(page, name) {
  assert.equal(await page.locator('.slot-cell[aria-pressed="true"]').count(), 0, name + ": no selected time");
  assert.equal(await page.getByRole("dialog").count(), 0, name + ": no unexpected detail/form");
  assert.equal(await page.locator('.matrix-scroll[data-selecting="true"]').count(), 0, name + ": no active selection gesture");
  assert.equal(await page.getByRole("button", { name: "填写预约", exact: true }).isEnabled(), false,
    name + ": confirmation stays disabled without a selection");
}

async function measure(page) {
  return page.evaluate(() => {
    const root = document.querySelector(".matrix-scroll");
    const rect = root.getBoundingClientRect();
    const header = root.querySelector("thead").getBoundingClientRect();
    const row = root.querySelector("tbody tr").getBoundingClientRect();
    const summary = document.querySelector(".slot-summary").getBoundingClientRect();
    return {
      viewport: { width: innerWidth, height: innerHeight },
      pageWidth: document.documentElement.scrollWidth,
      pageHeight: document.documentElement.scrollHeight,
      pageTop: document.scrollingElement.scrollTop,
      matrix: { top: rect.top, bottom: rect.bottom, height: rect.height,
        clientHeight: root.clientHeight, scrollHeight: root.scrollHeight,
        topOffset: root.scrollTop, leftOffset: root.scrollLeft },
      visibleRowCapacity: (root.clientHeight - header.height) / row.height,
      summary: { top: summary.top, bottom: summary.bottom },
    };
  });
}

// Set up a starting position only. Every movement under test is a CDP gesture.
async function prepareMatrix(page, scrollTop = 0) {
  await page.locator(".matrix-scroll").evaluate((root, top) => {
    root.scrollTop = top;
    root.scrollLeft = 0;
    root.scrollIntoView({ block: "center" });
  }, scrollTop);
  return page.locator(".matrix-scroll").evaluate((root) => {
    const rect = root.getBoundingClientRect();
    const header = root.querySelector("thead").getBoundingClientRect();
    const summary = document.querySelector(".slot-summary").getBoundingClientRect();
    const time = root.querySelector("tbody th").getBoundingClientRect();
    return {
      top: Math.max(0, rect.top, header.bottom) + 12,
      bottom: Math.min(innerHeight, rect.bottom, summary.top) - 12,
      left: Math.max(0, time.right) + 14,
      right: Math.min(innerWidth, rect.right) - 14,
    };
  });
}

async function nativeScrolling(page, client, name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const initial = await measure(page);
  assert.equal(initial.pageWidth, initial.viewport.width, name + ": no horizontal page overflow");
  assert.ok(initial.pageHeight > initial.viewport.height + 80,
    name + ": the page expands beyond the viewport instead of clipping the schedule");
  assert.ok(initial.visibleRowCapacity >= (initial.viewport.height < 450 ? 2 : 4),
    name + ": matrix retains usable height below its header: " + JSON.stringify(initial));
  await noAccidentalSelection(page, name);

  const title = await page.locator(".page-title").boundingBox();
  assert.ok(title && title.y + title.height < initial.summary.top, name + ": heading is reachable");
  const topStart = { x: title.x + 8, y: title.y + title.height - 3 };
  await swipe(page, client, topStart, { x: topStart.x, y: Math.max(12, topStart.y - 125) });
  await page.waitForFunction(() => document.scrollingElement.scrollTop > 20);
  const headerScroll = (await measure(page)).pageTop;

  let box = await prepareMatrix(page);
  assert.ok(box.bottom - box.top > 100, name + ": several time rows can be touched above the fixed summary");
  const x = box.left + 12;
  const travel = Math.min(135, box.bottom - box.top - 10);
  await swipe(page, client, { x, y: box.bottom }, { x, y: box.bottom - travel });
  await page.waitForFunction(() => document.querySelector(".matrix-scroll").scrollTop > 20);
  const matrixScroll = (await measure(page)).matrix.topOffset;
  await noAccidentalSelection(page, name + " matrix swipe");

  box = await prepareMatrix(page);
  const pageBeforeChain = (await measure(page)).pageTop;
  assert.ok(pageBeforeChain > 30, name + ": document has space above the matrix");
  // At the first row, a downward swipe should continue into the surrounding page.
  await swipe(page, client, { x: box.left + 12, y: box.top },
    { x: box.left + 12, y: box.top + Math.min(115, box.bottom - box.top - 5) });
  try {
    await page.waitForFunction((before) => document.scrollingElement.scrollTop < before - 15, pageBeforeChain,
      { timeout: 3000 });
  } catch (error) {
    const diagnostic = await page.evaluate(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      const ancestors = [];
      for (let node = hit; node; node = node.parentElement) {
        const css = getComputedStyle(node);
        ancestors.push({ tag: node.tagName, className: node.className, scrollTop: node.scrollTop,
          scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
          overflowY: css.overflowY, overscrollY: css.overscrollBehaviorY, touchAction: css.touchAction });
      }
      return { hit: hit?.outerHTML.slice(0, 400), ancestors };
    }, { x: box.left + 12, y: box.top });
    throw new Error(name + ": matrix-boundary swipe did not continue into the document: " +
      JSON.stringify({ pageBeforeChain, box, after: await measure(page), diagnostic }), { cause: error });
  }
  const pageAfterChain = (await measure(page)).pageTop;
  await noAccidentalSelection(page, name + " boundary swipe");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), initial.viewport.width,
    name + ": scroll gestures do not introduce horizontal document overflow");
  return { initial, headerScroll, matrixScroll, pageBeforeChain, pageAfterChain };
}

async function horizontalScrolling(page, client) {
  const box = await prepareMatrix(page);
  const before = await page.locator(".matrix-scroll").evaluate((root) => ({
    timeLeft: root.querySelector("tbody th").getBoundingClientRect().left,
    remaining: root.scrollWidth - root.clientWidth,
  }));
  assert.ok(before.remaining > 30, "all-room matrix has more columns than fit on the mobile screen");
  const y = (box.top + box.bottom) / 2;
  await swipe(page, client, { x: box.right, y }, { x: box.left, y });
  await page.waitForFunction(() => document.querySelector(".matrix-scroll").scrollLeft > 20);
  const after = await page.locator(".matrix-scroll").evaluate((root) => ({
    timeLeft: root.querySelector("tbody th").getBoundingClientRect().left,
    scrollLeft: root.scrollLeft,
  }));
  assert.ok(Math.abs(before.timeLeft - after.timeLeft) <= 2, "time labels stay fixed while rooms scroll horizontally");
  await noAccidentalSelection(page, "horizontal swipe");
  return after;
}

async function partiallyVisibleEdgeSelection(page, client, date) {
  const selector = `.slot-cell[data-room="a-201"][data-date="${date}"][data-start="09:30"]`;
  assert.equal(await page.locator(selector).getAttribute("data-state"), "free",
    "edge selection starts on an available future half-hour");
  // Deliberately leave the grid below the viewport. Centering the matrix here
  // would hide the transition from its internal scroll to document scrolling.
  const initial = await page.evaluate((selector) => {
    const root = document.querySelector(".matrix-scroll");
    root.scrollTop = 0;
    root.scrollLeft = 0;
    window.scrollTo(0, 0);
    const rect = root.getBoundingClientRect();
    const header = root.querySelector("thead").getBoundingClientRect();
    const row = root.querySelector("tbody tr").getBoundingClientRect();
    const footer = document.querySelector(".slot-summary").getBoundingClientRect();
    const targetTop = footer.top - header.height - row.height * 3.5;
    window.scrollTo(0, Math.max(0, rect.top - targetTop));
    const cell = document.querySelector(selector).getBoundingClientRect();
    const moved = root.getBoundingClientRect();
    return {
      pageTop: document.scrollingElement.scrollTop,
      matrixTop: moved.top,
      matrixBottom: moved.bottom,
      matrixScrollTop: root.scrollTop,
      rowHeight: row.height,
      footerTop: footer.top,
      start: { x: cell.x + cell.width / 2, y: cell.y + cell.height / 2 },
      edge: { x: cell.x + cell.width / 2, y: footer.top - 12 },
    };
  }, selector);
  assert.equal(initial.matrixScrollTop, 0, "partially visible selection starts at the first time row");
  assert.ok(initial.matrixBottom > initial.footerTop + initial.rowHeight,
    "the lower grid is actually obscured by the fixed summary at gesture start");
  assert.ok(initial.start.y > 0 && initial.edge.y - initial.start.y > initial.rowHeight,
    "the first free row and a lower touch edge are visible without centering the grid");
  const touch = (type, point) => client.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: point ? [{ ...point, id: 0, radiusX: 3, radiusY: 3, force: 1 }] : [],
  });
  await touch("touchStart", initial.start);
  await page.locator('.matrix-scroll[data-selecting="true"]').waitFor({ timeout: 2000 });
  for (let step = 1; step <= 8; step++) {
    await touch("touchMove", {
      x: initial.start.x,
      y: initial.start.y + (initial.edge.y - initial.start.y) * step / 8,
    });
    await page.waitForTimeout(16);
  }
  // The stationary edge hold has to pass the matrix's internal scroll limit.
  // No helper scrolls the page or moves the finger while waiting for 18:00.
  try {
    await page.waitForFunction(() =>
      document.querySelectorAll('.slot-cell[aria-pressed="true"]').length === 17,
    null, { timeout: 8000 });
  } catch (error) {
    throw new Error("partially visible edge hold did not reach 18:00: " + JSON.stringify({
      initial,
      after: await measure(page),
      selectedStarts: await page.locator('.slot-cell[aria-pressed="true"]').evaluateAll((nodes) =>
        nodes.map((node) => node.dataset.start)),
    }), { cause: error });
  }
  await touch("touchEnd");
  const selected = await page.locator('.slot-cell[aria-pressed="true"]').evaluateAll((nodes) =>
    nodes.map((node) => ({ room: node.dataset.room, date: node.dataset.date, start: node.dataset.start })));
  assert.deepEqual(selected, [
    "09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30",
    "14:00", "14:30", "15:00", "15:30", "16:00", "16:30", "17:00", "17:30",
  ].map((start) => ({ room: "a-201", date, start })), "edge selection reaches all 17 valid half-hours");
  assert.match(await page.locator(".slot-summary").innerText(), /09:30–18:00/);
  const after = await measure(page);
  assert.ok(after.pageTop > initial.pageTop + 15,
    "the document continues scrolling after the matrix reaches its inner boundary");
  assert.ok(after.matrix.topOffset > 100, "the matrix also scrolls during the held selection");
  assert.equal(await page.getByRole("button", { name: "填写预约", exact: true }).isEnabled(), true);
  await page.getByRole("button", { name: "清空", exact: true }).click();
  await noAccidentalSelection(page, "cleared edge selection");
  return { initial, after };
}

export async function runMobileScrollScenarios({ session, origin }) {
  const date = futureDate();
  const evidence = { passed: false, cases: [] };
  let current;
  try {
    const cases = [
      { name: "member-390", width: 390, height: 844, target: "/" },
      { name: "member-375", width: 375, height: 667, target: "/" },
      { name: "member-320", width: 320, height: 568, target: "/" },
      { name: "member-landscape", width: 667, height: 375, target: "/" },
      { name: "guest-320", width: 320, height: 568, target: "/guest", guest: true },
      { name: "guest-room-390", width: 390, height: 844, target: "/guest?room=a-201&date=" + date,
        guest: true, single: true },
    ];
    for (const scenario of cases) {
      current = await session(scenario.guest ? null : "replace_employee_a", scenario.target, true);
      await current.setViewportSize({ width: scenario.width, height: scenario.height });
      await current.locator(".slot-cell").first().waitFor();
      await current.evaluate(() => document.fonts.ready);
      if (!scenario.single) {
        await current.getByLabel("查看日期", { exact: true }).fill(date);
        await current.locator('.slot-cell[data-date="' + date + '"]').first().waitFor();
        assert.match(await current.getByRole("button", { name: "会议室", exact: true }).innerText(), /全部会议室/);
      }
      const client = await current.context().newCDPSession(current);
      const measured = await nativeScrolling(current, client, scenario.name);
      if (scenario.name === "member-390") {
        measured.horizontal = await horizontalScrolling(current, client);
        const roomName = (await current.locator('.col-title b').first().innerText()).trim();
        await chooseOption(current, "会议室", roomName);
        assert.equal(await current.locator(".slot-matrix thead th").count(), 2, "single room filter leaves one room column");
        const filtered = await measure(current);
        assert.ok(filtered.visibleRowCapacity >= 4, "choosing a room keeps time grid usable");
        await chooseOption(current, "会议室", "全部会议室");
        assert.ok(await current.locator(".slot-matrix thead th").count() > 2, "clearing filter restores the room columns");
        assert.ok((await measure(current)).visibleRowCapacity >= 4, "clearing room filter cannot collapse the grid");
        measured.filtered = filtered;
        measured.partialEdgeSelection = await partiallyVisibleEdgeSelection(current, client, date);
      }
      await noAccidentalSelection(current, scenario.name + " final");
      assert.equal(new URL(current.url()).origin, origin);
      evidence.cases.push({ name: scenario.name, ...measured });
      if (process.env.DESIGN_QA_DIR) {
        await mkdir(process.env.DESIGN_QA_DIR, { recursive: true });
        await current.evaluate(() => {
          window.scrollTo(0, 0);
          const root = document.querySelector(".matrix-scroll");
          root.scrollTop = 0;
          root.scrollLeft = 0;
        });
        await current.screenshot({ path: resolve(process.env.DESIGN_QA_DIR, "mobile-scroll-" + scenario.name + ".png"),
          fullPage: true, animations: "disabled" });
      }
      await current.context().close();
      current = null;
    }
    evidence.passed = true;
    console.log("PASS mobile page scrolling: unfiltered/unselected day view at 390×844, 375×667, 320×568 and 667×375; guest and single-room entries; native page/matrix/boundary swipes, horizontal rooms, sticky times, filter reset and partially visible edge selection through 18:00");
  } catch (error) {
    if (current && process.env.DESIGN_QA_DIR) {
      await mkdir(process.env.DESIGN_QA_DIR, { recursive: true });
      await current.screenshot({ path: resolve(process.env.DESIGN_QA_DIR, "mobile-scroll-failure.png"), fullPage: true }).catch(() => {});
    }
    throw error;
  } finally {
    if (current) await current.context().close();
    if (process.env.DESIGN_QA_DIR) {
      await mkdir(process.env.DESIGN_QA_DIR, { recursive: true });
      await writeFile(resolve(process.env.DESIGN_QA_DIR, "mobile-scroll.json"), JSON.stringify(evidence, null, 2) + "\n");
    }
  }
}
