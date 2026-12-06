"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, statusLabel, times, today } from "./model";
import { PanelsTopLeft, UserRound, X } from "lucide-react";

export function useWorkspaceData() {
  const [data, setData] = useState(null),
    [error, setError] = useState("");
  const ticket = useRef(0);
  const reload = useCallback(async () => {
    const seq = ++ticket.current;
    try {
      const next = await api("/api/bootstrap");
      if (
        !next?.user?.id ||
        !Array.isArray(next.rooms) ||
        !Array.isArray(next.bookings)
      )
        throw Error("预约数据格式有误。");
      if (seq === ticket.current) {
        setData(next);
        setError("");
      }
      return next;
    } catch (e) {
      if (seq === ticket.current) {
        setError(e.message);
        if ([401, 403].includes(e.status)) setData(null);
      }
      throw e;
    }
  }, []);
  useEffect(() => {
    reload().catch(() => {});
    return () => {
      ticket.current++;
    };
  }, [reload]);
  return { data, error, reload };
}
const nav = [
  ["calendar", "时段预约", "/"],
  ["mine", "我的预约", "/#mine"],
  ["inbox", "负责人审批", "/#inbox"],
  ["month", "全站日历", "/calendar"],
];
export function Header({ user, activeTab = "calendar" }) {
  return (
    <header className="site-head">
      <div className="head-inner">
        <a href="/" className="brand">
          <span className="mark">
            <PanelsTopLeft size={21} strokeWidth={2} aria-hidden="true" />
          </span>
          会务台
        </a>
        <nav aria-label="主导航">
          {nav.map(([id, label, href]) => (
            <a
              key={id}
              href={href}
              aria-current={id === activeTab ? "page" : undefined}
            >
              {label}
            </a>
          ))}
          {user?.isAdmin && <a href="/admin">管理后台</a>}
        </nav>
        <span className="identity">
          <UserRound size={16} aria-hidden="true" />
          {user?.name || "企业成员"}
        </span>
      </div>
    </header>
  );
}
export function Status({ value }) {
  return (
    <span className={"status " + value}>{statusLabel[value] || value}</span>
  );
}
export function Filters({ rooms, site, room, changeSite, changeRoom }) {
  return (
    <div className="filters">
      <label>
        <span className="filter-caption">地点</span>
        <select
          aria-label="地点"
          value={site}
          onChange={(e) => changeSite(e.target.value)}
        >
          <option value="">全部地点</option>
          {[...new Set(rooms.map((r) => r.site))].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <label>
        <span className="filter-caption">会议室</span>
        <select
          aria-label="会议室"
          value={room}
          onChange={(e) => changeRoom(e.target.value)}
        >
          <option value="">全部会议室</option>
          {rooms
            .filter((r) => !site || r.site === site)
            .map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
        </select>
      </label>
    </div>
  );
}
export function SlotFields({ value, onChange }) {
  return (
    <div className="field-row three">
      <label>
        预约日期
        <input
          type="date"
          name="date"
          value={value.date}
          min={today()}
          required
          onChange={(e) => onChange({ ...value, date: e.target.value })}
        />
      </label>
      <label>
        开始时间
        <select
          name="start"
          value={value.start}
          onChange={(e) => {
            const start = e.target.value;
            onChange({
              ...value,
              start,
              end:
                start >= value.end
                  ? times[times.indexOf(start) + 1]
                  : value.end,
            });
          }}
        >
          {times.slice(0, -1).map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <label>
        结束时间
        <select
          name="end"
          value={value.end}
          onChange={(e) => onChange({ ...value, end: e.target.value })}
        >
          {times
            .filter((t) => t > value.start)
            .map((t) => (
              <option key={t}>{t}</option>
            ))}
        </select>
      </label>
    </div>
  );
}
export function Modal({ title, close, busy = false, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const node = ref.current;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby="dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="sheet-head">
        <h2 id="dialog-title">{title}</h2>
        <button type="button" aria-label="关闭" disabled={busy} onClick={close}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Problem({ message }) {
  return message ? (
    <p className="problem" role="alert">
      {message}
    </p>
  ) : null;
}
