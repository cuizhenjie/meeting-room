"use client";
import Button from "@douyinfe/semi-ui/lib/es/button";
import { useState } from "react";
import {
  ArrowRight,
  CalendarCheck2,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  DoorOpen,
  MapPin,
  Pencil,
  Search,
} from "lucide-react";
import { active, displayStatus, statusLabel } from "../model";
import { Status } from "../shared";
import { bookingReviewState, canDeleteMember, canDisableMember } from "./admin-model.mjs";

const auditActions = {
  "site.create": "新增地点",
  "site.update": "修改地点",
  "room.create": "新增会议室",
  "room.update": "修改会议室",
  "member.create": "新增成员",
  "member.update": "修改成员",
  "member.disable": "停用成员",
  "member.delete": "删除成员",
  "admin.create": "新建管理员账号",
  "admin.grant": "授予管理员权限",
  "admin.delete": "删除管理员",
  "admin.menus": "修改菜单权限",
  "password.change": "修改本人密码",
  "password.reset": "重置账号密码",
  "booking.approve": "代审通过",
  "booking.reject": "代审驳回",
  "booking.propose": "代审建议改期",
};
const zhTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const bySlot = (a, b) => (a.date + a.start).localeCompare(b.date + b.start);
// 过期申请仍保留在排期中，但不计入有效预约。
const isValidBooking = (b, now) => active(b) && displayStatus(b, now) !== "expired";
const statusText = (value, kind) =>
  kind === "room"
    ? value
      ? "开放预约"
      : "暂停预约"
    : value
      ? "已启用"
      : "已停用";

function Enabled({ value, kind }) {
  return (
    <span className={"adm-state" + (value ? " on" : "")}>
      <i />
      {statusText(value, kind)}
    </span>
  );
}
function SearchField({ text, value, onChange }) {
  return (
    <label className="adm-search">
      <span className="adm-filter-caption">搜索</span>
      <span className="adm-search-control">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          value={value || ""}
          aria-label={text}
          placeholder={text}
          onChange={(e) => onChange(e.target.value)}
        />
      </span>
    </label>
  );
}
function SiteFilter({ value, options, onChange }) {
  return (
    <label className="adm-filter-field">
      <span className="adm-filter-caption">办公地点</span>
      <select
        aria-label="筛选办公地点"
        value={value || ""}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">全部地点</option>
        {options.map((site) => (
          <option key={site.id} value={site.id}>
            {site.name}
          </option>
        ))}
      </select>
    </label>
  );
}
function DataTable({ columns, rows, empty, emptyAction, countLabel = "条记录" }) {
  const [index, setIndex] = useState(0);
  const length = 20;
  const pages = Math.ceil(rows.length / length);
  const page = Math.max(0, Math.min(index, pages - 1));
  return (
    <div className="adm-table-wrap">
      <table className="adm-table">
        <thead>
          <tr>
            {columns.map(([label]) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(page * length, page * length + length).map((row) => (
            <tr key={row.id}>
              {columns.map(([label, render]) => (
                <td key={label} data-label={label}>
                  {render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="adm-empty-state"><p className="adm-empty">{empty}</p>{emptyAction}</div>}
      <div className="adm-pager">
        <span>
          共 {rows.length} {countLabel}
        </span>
        {pages > 1 && (
          <div>
            <button
              aria-label="上一页"
              disabled={!page}
              onClick={() => setIndex(page - 1)}
            >
              <ChevronLeft size={14} />
            </button>
            <span>
              {page + 1} / {pages}
            </span>
            <button
              aria-label="下一页"
              disabled={page + 1 >= pages}
              onClick={() => setIndex(page + 1)}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function AdminOverview({ data, navigate, canView, now, reviewCount, busy }) {
  const day = now.slice(0, 10);
  const showRooms = canView("rooms");
  const showBookings = canView("bookings");
  const todayBookings = data.bookings.filter((b) => b.date === day && isValidBooking(b, now));
  const upcoming = data.bookings.filter((b) => active(b) && b.date + "T" + b.end > now).sort(bySlot);
  const roomMap = new Map(data.rooms.map((r) => [r.id, r]));
  const liveRooms = data.rooms.filter((r) => r.active);
  const pending = data.bookings.filter((b) => displayStatus(b, now) === "pending");
  const cards = [
    {
      name: "开放预约会议室",
      count: liveRooms.length,
      unit: "间",
      Icon: DoorOpen,
      page: "rooms",
      filter: { active: "true" },
    },
    {
      name: "今日有效预约",
      count: todayBookings.length,
      unit: "场",
      Icon: CalendarCheck2,
      page: "bookings",
      filter: { date: day, status: "active" },
    },
    canView("review") ? {
      name: "待我审核",
      count: reviewCount,
      unit: "条",
      Icon: Clock3,
      page: "review",
      filter: {},
    } : {
      name: "待负责人审批",
      count: pending.length,
      unit: "条",
      Icon: Clock3,
      page: "bookings",
      filter: { status: "pending", future: "true" },
    },
  ].filter(({ page }) => canView(page));
  return (
    <>
      <div className="adm-dateline">
        <CalendarDays size={15} aria-hidden="true" />
        {day.replaceAll("-", ".")} · 北京时间
      </div>
      {!cards.length && (
        <p className="adm-panel adm-empty">当前权限下暂无可展示的总览数据。</p>
      )}
      {cards.length > 0 && <div className="adm-kpis">
        {cards.map(({ name, count, unit, Icon, page, filter }) => (
          <button
            type="button"
            className="adm-kpi"
            key={name}
            onClick={() => navigate(page, filter)}
          >
            <span className="adm-kpi-label">
              <Icon size={18} aria-hidden="true" />
              {name}
            </span>
            <strong>
              {count}
              <small>{unit}</small>
            </strong>
            <ChevronRight
              className="adm-kpi-arrow"
              size={17}
              aria-hidden="true"
            />
          </button>
        ))}
      </div>}
      <div className="adm-overview-grid">
        {showRooms && <section className="adm-panel">
          <div className="adm-panel-heading">
            <h2>地点与场地</h2>
            {canView("sites") && <button
              type="button"
              className="adm-inline"
              onClick={() => navigate("sites")}
            >
              管理地点 <ArrowRight size={15} aria-hidden="true" />
            </button>}
          </div>
          <div className="adm-site-list">
            {data.sites.length ? (
              data.sites.map((site) => {
                const rooms = data.rooms.filter((r) => r.siteId === site.id);
                const count = rooms.filter((r) => r.active).length;
                const appointments = todayBookings.filter(
                  (b) => roomMap.get(b.roomId)?.siteId === site.id,
                ).length;
                return (
                  <button
                    className="adm-site-row"
                    key={site.id}
                    type="button"
                    onClick={() => navigate("rooms", { site: site.id })}
                  >
                    <span className="adm-site-mark">
                      <MapPin size={19} aria-hidden="true" />
                    </span>
                    <span className="adm-site-name">
                      <b>{site.name}</b>
                      <small>
                        {count} 间开放 · 共 {rooms.length} 间
                      </small>
                    </span>
                    {showBookings && <span className="adm-site-count">
                      今日 {appointments} 场
                    </span>}
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                );
              })
            ) : (
              <p className="adm-empty">
                还没有办公地点。{canView("sites") ? "可从「管理地点」新增。" : "请联系有权限的管理员登记。"}
              </p>
            )}
          </div>
        </section>}
        {showBookings && <section className="adm-panel">
          <div className="adm-panel-heading">
            <h2>近期排期</h2>
            <button
              type="button"
              className="adm-inline"
              onClick={() => navigate("bookings")}
            >
              全部预约 <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
          <div className="adm-upcoming">
            {upcoming.length ? (
              upcoming.slice(0, 6).map((b) => {
                const summary = (
                  <>
                    <span className="adm-agenda-slot">
                      <b>{roomMap.get(b.roomId)?.name || b.roomId}</b>
                      <small>{b.date} · {b.start}–{b.end}</small>
                    </span>
                    <Status value={displayStatus(b, now)} />
                  </>
                );
                if (!canView("review") || bookingReviewState(b, data.user, now) !== "available")
                  return <div key={b.id} className="adm-agenda-row">{summary}</div>;
                return (
                  <button
                    key={b.id}
                    type="button"
                    className="adm-agenda-row"
                    disabled={busy}
                    onClick={() => navigate("review", { date: b.date, room: b.roomId })}
                  >
                    {summary}
                    <span className="adm-agenda-action">
                      去审核 <ChevronRight size={15} aria-hidden="true" />
                    </span>
                  </button>
                );
              })
            ) : (
              <p className="adm-empty">暂无进行中或即将开始的预约。</p>
            )}
          </div>
        </section>}
      </div>
    </>
  );
}

export function Catalog({
  type, data, filters, onFilters, edit, create, resetPassword, disableMember, deleteMember,
  canViewRooms, canCreate = true, busy = false,
}) {
  const mark = (key, value) => onFilters({ ...filters, [key]: value });
  const query = (filters.q || "").trim().toLowerCase();
  const matches = (...parts) => parts.join(" ").toLowerCase().includes(query);
  const label =
    type === "sites" ? "地点" : type === "rooms" ? "会议室" : "成员";
  const action = [
    "操作",
    (r) => (
      <div className="adm-row-actions">
        <button
          type="button"
          className="adm-edit"
          disabled={busy}
          aria-label={"编辑" + r.name}
          onClick={() => edit(r)}
        >
          <Pencil size={14} aria-hidden="true" />
          编辑
        </button>
        {type === "members" && resetPassword && r.active && r.email &&
          !r.isSuperAdmin && r.id !== data.user.id && (
            <Button theme="borderless" disabled={busy} onClick={() => resetPassword(r)}>
              重置密码
            </Button>
          )}
        {type === "members" && disableMember && canDisableMember(data.user, r) && (
          <Button theme="borderless" type="warning" disabled={busy} onClick={() => disableMember(r)}
            title={r.isAdmin ? "撤销管理员权限并停用，保留已有预约" : "停用成员并保留已有预约"}>
            停用
          </Button>
        )}
        {type === "members" && deleteMember && canDeleteMember(data.user, r) && (
          <Button theme="borderless" type="danger" disabled={busy} onClick={() => deleteMember(r)}>
            删除成员
          </Button>
        )}
      </div>
    ),
  ];
  let columns;
  let rows;
  if (type === "sites") {
    const siteRooms = (s) => data.rooms.filter((r) => r.siteId === s.id);
    columns = [
      ["地点名称", (s) => <b>{s.name}</b>],
      canViewRooms && ["会议室", (s) => siteRooms(s).length + " 间"],
      canViewRooms && [
        "开放座位",
        (s) =>
          siteRooms(s).reduce(
            (total, r) => total + (r.active ? r.capacity : 0),
            0,
          ) + " 席",
      ],
      action,
    ].filter(Boolean);
    rows = data.sites.filter((s) => matches(s.name));
  } else if (type === "rooms") {
    columns = [
      [
        "会议室",
        (r) => (
          <div>
            <b>{r.name}</b>
            <small>{r.equipment.join(" · ") || "未登记设备"}</small>
          </div>
        ),
      ],
      [
        "地点 / 位置",
        (r) => (
          <div>
            {r.site}
            <small>{r.location}</small>
          </div>
        ),
      ],
      ["容量", (r) => r.capacity + " 人"],
      ["负责人", (r) => r.managerNames.join("、") || "未分配"],
      ["状态", (r) => <Enabled value={r.active} kind="room" />],
      action,
    ];
    rows = data.rooms.filter(
      (r) =>
        matches(
          r.name,
          r.site,
          r.location,
          ...r.equipment,
          ...r.managerNames,
        ) &&
        (!filters.site || r.siteId === filters.site) &&
        (!filters.active || String(r.active) === filters.active),
    );
  } else {
    columns = [
      ["成员姓名", (m) => <b>{m.name}</b>],
      ["成员标识", (m) => (
        <div>
          {m.id}
          {m.email && <small>{m.email}</small>}
          {resetPassword && m.isAdmin && !m.isSuperAdmin && !m.email && <small>未绑定可登录邮箱</small>}
        </div>
      )],
      ["管理权限", (m) =>
        m.isSuperAdmin ? "超级管理员" : m.isAdmin ? "场地管理员" : "企业成员"],
      canViewRooms && [
        "负责会议室",
        (m) =>
          data.rooms
            .filter((r) => r.managerIds?.includes(m.id))
            .map((r) => r.name)
            .join("、") || "—",
      ],
      ["状态", (m) => <Enabled value={m.active} kind="member" />],
      action,
    ].filter(Boolean);
    rows = data.members.filter(
      (m) =>
        matches(m.name, m.id, m.email) &&
        (!filters.active || String(m.active) === filters.active),
    );
  }
  return (
    <section className="adm-panel">
      <div className="adm-filters">
        <SearchField
          text={"搜索" + (type === "members" ? "姓名或成员标识" : label)}
          value={filters.q}
          onChange={(v) => mark("q", v)}
        />
        {type === "rooms" && (
          <SiteFilter
            options={data.sites}
            value={filters.site}
            onChange={(v) => mark("site", v)}
          />
        )}
        {type !== "sites" && (
          <label className="adm-filter-field">
            <span className="adm-filter-caption">状态</span>
            <select
              aria-label={"筛选" + label + "状态"}
              value={filters.active || ""}
              onChange={(e) => mark("active", e.target.value)}
            >
              <option value="">全部状态</option>
              {[true, false].map((v) => (
                <option key={String(v)} value={String(v)}>
                  {statusText(v, type === "rooms" ? "room" : "member")}
                </option>
              ))}
            </select>
          </label>
        )}
        {Object.values(filters).some(Boolean) && (
          <button type="button" className="adm-inline adm-reset" onClick={() => onFilters({})}>清空筛选</button>
        )}
      </div>
      <DataTable
        key={JSON.stringify(filters)}
        columns={columns}
        rows={rows}
        countLabel={type === "sites" ? "个地点" : type === "rooms" ? "间会议室" : "位成员"}
        empty={data[type].length ? "没有符合条件的" + label + "，请调整或清空筛选。" : "还没有" + label + "。"}
        emptyAction={!data[type].length && create && canCreate ? (
          <button type="button" onClick={create}>{type === "members" ? "登记第一位成员" : type === "rooms" ? "新增第一间会议室" : "登记第一个地点"}</button>
        ) : null}
      />
    </section>
  );
}

const reviewReasons = {
  own: "本人预约，不能自审",
  started: "时段已开始",
  unavailable: "暂不可审核，请刷新",
};

export function Bookings({ data, filters, onFilters, review, busy, reviewOnly, now }) {
  const set = (key, value) => onFilters({ ...filters, [key]: value });
  const rooms = new Map(data.rooms.map((r) => [r.id, r]));
  const rows = data.bookings.filter(
    (b) =>
      (!reviewOnly || bookingReviewState(b, data.user, now) === "available") &&
      (!filters.site || filters.site === rooms.get(b.roomId)?.siteId) &&
      (!filters.room || b.roomId === filters.room) &&
      (!filters.date || b.date === filters.date) &&
      (!filters.future || b.date + "T" + b.start > now) &&
      (!filters.status ||
        (filters.status === "active"
          ? isValidBooking(b, now)
          : displayStatus(b, now) === filters.status)),
  );
  rows.sort(reviewOnly ? bySlot : (a, b) => bySlot(b, a));
  const columns = [
    ["预约日期", (b) => <b>{b.date}</b>],
    ["时段", (b) => b.start + "–" + b.end],
    [
      "会议室",
      (b) => (
        <div>
          <b>{rooms.get(b.roomId)?.name || b.roomId}</b>
          <small>{rooms.get(b.roomId)?.site}</small>
        </div>
      ),
    ],
    ["人数", (b) => b.people + " 人"],
    ["预约状态", (b) => {
      const state = !reviewOnly && review && bookingReviewState(b, data.user, now);
      const badge = <Status value={displayStatus(b, now)} />;
      if (!state) return badge;
      return (
        <div className="adm-booking-review">
          {badge}
          {state === "available" ? (
            <Button theme="solid" disabled={busy} onClick={() => review(b)}>审核</Button>
          ) : (
            <small>{reviewReasons[state]}</small>
          )}
        </div>
      );
    }],
  ];
  if (reviewOnly && review) {
    columns.push(["操作", (b) => (
      <Button theme="outline" disabled={busy} onClick={() => review(b)}>
        {rooms.get(b.roomId)?.managerIds?.includes(data.user.id) ? "审批" : "代审"}
      </Button>
    )]);
  }
  return (
    <section className="adm-panel">
      <div className="adm-filters">
        <label className="adm-filter-field">
          <span className="adm-filter-caption">预约日期</span>
          <input
            type="date"
            aria-label="筛选预约日期"
            value={filters.date || ""}
            onChange={(e) => set("date", e.target.value)}
          />
        </label>
        <SiteFilter
          options={data.sites}
          value={filters.site}
          onChange={(site) => onFilters({ ...filters, site, room: "" })}
        />
        <label className="adm-filter-field">
          <span className="adm-filter-caption">会议室</span>
          <select
            aria-label="筛选会议室"
            value={filters.room || ""}
            onChange={(e) => set("room", e.target.value)}
          >
            <option value="">全部会议室</option>
            {data.rooms
              .filter((r) => !filters.site || filters.site === r.siteId)
              .map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
          </select>
        </label>
        {!reviewOnly && <label className="adm-filter-field">
          <span className="adm-filter-caption">预约状态</span>
          <select
            aria-label="筛选预约状态"
            value={filters.status || ""}
            onChange={(e) => {
              const status = e.target.value;
              if (status === "expired") onFilters({ ...filters, status, future: "" });
              else set("status", status);
            }}
          >
            <option value="">全部状态</option>
            <option value="active">有效预约</option>
            {Object.entries(statusLabel).map(([value, text]) => (
              <option key={value} value={value}>{text}</option>
            ))}
          </select>
        </label>}
        {filters.future && (
          <button
            type="button"
            className="adm-filter-pill"
            onClick={() => set("future", "")}
          >
            仅未开始 ×
          </button>
        )}
        {Object.values(filters).some(Boolean) && (
          <button
            className="adm-inline adm-reset"
            type="button"
            onClick={() => onFilters({})}
          >
            清空筛选
          </button>
        )}
      </div>
      <DataTable
        key={JSON.stringify(filters)}
        columns={columns}
        rows={rows}
        empty={reviewOnly && !Object.values(filters).some(Boolean) ? "暂无待审核的预约。" : "没有符合条件的预约。"}
        countLabel="场预约"
      />
    </section>
  );
}

const auditFields = {
  isAdmin: "管理权限",
  menuKeys: "菜单权限",
  name: "名称",
  siteId: "所属地点",
  location: "具体位置",
  capacity: "座位容量",
  managerIds: "房间负责人",
  equipment: "配备设备",
  active: "启用状态",
};

function AuditChanges({ entry, members, sites, menuTitles }) {
  const changes = Object.entries(entry.changes || {});
  function describe(key, value) {
    if (value == null) return "未设置";
    if (key === "isAdmin") return value ? "场地管理员" : "企业成员";
    if (key === "menuKeys" && Array.isArray(value))
      return value.map((item) => menuTitles.get(item) || item).join("、") || "无";
    if (key === "managerIds" && Array.isArray(value)) {
      return (
        value
          .map((id) =>
            members.has(id) ? members.get(id) + "（" + id + "）" : id,
          )
          .join("、") || "无"
      );
    }
    if (key === "siteId") return sites.get(value) || value;
    if (key === "active")
      return statusText(
        value,
        entry.action.startsWith("room.") ? "room" : "member",
      );
    if (Array.isArray(value)) return value.join("、") || "无";
    return String(value) || "未填写";
  }
  if (!changes.length) return "—";
  return (
    <details className="adm-changes">
      <summary aria-label={"查看" + entry.targetName + "的变更内容"}>
        变更内容
      </summary>
      <dl>
        {changes.map(([key, change]) => (
          <div key={key}>
            <dt>{auditFields[key] || key}</dt>
            <dd>变更前 · {describe(key, change.before)}</dd>
            <dd>变更后 · {describe(key, change.after)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function Audit({ data, filters, onFilters, menuTitles }) {
  const query = filters.q || "";
  const setQuery = (q) => onFilters({ ...filters, q });
  const members = new Map(data.members.map((m) => [m.id, m.name]));
  const sites = new Map(data.sites.map((s) => [s.id, s.name]));
  const rows = data.audit.filter((a) =>
    [
      a.actor,
      a.actorName,
      a.targetName,
      a.targetId,
      auditActions[a.action] || a.action,
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const columns = [
    ["操作时间", (a) => zhTime.format(new Date(a.createdAt))],
    ["操作人", (a) => a.actorName || a.actor],
    ["变更动作", (a) => auditActions[a.action] || a.action],
    ["对象", (a) => <b>{a.targetName || a.targetId}</b>],
    ["保存版本", (a) => "v" + a.version],
    [
      "变更明细",
      (a) => <AuditChanges entry={a} members={members} sites={sites} menuTitles={menuTitles} />,
    ],
  ];
  return (
    <section className="adm-panel">
      <div className="adm-filters">
        <SearchField
          text="搜索操作人、动作或对象"
          value={query}
          onChange={setQuery}
        />
        {query && <button type="button" className="adm-inline adm-reset" onClick={() => onFilters({})}>清空筛选</button>}
        <small>最近 100 条变更 · 北京时间</small>
      </div>
      <DataTable
        key={query}
        columns={columns}
        rows={rows}
        empty="没有符合条件的变更记录。"
        countLabel="条变更"
      />
    </section>
  );
}
