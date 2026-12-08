"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, statusLabel, times, today } from "./model";
import { CalendarDays, CalendarRange, ClipboardCheck, ClipboardList, ExternalLink, LayoutGrid, LogOut, UserRound, X } from "lucide-react";

export function useWorkspaceData(guest = false) {
  const [data, setData] = useState(null),
    [error, setError] = useState("");
  const ticket = useRef(0);
  const reload = useCallback(async () => {
    const seq = ++ticket.current;
    try {
      const next = await api(guest ? "/api/guest/bootstrap" : "/api/bootstrap");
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
  }, [guest]);
  useEffect(() => {
    reload().catch(() => {});
    return () => {
      ticket.current++;
    };
  }, [reload]);
  return { data, error, reload };
}
export function Logout({ guest = false }) {
  return (
    <form
      className="logout"
      action={guest ? "/auth/logout?guest=1" : "/auth/logout"}
      method="post"
      onSubmit={(event) => {
        if (guest && !window.confirm("清除此浏览器的访客凭据后，将无法再查看或变更此前提交的访客预约。预约仍由负责人处理。确认退出？"))
          event.preventDefault();
      }}
    >
      <button type="submit" aria-label={guest ? "退出访客模式" : "退出登录"}>
        <LogOut size={15} aria-hidden="true" />
        <span>{guest ? "退出访客模式" : "退出登录"}</span>
      </button>
    </form>
  );
}

export const managesRooms = (data) =>
  Boolean(data?.user && data.rooms.some((room) => room.managerIds.includes(data.user.id)));

export function Header({ data, activeTab = "calendar", guest = false }) {
  const user = data?.user;
  const home = guest ? "/guest" : "/";
  const nav = [
    ["calendar", "时段预约", home, CalendarDays],
    ["mine", "我的预约", home + "#mine", ClipboardList],
  ];
  if (!guest) {
    if (managesRooms(data)) nav.push(["inbox", "负责人审批", "/#inbox", ClipboardCheck]);
    nav.push(["month", "全站日历", "/calendar", CalendarRange]);
    if (user?.isAdmin) nav.push(["admin", "管理后台", "/admin", LayoutGrid]);
  }
  return (
    <header className="site-head">
      <div className="head-inner">
        <a href={home} className="brand">
          <span className="mark"><CalendarDays size={20} aria-hidden="true" /></span>
          会务台
        </a>
        <nav aria-label="主导航">
          {nav.map(([id, label, href, Icon]) => (
            <a key={id} href={href} aria-current={id === activeTab ? "page" : undefined}>
              <Icon size={16} aria-hidden="true" />{label}
            </a>
          ))}
        </nav>
        <div className="account-tools">
          {guest ? (
            <a href="/auth/login" className="login-link">成员登录 <ExternalLink size={13} aria-hidden="true" /></a>
          ) : (
            <span className="identity"><UserRound size={16} aria-hidden="true" />{user?.name || "企业成员"}</span>
          )}
          <Logout guest={guest} />
        </div>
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
