import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { query } from "./gateway.mjs";

const EPSILON = 2; // CSS pixels: table borders and FullCalendar's 1px bottom margin.
const eventSelector = (id) => `.fc-timegrid-event[href="/?booking=${id}"]`;
const minutes = (clock) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const near = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) <= EPSILON, `${label}: ${actual} != ${expected}`);

async function seedCalendar(date) {
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  // Independent expectations, including legacy records which cross business hours.
  // Distinct rooms permit genuine overlaps without bypassing the slot constraint.
  const rows = [
    ["full-a", "a-201", "青禾厅", "10:00", "11:30", "10:00", "11:30", "approved"],
    ["full-b", "b-301", "梧桐间", "10:00", "11:30", "10:00", "11:30", "pending"],
    ["partial", "c-401", "远山厅", "10:30", "12:00", "10:30", "12:00", "approved"],
    ["adjacent", "d-501", "晴川间", "12:00", "12:30", "12:00", "12:30", "approved"],
    ["early", "a-201", "青禾厅", "08:00", "10:00", "09:30", "10:00", "approved"],
    ["open", "d-501", "晴川间", "09:30", "10:00", "09:30", "10:00", "approved"],
    ["late", "a-201", "青禾厅", "17:30", "19:00", "17:30", "18:00", "approved"],
    ["close", "c-401", "远山厅", "17:00", "18:00", "17:00", "18:00", "approved"],
    ["before", "b-301", "梧桐间", "08:00", "09:30", null, null, "approved"],
    ["after", "b-301", "梧桐间", "18:00", "19:30", null, null, "approved"],
  ].map(([key, roomId, room, start, end, shownStart, shownEnd, status]) => ({
    key, roomId, room, start, end, shownStart, shownEnd, status,
    id: randomUUID(), date, purpose: `日历回归 ${key}`,
  }));
  const payload = Buffer.from(JSON.stringify(rows)).toString("hex");
  // query() uses only the disposable database prepared by integration/run.sh.
  await query(`insert into mr_private.bookings
    (id,room_id,owner_id,request_id,original_payload,start_at,end_at,
     purpose,people,needs,contact_name,contact_info,status)
    select id,"roomId",'replace_employee_a',id,'{}',
      (date || ' ' || start)::timestamp,(date || ' ' || "end")::timestamp,
      purpose,2,'无','日历测试人','合成联系方式',status
    from jsonb_to_recordset(convert_from(decode('${payload}','hex'),'UTF8')::jsonb)
      as r(id text,"roomId" text,date text,start text,"end" text,purpose text,status text)`);
  return rows;
}

async function showDate(page, date, view, touch = false) {
  const activate = (locator) => touch ? locator.tap() : locator.click();
  await activate(page.getByRole("button", { name: view === "week" ? "周" : "日", exact: true }));
  await page.locator(view === "week" ? ".fc-timeGridWeek-view" : ".fc-timeGridDay-view").waitFor();
  // Navigate through public UI even across Sunday/month/year boundaries.
  for (let attempt = 0; attempt < 40; attempt++) {
    const dates = await page.locator(".fc-timegrid-col[data-date]")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.date).sort());
    assert.ok(dates.length, "calendar date columns exist");
    if (dates.includes(date)) return;
    await activate(page.locator(date < dates[0] ? ".fc-prev-button" : ".fc-next-button"));
    await page.waitForFunction((previous) => {
      const first = document.querySelector(".fc-timegrid-col[data-date]");
      return first && first.dataset.date !== previous;
    }, dates[0]);
  }
  assert.fail(`calendar did not navigate to ${date}`);
}

async function measureCalendar(page, date, rows) {
  const ids = rows.filter((row) => row.shownStart).map((row) => row.id);
  await page.waitForFunction(({ date, ids }) => {
    const col = document.querySelector(`.fc-timegrid-col[data-date="${date}"]`);
    return col && ids.every((id) => {
      const rect = col.querySelector(`.fc-timegrid-event[href="/?booking=${id}"]`)?.getBoundingClientRect();
      return rect && rect.width > 0 && rect.height > 0;
    });
  }, { date, ids });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  return page.evaluate(({ date, rows }) => {
    const box = (node) => {
      const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const textBox = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const style = getComputedStyle(node);
      const clip = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };
      let visible = true;
      for (let parent = node; parent; parent = parent.parentElement) {
        const css = getComputedStyle(parent), rect = box(parent);
        visible &&= css.visibility === "visible" && css.display !== "none" && Number(css.opacity) > 0;
        if (/(hidden|clip|auto|scroll)/.test(css.overflowX)) {
          clip.left = Math.max(clip.left, rect.left + parseFloat(css.borderLeftWidth));
          clip.right = Math.min(clip.right, rect.right - parseFloat(css.borderRightWidth));
        }
        if (/(hidden|clip|auto|scroll)/.test(css.overflowY)) {
          clip.top = Math.max(clip.top, rect.top + parseFloat(css.borderTopWidth));
          clip.bottom = Math.min(clip.bottom, rect.bottom - parseFloat(css.borderBottomWidth));
        }
        if (parent.classList.contains("fc-timegrid-event-harness")) break;
      }
      return { ...box(range), clip, visible, font: {
        family: style.fontFamily, size: style.fontSize, lineHeight: style.lineHeight,
        weight: style.fontWeight, numeric: style.fontVariantNumeric,
      } };
    };
    const col = document.querySelector(`.fc-timegrid-col[data-date="${date}"]`);
    const slots = [...document.querySelectorAll(".fc-timegrid-slot-lane[data-time]")];
    const anchors = Object.fromEntries(slots.map((node) => [node.dataset.time.slice(0, 5), box(node).top]));
    anchors["18:00"] = box(slots.at(-1)).bottom;
    const events = Object.fromEntries(rows.map((row) => {
      const matches = col.querySelectorAll(`.fc-timegrid-event[href="/?booking=${row.id}"]`);
      if (!matches.length) return [row.key, null];
      const el = matches[0], content = el.querySelector(".cal-event");
      const start = el.querySelector(".cal-start"), end = el.querySelector(".cal-end");
      const room = el.querySelector(".cal-room"), status = el.querySelector(".cal-status");
      const css = getComputedStyle(content);
      return [row.key, {
        count: matches.length, rect: box(el), content: box(content),
        contentWidth: box(content).width - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
          - parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth),
        start: textBox(start), end: textBox(end), room: textBox(room), meta: box(el.querySelector(".cal-meta")),
        startText: start.textContent, endText: end.textContent, roomText: room.textContent,
        title: content.title, statusDisplay: getComputedStyle(status).display,
        background: getComputedStyle(el.querySelector(".fc-event-main")).backgroundColor,
      }];
    }));
    return { viewport: [innerWidth, innerHeight], pageWidth: document.documentElement.scrollWidth,
      column: box(col), slotCount: slots.length, anchors, events };
  }, { date, rows });
}

function assertCalendar(measurement, rows, label) {
  const { events, anchors, column } = measurement;
  assert.equal(measurement.slotCount, 17, `${label}: 09:30–18:00 has 17 half-hours`);
  assert.deepEqual(Object.keys(anchors), [
    "09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30",
    "14:00", "14:30", "15:00", "15:30", "16:00", "16:30", "17:00", "17:30", "18:00",
  ]);
  assert.equal(measurement.pageWidth, measurement.viewport[0], `${label}: no document overflow`);
  for (const row of rows) {
    const event = events[row.key], name = `${label}/${row.key}`;
    if (!row.shownStart) {
      assert.equal(event, null, `${name}: entirely outside opening hours`);
      continue;
    }
    assert.ok(event, `${name}: rendered exactly once`);
    assert.equal(event.count, 1, name);
    near(event.rect.top, anchors[row.shownStart], `${name}: actual start`);
    near(event.rect.bottom, anchors[row.shownEnd], `${name}: actual end`);
    assert.ok(event.rect.left >= column.left - EPSILON && event.rect.right <= column.right + EPSILON,
      `${name}: stays inside its date column`);
    assert.equal(event.startText, row.start, `${name}: original start label`);
    assert.equal(event.endText, row.end, `${name}: original end label`);
    assert.equal(event.roomText, row.room, name);
    assert.ok(event.title.includes(`${row.start}–${row.end}`) && event.title.includes(row.room),
      `${name}: tooltip retains unclipped time and room`);
    for (const part of [event.start, event.end, event.meta]) {
      assert.ok(part.width > 0 && part.height > 0 && part.left >= event.rect.left - EPSILON
        && part.right <= event.rect.right + EPSILON && part.top >= event.rect.top - EPSILON
        && part.bottom <= event.rect.bottom + EPSILON, `${name}: text fits visible event`);
    }
    for (const [partName, part] of [["start", event.start], ["end", event.end], ["room", event.room]]) {
      assert.ok(part.visible && part.width > 0 && part.height > 0
        && part.left >= part.clip.left - EPSILON && part.right <= part.clip.right + EPSILON
        && part.top >= part.clip.top - EPSILON && part.bottom <= part.clip.bottom + EPSILON,
      `${name}/${partName}: time/room text is visible through all clipping ancestors; ` +
        JSON.stringify({ font: part.font, width: part.width, clip: part.clip,
          overflow: { left: part.clip.left - part.left, right: part.right - part.clip.right,
            top: part.clip.top - part.top, bottom: part.bottom - part.clip.bottom } }));
    }
    if (event.contentWidth <= 128) {
      near(event.start.left, event.end.left, `${name}: narrow times align left`);
      assert.ok(event.end.top >= event.start.bottom - EPSILON, `${name}: narrow times occupy two rows`);
      assert.equal(event.statusDisplay, "none", `${name}: narrow status hidden`);
    } else {
      near(event.start.top, event.end.top, `${name}: wide times share one row`);
      assert.ok(event.end.left >= event.start.right - EPSILON, `${name}: wide times run left to right`);
      assert.notEqual(event.statusDisplay, "none", `${name}: wide status remains visible`);
    }
  }
  const visible = rows.filter((row) => row.shownStart);
  for (let i = 0; i < visible.length; i++) {
    for (const b of visible.slice(i + 1)) {
      const a = visible[i];
      if (a.shownStart >= b.shownEnd || b.shownStart >= a.shownEnd) continue;
      const ar = events[a.key].rect, br = events[b.key].rect;
      assert.ok(Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top) > EPSILON,
        `${label}/${a.key}/${b.key}: time overlap must remain a vertical intersection`);
      assert.ok(ar.right <= br.left + EPSILON || br.right <= ar.left + EPSILON,
        `${label}/${a.key}/${b.key}: simultaneous events must be side by side`);
    }
  }
  near(events["full-a"].rect.top, events["full-b"].rect.top, `${label}: full overlap top`);
  near(events["full-a"].rect.bottom, events["full-b"].rect.bottom, `${label}: full overlap bottom`);
  const pxPerMinute = (anchors["11:00"] - anchors["10:00"]) / 60;
  near(events.partial.rect.top - events["full-a"].rect.top,
    (minutes("10:30") - minutes("10:00")) * pxPerMinute, `${label}: partial overlap starts 30 minutes later`);
  near(events.partial.rect.bottom, events.adjacent.rect.top, `${label}: adjacent intervals touch without time overlap`);
  assert.notEqual(events["full-a"].background, events["full-b"].background,
    `${label}: approved and pending remain visually distinct`);
}

async function checkDetail(page, row, touch) {
  const event = page.locator(eventSelector(row.id));
  if (touch) await event.tap();
  else await event.click();
  await page.waitForURL((url) => url.pathname === "/" && url.searchParams.get("booking") === row.id);
  const detail = page.getByTestId("booking-detail");
  await detail.waitFor();
  const text = await detail.innerText();
  assert.ok(text.includes(row.room) && text.includes(`${row.date} ${row.start}–${row.end}`),
    `${row.key}: selected event opens its own original interval`);
  assert.ok(await page.getByRole("dialog").getByRole("heading", { name: row.purpose, exact: true }).isVisible());
}

async function touchScroll(page, id) {
  assert.ok(await page.evaluate(() => navigator.maxTouchPoints > 0), "touch-enabled mobile context");
  await page.locator(eventSelector(id)).scrollIntoViewIfNeeded();
  const rect = await page.locator(eventSelector(id)).boundingBox();
  const x = rect.x + rect.width / 2;
  const y = Math.min(rect.y + rect.height / 2, page.viewportSize().height - 24);
  assert.ok(y >= rect.y && y > 200, "touch gesture starts inside visible booking with room to swipe");
  assert.ok(await page.evaluate(({ x, y, id }) =>
    document.elementFromPoint(x, y)?.closest(".fc-timegrid-event")?.getAttribute("href") === `/?booking=${id}`,
  { x, y, id }), "touch starts on the intended overlapping booking");
  const before = await page.evaluate(() => scrollY);
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    for (let step = 1; step <= 8; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove", touchPoints: [{ x, y: y - step * 22, id: 1 }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForFunction((initial) => scrollY > initial + 40, before);
    assert.equal(new URL(page.url()).pathname, "/calendar", "swiping over a booking must not open it");
    assert.equal(await page.getByTestId("booking-detail").count(), 0);
    return { id, x, y, before, after: await page.evaluate(() => scrollY) };
  } finally {
    await cdp.detach();
  }
}

export async function runCalendarScenarios({ session, date, screenshot }) {
  const rows = await seedCalendar(date), pages = [], evidence = { date, passed: false, fixtures: rows, views: {} };
  try {
    const desktop = await session("replace_employee_a", "/calendar");
    pages.push(desktop);
    for (const view of ["week", "day"]) {
      await showDate(desktop, date, view);
      const label = `desktop-calendar-overlap-${view}`;
      const measurement = await measureCalendar(desktop, date, rows);
      evidence.views[label] = measurement;
      assertCalendar(measurement, rows, label);
      assert.equal(measurement.events["full-a"].contentWidth <= 128, view === "week",
        `${label}: exercise both sides of the 128px content-width breakpoint`);
      await screenshot(desktop, label, { fullPage: true });
    }
    await checkDetail(desktop, rows.find((row) => row.key === "early"), false);
    console.log("PASS calendar desktop geometry: complete/partial overlap, adjacency, 09:30–18:00 clipping, hidden outside events, narrow/wide text and exact detail URL");

    const mobile = await session("replace_employee_a", "/calendar", true);
    pages.push(mobile);
    await showDate(mobile, date, "day", true);
    const label = "mobile-calendar-overlap-day";
    evidence.views[label] = await measureCalendar(mobile, date, rows);
    assertCalendar(evidence.views[label], rows, label);
    assert.ok(evidence.views[label].events["full-a"].contentWidth <= 128, "mobile overlapping column is narrow");
    await screenshot(mobile, label, { fullPage: true });
    evidence.touch = await touchScroll(mobile, rows.find((row) => row.key === "full-a").id);
    await checkDetail(mobile, rows.find((row) => row.key === "full-b"), true);
    await screenshot(mobile, "mobile-calendar-overlap-detail");
    console.log("PASS calendar mobile touch: narrow labels, Chromium touch scroll without navigation, tap opens the selected overlapping booking");
    evidence.passed = true;
  } catch (error) {
    evidence.error = error.message;
    if (pages.length) await screenshot(pages.at(-1), "calendar-failure", { fullPage: true }).catch(() => {});
    throw error;
  } finally {
    try {
      if (process.env.DESIGN_QA_DIR) {
        await mkdir(process.env.DESIGN_QA_DIR, { recursive: true });
        await writeFile(resolve(process.env.DESIGN_QA_DIR, "calendar-geometry.json"), JSON.stringify(evidence, null, 2) + "\n");
      }
    } finally {
      try {
        await Promise.all(pages.map((page) => page.context().close()));
      } finally {
        await query(`delete from mr_private.bookings where id in (${rows.map((row) => `'${row.id}'`).join(",")})`);
      }
    }
  }
}
