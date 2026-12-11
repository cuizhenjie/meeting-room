"use client";
import { useEffect, useRef, useState } from "react";
import { Calendar } from "@fullcalendar/core";
import zhCn from "@fullcalendar/core/locales/zh-cn";
import dayGrid from "@fullcalendar/daygrid";
import timeGrid from "@fullcalendar/timegrid";
import { CLOSE_TIME, OPEN_TIME, active, slot, statusLabel, today } from "./model";
import { Filters, Header, Problem, useWorkspaceData } from "./shared";

const colors = { approved: "#53635a", pending: "#906315", proposed: "#865623" };
const toMinutes = (clock) => {
  const [hour, minute] = clock.split(":").map(Number);
  return hour * 60 + minute;
};
const toClock = (minutes) =>
  String(Math.floor(minutes / 60)).padStart(2, "0") +
  ":" +
  String(minutes % 60).padStart(2, "0");
function clipWindow(start, end) {
  if (end <= OPEN_TIME || start >= CLOSE_TIME) return null;
  const shownStart = start < OPEN_TIME ? OPEN_TIME : start;
  const shownEnd = end > CLOSE_TIME ? CLOSE_TIME : end;
  return shownEnd > shownStart ? { start: shownStart, end: shownEnd } : null;
}
// Same visible window means the labels would share one narrow column.
// Split that window into stacked bands so each booking keeps the full width.
function spreadSameWindow(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.date + " " + row.shownStart + " " + row.shownEnd;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const placed = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      placed.push(group[0]);
      continue;
    }
    const start = toMinutes(group[0].shownStart);
    const end = toMinutes(group[0].shownEnd);
    const step = (end - start) / group.length;
    group.forEach((row, index) => {
      placed.push({
        ...row,
        shownStart: toClock(Math.round(start + step * index)),
        shownEnd: toClock(Math.round(start + step * (index + 1))),
      });
    });
  }
  return placed;
}
export default function Monthly() {
  const { data, error, reload } = useWorkspaceData();
  const host = useRef(),
    instance = useRef();
  const [site, setSite] = useState(""),
    [room, setRoom] = useState("");
  useEffect(() => {
    const calendar = new Calendar(host.current, {
      plugins: [dayGrid, timeGrid],
      locales: [zhCn],
      locale: "zh-cn",
      firstDay: 1,
      initialView: "dayGridMonth",
      initialDate: today(),
      timeZone: "UTC",
      now: () => new Date(Date.now() + 8 * 3600000),
      editable: false,
      allDaySlot: false,
      slotMinTime: OPEN_TIME + ":00",
      slotMaxTime: CLOSE_TIME + ":00",
      slotDuration: "00:30:00",
      slotLabelInterval: "00:30:00",
      slotLabelFormat: {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      },
      displayEventTime: false,
      slotEventOverlap: true,
      eventContent(info) {
        const box = document.createElement("div");
        box.className = "cal-event";
        const time = document.createElement("strong");
        time.textContent = info.event.extendedProps.when;
        const detail = document.createElement("span");
        detail.textContent = info.event.extendedProps.detail;
        box.append(time, detail);
        return { domNodes: [box] };
      },
      height: "auto",
      fixedWeekCount: false,
      dayMaxEvents: 2,
      headerToolbar: {
        left: "prev,next today",
        center: "title",
        right: "dayGridMonth,timeGridWeek,timeGridDay",
      },
      buttonText: { month: "月", week: "周", day: "日", today: "今天" },
      eventTimeFormat: { hour: "2-digit", minute: "2-digit", hour12: false },
    });
    instance.current = calendar;
    calendar.render();
    return () => {
      calendar.destroy();
      instance.current = null;
    };
  }, []);
  useEffect(() => {
    const cal = instance.current;
    if (!cal) return;
    const visible = new Map(
      (data?.rooms || [])
        .filter((r) => (!site || r.site === site) && (!room || r.id === room))
        .map((r) => [r.id, r]),
    );
    const events = spreadSameWindow(
      (data?.bookings || [])
        .filter((b) => visible.has(b.roomId) && active(b))
        .map((b) => {
          const s = slot(b),
            r = visible.get(b.roomId),
            shown = clipWindow(s.start, s.end);
          if (!shown) return null;
          const when = s.start + "–" + s.end;
          const detail = r.name + " · " + statusLabel[b.status];
          return {
            id: b.id,
            date: s.date,
            shownStart: shown.start,
            shownEnd: shown.end,
            title: when + " " + detail,
            when,
            detail,
            backgroundColor: colors[b.status],
            borderColor: colors[b.status],
            url: "/?booking=" + encodeURIComponent(b.id),
          };
        })
        .filter(Boolean),
    ).map(({ date, shownStart, shownEnd, when, detail, ...event }) => ({
      ...event,
      start: date + "T" + shownStart + ":00Z",
      end: date + "T" + shownEnd + ":00Z",
      extendedProps: { when, detail },
    }));
    cal.batchRendering(() => {
      cal.getEventSources().forEach((source) => source.remove());
      cal.addEventSource(events);
    });
  }, [data, site, room]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") reload().catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);
  return (
    <>
      <Header data={data} activeTab="month" />
      <main className="workspace">
        <div className="page-title">
          <div>
            <h1>全站日历</h1>
            <p>查看所有地点已占用的会议室与时段。</p>
          </div>
          <a className="btn" href="/">
            返回预约
          </a>
        </div>
        <section className="panel">
          <div className="toolbar">
            <Filters
              rooms={data?.rooms || []}
              site={site}
              room={room}
              changeSite={(s) => {
                setSite(s);
                setRoom("");
              }}
              changeRoom={setRoom}
            />
            <button onClick={() => reload().catch(() => {})}>刷新</button>
          </div>
          <Problem message={error} />
          {!data && !error && <p className="muted">正在读取排期…</p>}
          <div className="month" ref={host} />
        </section>
      </main>
    </>
  );
}
