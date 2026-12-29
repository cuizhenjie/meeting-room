"use client";
import { useMemo, useState } from "react";
import {
  ArrowRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import {
  active,
  checkSlot,
  CLOSE_TIME,
  dayAt,
  displayStatus,
  isFuture,
  labelDate,
  monday,
  slot,
  statusLabel,
  times,
  today,
} from "./model";
import { useSlotSelection } from "./slot-selection";

const slotNames = {
  busy: "已占用",
  free: "可预约",
  elapsed: "已过",
  disabled: "已停用",
  pending: "待审核",
  expired: statusLabel.expired,
  approved: "已订",
  proposed: "待确认",
  selected: "已选",
};
const weekday = (date) =>
  new Intl.DateTimeFormat("zh-CN", {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(date + "T12:00:00Z"));
const md = (date) => date.slice(5).replace("-", "/");
const spanLabel = (start, end) =>
  (times.indexOf(end) - times.indexOf(start)) * 30 + " 分钟";
export const sevenDays = (start) =>
  Array.from({ length: 7 }, (_, i) => dayAt(start, i));

export function roomPath(id, date, guest = false) {
  if (guest) return "/guest?room=" + encodeURIComponent(id) + "&date=" + date;
  return (
    "/rooms/" +
    encodeURIComponent(id) +
    (date === today() ? "" : "?date=" + date)
  );
}

export function DayStrip({ date, onChange }) {
  const [start, setStart] = useState(() => today());
  const first = date >= start && date <= dayAt(start, 6) ? start : date;
  function jump(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    if (value < first || value > dayAt(first, 6)) setStart(value);
    onChange(value);
  }
  return (
    <div className="day-strip">
      <div className="date-rail" aria-label="预约日期">
        {sevenDays(first).map((d) => (
          <button
            type="button"
            key={d}
            data-date={d}
            className="date-chip"
            aria-label={labelDate(d)}
            aria-pressed={d === date}
            onClick={() => {
              setStart(first);
              onChange(d);
            }}
          >
            <span>
              {d === today()
                ? "今天"
                : d === dayAt(today(), 1)
                  ? "明天"
                  : weekday(d)}
            </span>
            <strong>{md(d)}</strong>
          </button>
        ))}
      </div>
      <label className="date-jump">
        <CalendarDays size={17} aria-hidden="true" />
        <span>选日期</span>
        <input
          type="date"
          aria-label="查看日期"
          value={date}
          onChange={(e) => jump(e.target.value)}
          onClick={(e) => {
            try {
              e.currentTarget.showPicker?.();
            } catch {}
          }}
        />
      </label>
    </div>
  );
}
export function WeekSwitch({ date, change }) {
  const start = monday(date),
    end = dayAt(start, 6);
  return (
    <div className="week-switch">
      <span className="week-range">
        <CalendarDays size={16} aria-hidden="true" />
        {start.slice(0, 4)} 年 · {md(start)} – {md(end)}
      </span>
      <div className="week-step">
        <button
          type="button"
          aria-label="上一周"
          onClick={() => change(dayAt(start, -7))}
        >
          <ChevronLeft size={17} />
        </button>
        <button type="button" onClick={() => change(today())}>
          本周
        </button>
        <button
          type="button"
          aria-label="下一周"
          onClick={() => change(dayAt(start, 7))}
        >
          <ChevronRight size={17} />
        </button>
      </div>
    </div>
  );
}

export function SlotMatrix({
  columns,
  now,
  bookings,
  selection,
  select,
  suppressClickRef,
  reviews,
  open,
  single = false,
  guest = false,
}) {
  const [issue, setIssue] = useState("");
  const drag = useSlotSelection({
    selection, select, bookings, onIssue: setIssue, suppressClickRef,
    contextKey: JSON.stringify(columns.map(({ room, date }) => [room.id, date, room.active !== false])),
  });
  const occupied = useMemo(() => {
    const map = new Map();
    const cellTimes = times.slice(0, -1);
    for (const b of bookings) {
      if (!active(b)) continue;
      const s = slot(b);
      let cells = map.get(b.roomId);
      if (!cells) {
        cells = new Map();
        map.set(b.roomId, cells);
      }
      // 按时刻比较而非下标，历史预约落在营业时间之外时仍能占住与之重叠的格子。
      for (const t of cellTimes) {
        if (t >= s.start && t < s.end) cells.set(s.date + "T" + t, b);
      }
    }
    return map;
  }, [bookings]);
  function selectCell(roomId, date, index) {
    setIssue("");
    const cell = { roomId, date, start: times[index], end: times[index + 1] };
    let next = cell;
    if (selection?.roomId === roomId && selection.date === date) {
      const inside = cell.start >= selection.start && cell.end <= selection.end;
      if (
        inside &&
        selection.start === cell.start &&
        selection.end === cell.end
      ) {
        select(null);
        return;
      }
      if (!inside)
        next = {
          roomId,
          date,
          start: cell.start < selection.start ? cell.start : selection.start,
          end: cell.end > selection.end ? cell.end : selection.end,
        };
    }
    const err = checkSlot(bookings, roomId, next);
    if (err) {
      setIssue("所选范围包含不可用时段，已保留原选择。");
      return;
    }
    select(next);
  }
  if (!columns.length) return <p className="empty">当前筛选下没有会议室。</p>;
  return (
    <>
      <div className="legend" role="group" aria-label="时段状态">
        {(guest ? ["free", "busy", "selected"] : ["free", "approved", "pending", "proposed", "expired", "selected"]).map((s) => (
          <span key={s}>
            <i className={"swatch " + s} aria-hidden="true" />
            {slotNames[s]}
          </span>
        ))}
      </div>
      <span className="sr-only" role="status">
        {drag.dragging ? "正在选择时段，松开确认；按 Escape 可取消。" : ""}
      </span>
      {issue && (
        <p className="matrix-issue" role="alert">
          {issue}
        </p>
      )}
      <div
        className="matrix-scroll"
        ref={drag.matrixRef}
        data-selecting={drag.dragging ? "true" : undefined}
        {...drag.events}
        tabIndex={0}
        role="region"
        aria-label={
          single ? "会议室一周时段，可横向滚动" : "各会议室预约时段，可横向滚动"
        }
      >
        <table className="slot-matrix" style={{ "--columns": columns.length }}>
          <caption className="sr-only">
            {single
              ? "一周会议室占用与可预约时段"
              : "各会议室当日占用与可预约时段"}
            ，北京时间
          </caption>
          <thead>
            <tr>
              <th scope="col" className="time-col">
                时间
              </th>
              {columns.map(({ room: r, date }) => (
                <th scope="col" key={r.id + "-" + date}>
                  {single ? (
                    <div className="col-title">
                      <b>{weekday(date)}</b>
                      <small>{md(date)}</small>
                    </div>
                  ) : (
                    <a
                      href={roomPath(r.id, date, guest)}
                      className="col-title"
                      aria-label={r.name + " 单间概览"}
                    >
                      <b>
                        {r.name}
                        <ChevronRight size={12} />
                      </b>
                      <small>
                        {r.site}
                        <span className="col-cap">{r.capacity} 人</span>
                      </small>
                    </a>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {times.slice(0, -1).map((start, index) => (
              <tr key={start} className={index % 2 === 0 ? "hour" : "half"}>
                <th scope="row" className="time-col">
                  {start}
                </th>
                {columns.map(({ room: r, date }) => {
                  const b = occupied.get(r.id)?.get(date + "T" + start),
                    end = times[index + 1];
                  const chosen =
                    selection?.roomId === r.id &&
                    selection.date === date &&
                    selection.start <= start &&
                    selection.end >= end;
                  const state = b
                    ? displayStatus(b, now)
                    : r.active === false
                      ? "disabled"
                      : !isFuture({ date, start }, now)
                        ? "elapsed"
                        : chosen
                          ? "selected"
                          : "free";
                  const label = slotNames[state];
                  return (
                    <td key={r.id + "-" + date}>
                      <button
                        type="button"
                        data-state={state}
                        data-room={r.id}
                        data-date={date}
                        data-start={start}
                        className={"slot-cell cell-" + state}
                        disabled={["elapsed", "disabled", "busy"].includes(state)}
                        aria-pressed={b ? undefined : state === "selected"}
                        aria-description={reviews.has(b) ? "进入预约审核列表" : undefined}
                        aria-label={[
                          r.name,
                          date,
                          start + " 至 " + end,
                          label,
                        ].join("，")}
                        onClick={() =>
                          b ? open(b) : selectCell(r.id, date, index)
                        }
                      >
                        {state === "selected" && (
                          <Check
                            size={13}
                            strokeWidth={2.5}
                            aria-hidden="true"
                          />
                        )}
                        {label}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr className="day-close">
              <th scope="row" className="time-col">
                {CLOSE_TIME}
              </th>
              {columns.map(({ room: r, date }) => (
                <td key={r.id + "-" + date} />
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}
export function SelectionBar({ selection, rooms, error, clear, confirm }) {
  const r = rooms.find((room) => room.id === selection?.roomId);
  return (
    <aside className="slot-summary" aria-label="已选时段摘要">
      <div className="summary-inner">
        <div className="summary-copy" aria-live="polite">
          <small>
            {selection && r ? r.name + " · " + md(selection.date) : "已选时段"}
          </small>
          <strong>
            {selection && r
              ? selection.start + "–" + selection.end
              : "请选择时段"}
            {selection && r && (
              <em>{spanLabel(selection.start, selection.end)}</em>
            )}
          </strong>
          {error && <span className="summary-warning">{error}</span>}
        </div>
        <div className="summary-actions">
          {selection && (
            <button className="text-btn" onClick={clear}>
              清空
            </button>
          )}
          <button
            className="primary"
            disabled={!selection || Boolean(error)}
            onClick={confirm}
          >
            填写预约 <ArrowRight aria-hidden="true" size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
}
