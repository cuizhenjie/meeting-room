"use client";
import { useRef, useState } from "react";
import {
  ArrowUpRight,
  Building2,
  CalendarDays,
  ClipboardList,
  DoorOpen,
  LayoutDashboard,
  MapPin,
  Plus,
  RefreshCw,
  ShieldCheck,
  UsersRound,
} from "lucide-react";
import { api, newId, postJSON } from "../model";
import { Logout, Problem } from "../shared";
import { AdminOverview, Catalog, Bookings, Audit } from "./AdminLists";
import AdminEditor from "./AdminEditor";

const liveTransport = {
  read: () => api("/api/admin"),
  write: (payload) => postJSON("/api/admin", payload),
};
const pages = [
  { key: "overview", title: "管理总览", icon: LayoutDashboard },
  { key: "sites", title: "办公地点", icon: MapPin, singular: "地点" },
  { key: "rooms", title: "会议室", icon: DoorOpen, singular: "会议室" },
  { key: "members", title: "企业成员", icon: UsersRound, singular: "成员" },
  { key: "bookings", title: "全站预约", icon: CalendarDays },
  { key: "audit", title: "操作记录", icon: ClipboardList },
];

export default function AdminWorkspace({
  initialData,
  transport = liveTransport,
}) {
  const [data, setData] = useState(initialData);
  const [page, setPage] = useState("overview");
  const [filters, setFilters] = useState({});
  const [editor, setEditor] = useState(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [formError, setFormError] = useState(null);
  const [accessLost, setAccessLost] = useState(false);
  const info = pages.find((p) => p.key === page);

  function navigate(key, next = {}) {
    setFilters(next);
    setNotice("");
    setPage(key);
  }
  function openEditor(record = null) {
    setNotice("");
    setFormError(null);
    setEditor({ record, id: record?.id || newId(), revision: 0 });
  }
  async function readLatest() {
    const next = await transport.read();
    if (!next?.user?.isAdmin)
      throw Object.assign(Error("需要有效的管理员身份。"), { status: 403 });
    setData(next);
    setError("");
    return next;
  }
  function handleAccessError(e) {
    if (![401, 403].includes(e.status)) return false;
    setAccessLost(true);
    setEditor(null);
    setError(e.message);
    return true;
  }
  async function refresh(resetEditor = false) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      const next = await readLatest();
      if (resetEditor && editor) {
        const id = formError?.targetId || editor.id;
        const record = next[page].find((r) => r.id === id);
        if (record) {
          setEditor({ record, id, revision: editor.revision + 1 });
          setFormError(null);
        } else {
          setFormError({
            message: "已刷新台账，该编号尚无记录。请核对输入后再保存。",
            targetId: id,
          });
        }
      }
    } catch (e) {
      if (!handleAccessError(e)) {
        if (resetEditor)
          setFormError({ ...formError, message: e.message, status: 409 });
        else setError(e.message);
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function save(payload) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setFormError(null);
    try {
      await transport.write(payload);
      setEditor(null);
      setNotice("已保存" + info.singular + "「" + payload.name + "」。");
      try {
        await readLatest();
      } catch (e) {
        if (!handleAccessError(e))
          setError("变更已保存，最新台账读取失败。请刷新后继续。");
      }
    } catch (e) {
      if (!handleAccessError(e))
        setFormError({
          message: e.message,
          status: e.status,
          targetId: payload.id,
        });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  const missingSite = page === "rooms" && !data.sites.length;
  const missingManager =
    page === "rooms" && !data.members.some((m) => m.active);
  return (
    <div className="adm-app">
      <header className="adm-head">
        <div className="adm-head-inner">
          <a className="adm-brand" href="/admin">
            <span>
              <Building2 size={21} aria-hidden="true" />
            </span>
            会务台
          </a>
          <span className="adm-brand-divider" aria-hidden="true" />
          <span className="adm-product">场地管理</span>
          <div className="adm-user">
            <ShieldCheck size={16} aria-hidden="true" /> {data.user.name}
          </div>
          <a className="adm-return" href="/">
            预约端 <ArrowUpRight size={15} aria-hidden="true" />
          </a>
          <Logout />
        </div>
      </header>
      {accessLost ? (
        <main className="adm-denied">
          <h1>管理员身份已失效</h1>
          <Problem message={error} />
          <a href="/">返回预约端</a>
        </main>
      ) : (
        <div className="adm-shell">
          <aside className="adm-rail">
            <nav aria-label="管理导航">
              {pages.map(({ key, title, icon: Icon }) => (
                <button
                  type="button"
                  key={key}
                  aria-current={page === key ? "page" : undefined}
                  onClick={() => navigate(key)}
                >
                  <Icon size={18} aria-hidden="true" />
                  {title}
                </button>
              ))}
            </nav>
          </aside>
          <main className="adm-main">
            <div className="adm-page-head">
              <h1>{info.title}</h1>
              <div className="adm-page-actions">
                <button
                  type="button"
                  aria-label="刷新管理数据"
                  className="adm-refresh"
                  disabled={busy}
                  onClick={() => refresh()}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                  <span>刷新</span>
                </button>
                {info.singular && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || missingSite}
                    onClick={() => openEditor()}
                  >
                    <Plus size={17} aria-hidden="true" />
                    新增{info.singular}
                  </button>
                )}
              </div>
            </div>
            {notice && (
              <p className="notice" role="status">
                {notice}
              </p>
            )}
            <Problem message={error} />
            {(missingSite || missingManager) && (
              <div className="adm-prereq">
                {missingSite
                  ? "新增会议室前，请先登记办公地点。"
                  : "暂无可选负责人。可先建立暂停预约的房间，之后再开放。"}
                {!data.sites.length && (
                  <button onClick={() => navigate("sites")}>管理地点</button>
                )}
                {!data.members.some((m) => m.active) && (
                  <button onClick={() => navigate("members")}>管理成员</button>
                )}
              </div>
            )}
            {page === "overview" && (
              <AdminOverview data={data} navigate={navigate} />
            )}
            {info.singular && (
              <Catalog
                key={page}
                type={page}
                data={data}
                filters={filters}
                onFilters={setFilters}
                edit={openEditor}
              />
            )}
            {page === "bookings" && (
              <Bookings data={data} filters={filters} onFilters={setFilters} />
            )}
            {page === "audit" && <Audit data={data} />}
          </main>
        </div>
      )}
      {editor && (
        <AdminEditor
          key={page + "/" + editor.id + "/" + editor.revision}
          type={page}
          editor={editor}
          data={data}
          busy={busy}
          error={formError}
          save={save}
          reload={() => refresh(true)}
          close={() => {
            if (!busy) setEditor(null);
          }}
        />
      )}
    </div>
  );
}
