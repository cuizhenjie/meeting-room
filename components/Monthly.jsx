"use client";
import { useEffect, useRef, useState } from "react";
import { Calendar } from "@fullcalendar/core";
import zhCn from "@fullcalendar/core/locales/zh-cn";
import dayGrid from "@fullcalendar/daygrid";
import timeGrid from "@fullcalendar/timegrid";
import { CLOSE_TIME, OPEN_TIME, active, slot, statusLabel, today } from "./model";
import { Filters, Header, Problem, useWorkspaceData } from "./shared";

function clipWindow(start, end) {
  if (end <= OPEN_TIME || start >= CLOSE_TIME) return null;
  const shownStart = start < OPEN_TIME ? OPEN_TIME : start;
  const shownEnd = end > CLOSE_TIME ? CLOSE_TIME : end;
  return shownEnd > shownStart ? { start: shownStart, end: shownEnd } : null;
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
      eventDisplay: "block",
      slotEventOverlap: false,
      eventContent(info) {
        const { when = "", room = "", status = "" } = info.event.extendedProps;
        const box = document.createElement("div");
        box.className = "cal-event";
        box.title = [when, room, status].filter(Boolean).join(" ");
        const time = document.createElement("strong");
        if (info.view.type.startsWith("timeGrid")) {
          const [from, to] = when.split("–");
          const start = document.createElement("b");
          start.className = "cal-start";
          start.textContent = from || "";
          const end = document.createElement("b");
          end.className = "cal-end";
          end.textContent = to || "";
          time.append(start, end);
          const meta = document.createElement("span");
          meta.className = "cal-meta";
          const roomEl = document.createElement("span");
          roomEl.className = "cal-room";
          roomEl.textContent = room;
          const statusEl = document.createElement("span");
          statusEl.className = "cal-status";
          statusEl.textContent = status;
          meta.append(roomEl, statusEl);
          box.append(time, meta);
        } else {
          time.textContent = when;
          const detail = document.createElement("span");
          detail.textContent = [room, status].filter(Boolean).join(" · ");
          box.append(time, detail);
        }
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
    const events = (data?.bookings || [])
      .filter((b) => visible.has(b.roomId) && active(b))
      .map((b) => {
        const s = slot(b),
          r = visible.get(b.roomId),
          shown = clipWindow(s.start, s.end);
        if (!shown) return null;
        const when = s.start + "–" + s.end;
        const roomName = r.name;
        const state = statusLabel[b.status] || "";
        return {
          id: b.id,
          start: s.date + "T" + shown.start + ":00Z",
          end: s.date + "T" + shown.end + ":00Z",
          title: when + " " + roomName + " · " + state,
          classNames: ["cal-" + (b.status || "approved")],
          extendedProps: { when, room: roomName, status: state },
          url: "/?booking=" + encodeURIComponent(b.id),
        };
      })
      .filter(Boolean);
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
