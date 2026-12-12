"use client";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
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
import Mark, { ProductName } from "../Mark";
import { AdminOverview, Catalog, Bookings, Audit } from "./AdminLists";
import AdminEditor from "./AdminEditor";
import { adminErrorInfo, adminRecordMatches } from "./admin-model.mjs";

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
  const [pageFilters, setPageFilters] = useState({});
  const [editor, setEditor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("保存中…");
  const locked = useRef(false);
  const lastSubmission = useRef(null);
  const heading = useRef(null);
  const hadEditor = useRef(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [formError, setFormError] = useState(null);
  const [accessLost, setAccessLost] = useState(false);
  const [stale, setStale] = useState(false);
  const info = pages.find((p) => p.key === page);
  const filters = pageFilters[page] || {};
  const cannotEdit = busy || stale;

  useEffect(() => {
    if (hadEditor.current && !editor) {
      const frame = requestAnimationFrame(() => {
        if (document.activeElement === document.body) heading.current?.focus();
      });
      hadEditor.current = false;
      return () => cancelAnimationFrame(frame);
    }
    hadEditor.current = Boolean(editor);
  }, [editor]);

  function setFilters(next) {
    setPageFilters((current) => ({ ...current, [page]: next }));
  }
  function navigate(key, next) {
    if (locked.current || editor) return;
    if (next) setPageFilters((current) => ({ ...current, [key]: next }));
    setNotice("");
    setPage(key);
  }
  function openEditor(record = null) {
    if (locked.current || stale || !info.singular) return;
    setNotice("");
    setFormError(null);
    lastSubmission.current = null;
    setEditor({
      type: page, record, id: record?.id || newId(), revision: 0,
      defaultSiteId: filters.site || (data.sites.length === 1 ? data.sites[0].id : ""),
    });
  }
  function closeEditor() {
    if (locked.current) return;
    if (formError?.unknown) {
      setStale(true);
      setError("保存结果尚未确认，请先刷新列表核对，再继续操作。");
    } else lastSubmission.current = null;
    setEditor(null);
    setFormError(null);
  }
  async function readLatest() {
    const next = await transport.read();
    if (next?.user?.isAdmin === false)
      throw Object.assign(Error("需要有效的管理员身份。"), { status: 403 });
    if (next?.user?.isAdmin !== true || !["sites", "rooms", "members", "bookings", "audit"].every((key) => Array.isArray(next[key])))
      throw Error("管理数据返回异常，请重试。");
    setData(next);
    setError("");
    setStale(false);
    return next;
  }
  function handleAccessError(e) {
    if (![401, 403].includes(e.status)) return false;
    setAccessLost(true);
    setEditor(null);
    setNotice("");
    lastSubmission.current = null;
    setError(e.message);
    return true;
  }
  async function refresh(resetEditor = false) {
    if (locked.current) return;
    locked.current = true;
    setBusyLabel("读取中…");
    setBusy(true);
    try {
      const next = await readLatest();
      if (!editor && lastSubmission.current) {
        const { type, payload } = lastSubmission.current;
        const record = next[type].find((row) => row.id === payload.id);
        if (adminRecordMatches(type, record, payload)) {
          const label = pages.find((item) => item.key === type).singular;
          setNotice("已确认保存" + label + "「" + payload.name + "」。");
        } else {
          setError("列表已刷新，未能确认刚才的保存结果。请核对记录后再操作。");
        }
        lastSubmission.current = null;
      }
      if (resetEditor && editor) {
        const id = formError?.targetId || editor.id;
        const record = next[editor.type].find((r) => r.id === id);
        if (record) {
          setEditor({ ...editor, record, id, revision: editor.revision + 1 });
          setFormError(null);
          lastSubmission.current = null;
        } else {
          setFormError({
            message: "未找到该记录，当前输入已保留。请核对成员标识或关闭后刷新。",
            targetId: id,
            field: "_form", canReload: false, unknown: false,
          });
        }
      }
    } catch (e) {
      if (!handleAccessError(e)) {
        if (resetEditor)
          setFormError({ ...formError, message: "读取最新资料失败，当前输入已保留。请重试。" });
        else setError(e.message);
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function save(payload) {
    if (locked.current || stale || !editor || formError?.unknown) return;
    const type = editor.type;
    const label = pages.find((item) => item.key === type).singular;
    locked.current = true;
    setBusyLabel("保存中…");
    setBusy(true);
    setFormError(null);
    lastSubmission.current = { type, payload };
    try {
      await transport.write(payload);
      setNotice("已保存" + label + "「" + payload.name + "」。");
      try {
        await readLatest();
      } catch (e) {
        if (handleAccessError(e)) {
          setError("变更已保存，随后读取台账时管理员身份失效。请重新登录核对。");
        } else {
          setStale(true);
          setError("变更已保存，最新列表读取失败。请刷新后继续。");
        }
      }
      setEditor(null);
      lastSubmission.current = null;
    } catch (e) {
      if (!handleAccessError(e)) {
        const detail = adminErrorInfo(e);
        setFormError({
          ...detail,
          message: detail.unknown
            ? "暂时无法确认是否保存成功，输入已保留。请先核对保存结果。"
            : detail.message,
          targetId: payload.id,
        });
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function checkSaved() {
    if (locked.current || !lastSubmission.current) return;
    const { type, payload } = lastSubmission.current;
    locked.current = true;
    setBusyLabel("核对中…");
    setBusy(true);
    try {
      const next = await readLatest();
      const record = next[type].find((row) => row.id === payload.id);
      if (adminRecordMatches(type, record, payload)) {
        const label = pages.find((item) => item.key === type).singular;
        setNotice("已确认保存" + label + "「" + payload.name + "」。");
        setEditor(null);
        setFormError(null);
        lastSubmission.current = null;
      } else if (record && record.version !== payload.version) {
        setFormError({
          message: "这条记录已更新，当前输入已保留。请载入最新资料后核对。",
          targetId: payload.id, field: "_form", status: 409, canReload: true, unknown: false,
        });
      } else {
        setFormError({
          message: "尚未查询到本次变更，输入已保留，可重试保存。",
          targetId: payload.id, field: "_form", canReload: false, unknown: false,
        });
      }
    } catch (e) {
      if (!handleAccessError(e)) setFormError({
        message: "暂时无法核对保存结果，输入已保留，请稍后重试。",
        targetId: payload.id, field: "_form", canReload: false, unknown: true,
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
            <Mark />
            <ProductName />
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
                  disabled={busy}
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
              <h1 ref={heading} tabIndex={-1}>{info.title}</h1>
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
                    disabled={cannotEdit || missingSite}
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
                create={() => openEditor()}
                canCreate={!cannotEdit && !missingSite}
                busy={cannotEdit}
              />
            )}
            {page === "bookings" && (
              <Bookings data={data} filters={filters} onFilters={setFilters} />
            )}
            {page === "audit" && <Audit data={data} filters={filters} onFilters={setFilters} />}
          </main>
        </div>
      )}
      {editor && (
        <AdminEditor
          key={editor.type + "/" + editor.id + "/" + editor.revision}
          type={editor.type}
          editor={editor}
          data={data}
          busy={busy}
          busyLabel={busyLabel}
          error={formError}
          save={save}
          reload={() => refresh(true)}
          checkSaved={checkSaved}
          close={closeEditor}
        />
      )}
    </div>
  );
}
