"use client";
import "@douyinfe/semi-ui/react19-adapter";
import Badge from "@douyinfe/semi-ui/lib/es/badge";
import Button from "@douyinfe/semi-ui/lib/es/button";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  CalendarDays,
  ClipboardList,
  DoorOpen,
  LayoutDashboard,
  ListChecks,
  MapPin,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  UsersRound,
} from "lucide-react";
import { api, newId, postJSON, shanghaiNow } from "../model";
import { adminMenuKeys, Logout, Problem, useShanghaiMinute } from "../shared";
import Mark, { ProductName } from "../Mark";
import BookingDetail from "../BookingDetail";
import { AdminOverview, Catalog, Bookings, Audit } from "./AdminLists";
import AdminEditor from "./AdminEditor";
import MenuPermissions from "./MenuPermissions";
import {
  adminErrorInfo, adminRecordMatches, bookingReviewState, canDeleteMember, canDisableMember, disablePayload,
  reviewTargetFilters,
} from "./admin-model.mjs";

const AccountDialog = dynamic(() => import("./AccountDialog"), { ssr: false });
const DeleteMemberDialog = dynamic(() => import("./DeleteMemberDialog"), { ssr: false });
const loginUrl = "/auth/login?next=%2Fadmin";
const liveTransport = {
  read: () => api("/api/admin"),
  write: (payload) => postJSON("/api/admin", payload),
  account: (payload) => postJSON("/api/admin/accounts", payload),
  saveMenus: (payload) => postJSON("/api/admin/menus", payload),
  review: (id) => api("/api/admin/bookings/" + encodeURIComponent(id)),
};
const pages = [
  { key: "overview", title: "管理总览", icon: LayoutDashboard },
  { key: "review", title: "预约审核", icon: ListChecks, superOnly: true },
  { key: "sites", title: "办公地点", icon: MapPin, singular: "地点" },
  { key: "rooms", title: "会议室", icon: DoorOpen, singular: "会议室" },
  { key: "members", title: "企业成员", icon: UsersRound, singular: "成员" },
  { key: "permissions", title: "菜单权限", icon: SlidersHorizontal, superOnly: true },
  { key: "bookings", title: "全站预约", icon: CalendarDays },
  { key: "audit", title: "操作记录", icon: ClipboardList },
];
const menuTitles = new Map(pages.map(({ key, title }) => [key, title]));

function disableNotice(name, result) {
  const parts = ["已停用「" + name + "」。"];
  if (result.revoked) parts.push("已撤销管理员权限。");
  if (result.transferCount) parts.push("您已接管 " + result.transferCount + " 间会议室。");
  if (result.bookingCount) parts.push("已保留本人 " + result.bookingCount + " 条预约及相关附件。");
  return parts.join("");
}

function visiblePages(user) {
  if (user.isSuperAdmin === true) return pages;
  const keys = adminMenuKeys(user);
  return pages.filter(({ key, superOnly }) => !superOnly && keys.includes(key));
}

function replaceHash(key) {
  if (window.location.pathname !== "/admin") return;
  const hash = key ? "#" + key : "";
  if (window.location.hash !== hash)
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + hash);
}

export default function AdminWorkspace({
  initialData,
  initialNow,
  transport = liveTransport,
}) {
  const [data, setData] = useState(initialData);
  const [requestedPage, setRequestedPage] = useState("");
  const [expiryDue, setExpiryDue] = useState(false);
  const expiryRead = useRef(null);
  const requestExpiryCheck = useCallback(() => setExpiryDue(true), []);
  const now = useShanghaiMinute({
    initialNow,
    bookings: data.bookings,
    onExpiry: requestExpiryCheck,
  });
  const [pageFilters, setPageFilters] = useState({});
  const [editor, setEditor] = useState(null);
  const [account, setAccount] = useState(null);
  const [review, setReview] = useState(null);
  const [loginWarning, setLoginWarning] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("保存中…");
  const locked = useRef(false);
  const deletePreview = useRef(null);
  const lastSubmission = useRef(null);
  const heading = useRef(null);
  const hadEditor = useRef(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [formError, setFormError] = useState(null);
  const [accessLost, setAccessLost] = useState(false);
  const [stale, setStale] = useState(false);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const available = visiblePages(data.user);
  const canView = (key) => available.some((p) => p.key === key);
  const info = available.find((p) => p.key === requestedPage) || available[0];
  const page = info?.key;
  const filters = pageFilters[page] || {};
  const cannotEdit = busy || stale;
  const superAdmin = data.user.isSuperAdmin === true && !accessLost && !checkingAccess;
  const passwordAdmin = superAdmin && data.passwordMode;
  const deletingMember = account?.action === "deleteMember";
  const reviewCount = superAdmin
    ? data.bookings.filter((b) => bookingReviewState(b, data.user, now) === "available").length
    : 0;

  // 到点时可能已由他人处理。等编辑或写入结束后再核对，保留需手动确认的保存结果。
  useEffect(() => {
    if (!expiryDue || locked.current || busy || editor || account || stale ||
        checkingAccess || accessLost || loginWarning) return;
    expiryRead.current = refresh().finally(() => { expiryRead.current = null; });
  }, [expiryDue, busy, editor, account, stale, checkingAccess, accessLost, loginWarning]);

  useEffect(() => {
    if (window.location.pathname !== "/admin") return;
    function syncHash() {
      if (editor || account || review || locked.current) {
        replaceHash(page);
        return;
      }
      const hash = window.location.hash.slice(1);
      const targetedReview = hash.startsWith("review/");
      const key = targetedReview ? "review" : hash;
      const allowed = visiblePages(data.user);
      const next = allowed.find((p) => p.key === key) || allowed[0];
      if (targetedReview && next?.key === "review" && superAdmin) {
        const target = reviewTargetFilters(hash.slice("review/".length), data, shanghaiNow());
        setPageFilters((current) => ({ ...current, review: target || {} }));
        setNotice(target ? "" : "该预约当前不可审核，已显示全部待审核预约。");
      }
      if (hash && hash !== next?.key) replaceHash(next?.key);
      setRequestedPage(next?.key || "");
    }
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, [data, superAdmin, editor, account, review, page]);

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
    if (locked.current || editor || account || review || !canView(key)) return;
    if (next) setPageFilters((current) => ({ ...current, [key]: next }));
    setNotice("");
    replaceHash(key);
    setRequestedPage(key);
  }
  function openEditor(record = null) {
    if (locked.current || stale || account || review || !info?.singular) return;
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
  async function openAccount(action, member) {
    if (locked.current || stale || editor || review || account || !superAdmin) return;
    if (action === "deleteMember" && !canDeleteMember(data.user, member)) return;
    setNotice("");
    setFormError(null);
    const dialog = { action, member };
    setAccount(dialog);
    if (action !== "deleteMember") return;
    // A late preview must never populate a different confirmation dialog.
    deletePreview.current = dialog;
    try {
      const preview = await transport.account({
        action: "previewDeleteMember",
        id: member.id, version: member.version,
      });
      if (deletePreview.current === dialog) setAccount({ ...dialog, preview });
    } catch (e) {
      if (deletePreview.current !== dialog) return;
      if (e.status === 403) await recheckAccess(e);
      else if (!handleAccessError(e)) setFormError({ message: e.message + " 请取消并刷新列表后重试。" });
    } finally {
      if (deletePreview.current === dialog) deletePreview.current = null;
    }
  }
  function closeAccount() {
    if (locked.current) return;
    deletePreview.current = null;
    setAccount(null);
    setFormError(null);
  }
  async function readLatest() {
    setExpiryDue(false);
    const next = await transport.read();
    if (next?.user?.isAdmin === false)
      throw Object.assign(Error("需要有效的管理员身份。"), { status: 403 });
    if (next?.user?.isAdmin !== true || !["sites", "rooms", "members", "bookings", "audit"].every((key) => Array.isArray(next[key])))
      throw Error("管理数据返回异常，请重试。");
    if (!visiblePages(next.user).some((p) => p.key === page)) {
      setEditor(null);
      setFormError(null);
      setNotice("");
      lastSubmission.current = null;
    }
    if (next.user.isSuperAdmin !== true) {
      setAccount(null);
      setReview(null);
    } else if (review && !next.bookings.some((b) => b.id === review.id && b.status === "pending")) {
      setReview(null);
    }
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
    setAccount(null);
    setReview(null);
    setError(e.message);
    return true;
  }
  // A protected action can fail because the target changed or only the
  // elevated role was revoked. The dashboard decides if admin access remains.
  async function recheckAccess(failure) {
    setAccount(null);
    setReview(null);
    setCheckingAccess(true);
    setError("");
    try {
      await readLatest();
      setCheckingAccess(false);
      setError(failure.message);
    } catch (e) {
      if (!handleAccessError(e)) setError(e.message);
    }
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
          if (payload.action === "disable") setFilters({ q: record.id });
          setNotice("已确认保存" + label + "「" + record.name + "」。");
        } else {
          setError("列表已刷新，未能确认刚才的保存结果。请核对记录后再操作。");
        }
        lastSubmission.current = null;
      }
      if (resetEditor && editor && visiblePages(next.user).some((p) => p.key === editor.type)) {
        const id = formError?.targetId || editor.id;
        const record = next[editor.type].find((r) => r.id === id);
        if (record) {
          setEditor({ ...editor, record, id, revision: editor.revision + 1, replacementIds: undefined });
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
  async function save(payload, successMessage, row = null) {
    if (locked.current || stale || (!row && !account && (!editor || formError?.unknown))) return;
    const disabling = payload.action === "disable";
    const addingAccount = ["createMember", "create", "grant"].includes(payload.action);
    if (addingAccount && (!superAdmin || editor?.type !== "members" || editor.record ||
        (!passwordAdmin && payload.action !== "grant"))) return;
    const accountOperation = Boolean(account) || addingAccount;
    const member = row || editor?.record;
    if (row && (!disabling || editor || account || review)) return;
    if (disabling && (!superAdmin || !canDisableMember(data.user, member))) return;
    locked.current = true;
    setBusyLabel(disabling ? "停用中…" : "保存中…");
    setBusy(true);
    setFormError(null);
    setNotice("");
    setError("");
    // Only catalog edits can be checked against the next snapshot. Never retain passwords.
    if (!accountOperation) lastSubmission.current = { type: row ? "members" : editor.type, payload };
    try {
      const result = await (accountOperation || disabling ? transport.account(payload) : transport.write(payload));
      if (addingAccount && result?.ok !== true) throw Error("操作结果未确认，请刷新成员列表核对。");
      if (deletingMember && result?.ok !== true) throw Error("删除结果未确认。");
      if (disabling) {
        if (result?.ok === false && result.requiresReplacement === true && Array.isArray(result.replacementIds)) {
          // No write occurred. Keep the editor mounted so a concurrent name edit survives.
          lastSubmission.current = null;
          const current = editor || { type: "members", id: member.id, record: member, revision: 0 };
          setEditor({ ...current, replacementIds: result.replacementIds });
          return;
        }
        if (result?.ok !== true || result.id !== member.id || result.version !== member.version + 1)
          throw Error("停用结果未确认。");
        // Disabling hides the login email and may invalidate either list filter.
        setFilters({ q: member.id });
      }
      if (deletingMember) setFilters({});
      if (addingAccount) setEditor(null);
      setAccount(null);
      if (result?.reauthenticate) {
        if (result.warning) setLoginWarning(result.warning);
        else window.location.replace(loginUrl);
        return;
      }
      const message = disabling ? disableNotice(payload.name ?? member.name, result)
        : successMessage || "已保存" + info.singular + "「" + payload.name + "」。";
      setNotice(result?.warning ? message + " " + result.warning : message);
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
      if (!superAdmin && payload.action === "member.save" && member?.active === false && payload.active === true &&
          e.status === 403 && e.message === "仅超级管理员可执行此操作") {
        lastSubmission.current = null;
        setFormError({
          ...adminErrorInfo(e), field: "active",
          message: "该成员由超级管理员停用，仅超级管理员可重新启用。",
        });
        return;
      }
      if (e.status === 403) {
        if (addingAccount) setEditor(null);
        await recheckAccess(e);
      } else if (!handleAccessError(e)) {
        if (row) {
          const { unknown } = adminErrorInfo(e);
          if (!unknown) lastSubmission.current = null;
          if (unknown || [404, 409].includes(e.status)) setStale(true);
          setError(unknown
            ? "暂时无法确认是否已停用「" + member.name + "」。请先刷新列表核对。"
            : e.message);
          return;
        }
        if (accountOperation) {
          if (deletingMember && ([404, 409].includes(e.status) || adminErrorInfo(e).unknown)) {
            setAccount(null);
            setStale(true);
            setError([404, 409].includes(e.status)
              ? e.message + " 请先刷新列表，重新核对删除范围。"
              : "暂时无法确认是否已删除「" + account.member.name + "」。请先刷新列表核对，避免重复操作。");
            return;
          }
          setFormError({ message: e.message, status: e.status });
          return;
        }
        const detail = adminErrorInfo(e);
        if (disabling && payload.replacementId && e.status === 400 && (
          e.message === "当前无需指定接替人" || e.message === "您的待审预约需要另一位能登录的负责人"
        )) {
          // The original handover plan is stale. Only a new, explicit save may retry the write.
          lastSubmission.current = null;
          setEditor({ ...editor, replacementIds: undefined });
          setFormError({ ...detail, message: "交接情况已变化，尚未停用。请再次点击「保存」重新核对并停用。" });
          return;
        }
        setFormError({
          ...detail,
          canReload: detail.canReload || (disabling && e.status === 409),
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

  async function saveMenus({ id, menuVersion, menuKeys }) {
    if (locked.current || stale || !superAdmin) throw Error("请刷新管理数据后重试。");
    locked.current = true;
    setBusy(true);
    setNotice("");
    try {
      const result = await transport.saveMenus({ id, menuVersion, menuKeys });
      try {
        await readLatest();
      } catch (e) {
        if (!handleAccessError(e)) {
          // Retain the confirmed selection even if reloading the full directory failed.
          setData((current) => ({
            ...current,
            members: current.members.map((member) => member.id === id
              ? { ...member, menuKeys: result.menuKeys, menuVersion: result.menuVersion }
              : member),
          }));
          setStale(true);
          setError("菜单权限已保存，最新列表读取失败。请刷新后继续。");
        }
      }
      return result;
    } catch (e) {
      if (e.status === 403) await recheckAccess(e);
      else handleAccessError(e);
      throw e;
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
      if (!lastSubmission.current) return;
      const record = next[type].find((row) => row.id === payload.id);
      if (adminRecordMatches(type, record, payload)) {
        const label = pages.find((item) => item.key === type).singular;
        if (payload.action === "disable") setFilters({ q: record.id });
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

  async function openReview(booking) {
    if (locked.current || stale || editor || account || !superAdmin) return;
    locked.current = true;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      setReview(await transport.review(booking.id));
    } catch (e) {
      if ([403, 404, 409].includes(e.status)) await recheckAccess(e);
      else if (!handleAccessError(e)) setError(e.message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function finishReview(failure) {
    setReview(null);
    // 代审提交可能恰好跨过开始时间。先等到期回查结束，再读取处理结果。
    if (expiryRead.current) await expiryRead.current;
    if (failure) return recheckAccess(failure);
    setNotice("已处理预约。");
    await refresh();
  }

  if (loginWarning) {
    return (
      <main className="adm-denied">
        <h1>密码已修改</h1>
        <p className="warning" role="alert">{loginWarning}</p>
        <a href={loginUrl}>重新登录</a>
      </main>
    );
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
          {passwordAdmin && (
            <Button theme="borderless" className="adm-password" disabled={cannotEdit}
              onClick={() => openAccount("change", data.members.find((m) => m.id === data.user.id))}>
              修改我的密码
            </Button>
          )}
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
      ) : checkingAccess ? (
        <main className="adm-denied">
          {error ? (
            <>
              <Problem message={error} />
              <a href="/admin">重新加载管理后台</a>
            </>
          ) : <p role="status">正在更新管理权限…</p>}
        </main>
      ) : !info ? (
        <main className="adm-denied">
          <h1>暂无可用菜单</h1>
          <p>请联系超级管理员分配菜单权限，授权后可刷新查看。</p>
          <Problem message={error} />
          <Button theme="outline" disabled={busy} onClick={() => refresh()}>刷新管理数据</Button>
        </main>
      ) : (
        <div className="adm-shell">
          <aside className="adm-rail">
            <nav aria-label="管理导航">
              {available.map(({ key, title, icon: Icon }) => (
                <button
                  type="button"
                  key={key}
                  className={key === "review" ? "adm-review-link" : undefined}
                  aria-current={page === key ? "page" : undefined}
                  aria-description={key === "review" ? reviewCount + " 条待审核" : undefined}
                  disabled={busy}
                  onClick={() => navigate(key)}
                >
                  <Icon size={18} aria-hidden="true" />
                  {title}
                  {key === "review" && reviewCount > 0 && (
                    <span aria-hidden="true" className="adm-review-count"><Badge count={reviewCount} /></span>
                  )}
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
                  ? canView("sites") ? "新增会议室前，请先登记办公地点。" : "请联系有权限的管理员登记办公地点后再新增会议室。"
                  : "暂无可选负责人。可先建立暂停预约的房间，之后再开放。"}
                {!data.sites.length && canView("sites") && (
                  <button onClick={() => navigate("sites")}>管理地点</button>
                )}
                {!data.members.some((m) => m.active) && canView("members") && (
                  <button onClick={() => navigate("members")}>管理成员</button>
                )}
              </div>
            )}
            {page === "overview" && (
              <AdminOverview data={data} navigate={navigate} canView={canView} now={now}
                reviewCount={reviewCount} busy={cannotEdit} />
            )}
            {info.singular && (
              <Catalog
                key={page}
                type={page}
                data={data}
                canViewRooms={canView("rooms")}
                filters={filters}
                onFilters={setFilters}
                edit={openEditor}
                create={() => openEditor()}
                canCreate={!cannotEdit && !missingSite}
                busy={cannotEdit}
                resetPassword={passwordAdmin ? (m) => openAccount("reset", m) : null}
                disableMember={superAdmin ? (m) => save(disablePayload(m), null, m) : null}
                deleteMember={superAdmin ? (m) => openAccount("deleteMember", m) : null}
              />
            )}
            {(page === "bookings" || page === "review") && (
              <Bookings key={page} data={data} filters={filters} onFilters={setFilters}
                now={now} reviewOnly={page === "review"}
                review={superAdmin ? openReview : null} busy={cannotEdit} />
            )}
            {superAdmin && (
              <div hidden={page !== "permissions"}>
                <MenuPermissions data={data} busy={cannotEdit} onSave={saveMenus} />
              </div>
            )}
            {page === "audit" && <Audit data={data} filters={filters} onFilters={setFilters} menuTitles={menuTitles} />}
          </main>
        </div>
      )}
      {deletingMember && superAdmin ? (
        <DeleteMemberDialog
          account={account}
          data={data}
          busy={busy}
          error={formError?.message}
          save={save}
          close={closeAccount}
        />
      ) : account && superAdmin && (
        <AccountDialog
          account={account}
          data={data}
          busy={busy}
          error={formError?.message}
          save={save}
          close={closeAccount}
        />
      )}
      {review && superAdmin && (
        <BookingDetail
          delegated
          booking={review}
          now={now}
          data={data}
          close={() => setReview(null)}
          changed={() => finishReview()}
          refresh={finishReview}
        />
      )}
      {editor && canView(editor.type) && !accessLost && !checkingAccess && (
        <AdminEditor
          key={editor.type + "/" + editor.id + "/" + editor.revision}
          type={editor.type}
          editor={editor}
          data={data}
          busy={busy}
          busyLabel={busyLabel}
          error={formError}
          save={save}
          clearError={() => setFormError(null)}
          reload={() => refresh(true)}
          checkSaved={checkSaved}
          close={closeEditor}
        />
      )}
    </div>
  );
}
