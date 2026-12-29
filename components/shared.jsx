"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, displayStatus, shanghaiNow, statusLabel, times, today } from "./model";
import { CalendarDays, CalendarRange, ChevronDown, ClipboardCheck, ClipboardList, ExternalLink, LayoutGrid, ListChecks, LogOut, UserRound, X } from "lucide-react";
import Mark, { ProductName } from "./Mark";

export function useShanghaiMinute({ initialNow, bookings, onExpiry, refreshOnVisible }) {
  const [now, setNow] = useState(initialNow ?? shanghaiNow);
  const previous = useRef(now);
  useEffect(() => {
    let timer;
    function sync(event) {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      const delay = 60000 - Date.now() % 60000;
      const current = shanghaiNow();
      const last = previous.current;
      previous.current = current;
      setNow(current);
      timer = setTimeout(sync, delay);
      // 同一分钟或休眠期间可能有多条申请到期。一次回查覆盖期间已由其他人处理的预约。
      const crossed = last < current && bookings?.some((b) =>
        displayStatus(b, last) === "pending" && displayStatus(b, current) === "expired",
      );
      if (crossed || (event && refreshOnVisible)) onExpiry();
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [bookings, onExpiry, refreshOnVisible]);
  return now;
}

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
  const refresh = useCallback(() => reload().catch(() => {}), [reload]);
  useEffect(() => {
    refresh();
    return () => {
      ticket.current++;
    };
  }, [refresh]);
  return { data, error, reload, refresh };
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

const adminMenus = new Set(["overview", "sites", "rooms", "members", "bookings", "audit"]);

export function adminMenuKeys(user) {
  const keys = user?.menuKeys;
  if (user?.isAdmin !== true || !Array.isArray(keys) || keys.length > adminMenus.size ||
      new Set(keys).size !== keys.length || !keys.every((key) => adminMenus.has(key))) return [];
  return keys;
}

export function Header({ data, activeTab = "calendar", guest = false }) {
  const user = data?.user;
  const superAdmin = user?.isSuperAdmin === true;
  const home = guest ? "/guest" : "/";
  const nav = [
    ["calendar", "时段预约", home, CalendarDays],
    ["mine", "我的预约", home + "#mine", ClipboardList],
  ];
  if (!guest) {
    if (superAdmin) nav.push(["review", "预约审核", "/admin#review", ListChecks]);
    if (managesRooms(data)) nav.push(["inbox", "负责人审批", "/#inbox", ClipboardCheck]);
    nav.push(["month", "全站日历", "/calendar", CalendarRange]);
    if (superAdmin || adminMenuKeys(user).length > 0)
      nav.push(["admin", "管理后台", "/admin", LayoutGrid]);
  }
  return (
    <header className="site-head">
      <div className="head-inner">
        <a href={home} className="brand">
          <Mark />
          <ProductName />
        </a>
        <nav aria-label="主导航" style={superAdmin ? { overflowX: "auto" } : undefined}>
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
export function Picker({ label, value, onChange, options, name }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState(null);
  const root = useRef(null);
  const current = options.find((option) => option.value === value);
  function placeMenu() {
    const node = root.current?.querySelector(".picker-value");
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const up = below < 220 && rect.top > below;
    setPlace({
      left: rect.left,
      width: rect.width,
      top: up ? undefined : rect.bottom + 4,
      bottom: up ? window.innerHeight - rect.top + 4 : undefined,
    });
  }
  useEffect(() => {
    if (!open) return;
    placeMenu();
    function close(event) {
      if (!root.current?.contains(event.target)) setOpen(false);
    }
    function onKey(event) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", placeMenu);
    window.addEventListener("scroll", placeMenu, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", placeMenu);
      window.removeEventListener("scroll", placeMenu, true);
    };
  }, [open]);
  return (
    <div className={"picker" + (open ? " open" : "")} ref={root}>
      <button
        type="button"
        className="picker-value"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span>{current?.label ?? ""}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      {open && place && (
        <ul
          className="picker-menu"
          role="listbox"
          aria-label={label}
          style={{
            left: place.left,
            width: place.width,
            top: place.top,
            bottom: place.bottom,
          }}
        >
          {options.map((option) => (
            <li key={option.value || option.label}>
              <button
                type="button"
                role="option"
                aria-selected={option.value === value}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
              >
                {option.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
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
        <Picker
          label="地点"
          value={site}
          onChange={changeSite}
          options={[
            { value: "", label: "全部地点" },
            ...[...new Set(rooms.map((r) => r.site))].map((s) => ({
              value: s,
              label: s,
            })),
          ]}
        />
      </label>
      <label>
        <span className="filter-caption">会议室</span>
        <Picker
          label="会议室"
          value={room}
          onChange={changeRoom}
          options={[
            { value: "", label: "全部会议室" },
            ...rooms
              .filter((r) => !site || r.site === site)
              .map((r) => ({ value: r.id, label: r.name })),
          ]}
        />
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
        <Picker
          label="开始时间"
          name="start"
          value={value.start}
          onChange={(start) =>
            onChange({
              ...value,
              start,
              end:
                start >= value.end
                  ? times[times.indexOf(start) + 1]
                  : value.end,
            })
          }
          options={times.slice(0, -1).map((t) => ({ value: t, label: t }))}
        />
      </label>
      <label>
        结束时间
        <Picker
          label="结束时间"
          name="end"
          value={value.end}
          onChange={(end) => onChange({ ...value, end })}
          options={times
            .filter((t) => t > value.start)
            .map((t) => ({ value: t, label: t }))}
        />
      </label>
    </div>
  );
}
export function Modal({ title, close, busy = false, children, className = "", initialFocus, returnFocus = false, loopFocus = false }) {
  const ref = useRef(null);
  useEffect(() => {
    const node = ref.current;
    const opener = document.activeElement;
    node.showModal();
    if (initialFocus) node.querySelector(initialFocus)?.focus({ preventScroll: true });
    function cycleFocus(event) {
      if (event.key !== "Tab" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !node.open) return;
      const focusable = [...node.querySelectorAll("a[href], button, input, select, textarea, summary, [tabindex], [contenteditable='true']")]
        .filter((element) => {
          if (element.tabIndex < 0 || element.matches(":disabled") ||
            element.closest("[hidden], [inert], fieldset:disabled") || !element.getClientRects().length) return false;
          const visibility = getComputedStyle(element).visibility;
          if (visibility === "hidden" || visibility === "collapse") return false;
          for (let parent = element.parentElement; parent && parent !== node; parent = parent.parentElement) {
            if (parent.matches("details:not([open])") &&
              !parent.querySelector(":scope > summary")?.contains(element)) return false;
          }
          return true;
        })
        .sort((a, b) => (a.tabIndex || Number.MAX_SAFE_INTEGER) - (b.tabIndex || Number.MAX_SAFE_INTEGER));
      const first = focusable[0];
      const last = focusable.at(-1);
      const active = document.activeElement;
      let target;
      if (!first) target = node;
      else if (active === node || !node.contains(active)) target = event.shiftKey ? last : first;
      else if (event.shiftKey && active === first) target = last;
      else if (!event.shiftKey && active === last) target = first;
      if (target) {
        event.preventDefault();
        target.focus();
      }
    }
    if (loopFocus) document.addEventListener("keydown", cycleFocus);
    return () => {
      if (loopFocus) document.removeEventListener("keydown", cycleFocus);
      node.close();
      if (returnFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={["sheet", className].filter(Boolean).join(" ")}
      aria-labelledby="dialog-title"
      tabIndex={loopFocus ? -1 : undefined}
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
