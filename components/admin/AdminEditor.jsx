"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Modal } from "../shared";
import MemberCreation from "./MemberCreation";
import {
  adminDraftKey,
  buildAdminPayload,
  canDisableMember,
  createAdminDraft,
  disablePayload,
  validateAdminDraft,
} from "./admin-model.mjs";

const entities = {
  sites: { label: "地点", name: "地点名称" },
  rooms: { label: "会议室", name: "会议室名称" },
  members: { label: "成员", name: "成员姓名" },
};
const fieldOrder = {
  sites: ["name"],
  members: ["name", "id", "active", "replacementId"],
  rooms: ["name", "siteId", "location", "capacity", "equipment", "managerIds", "active"],
};

function includePendingEquipment(draft, pending) {
  const item = pending.trim();
  return item && !draft.equipment.includes(item)
    ? { ...draft, equipment: [...draft.equipment, item] }
    : draft;
}

export default function AdminEditor({
  type,
  editor,
  data,
  busy,
  busyLabel = "保存中…",
  error,
  clearError,
  close,
  save,
  reload,
  checkSaved,
}) {
  const { record } = editor;
  const entity = entities[type];
  const title = (record ? "编辑" : "新增") + entity.label;
  const addingMember = type === "members" && !record && data.user.isSuperAdmin;
  const [mode, setMode] = useState(data.passwordMode ? "createMember" : "register");
  const accountForm = addingMember && mode !== "register";
  const formId = useId();
  const [initialDraft] = useState(() => {
    const initial = createAdminDraft(type, record, data);
    if (type === "rooms" && !record && editor.defaultSiteId)
      initial.siteId = editor.defaultSiteId;
    if (type === "members" && editor.replacementIds) initial.active = false;
    return initial;
  });
  const [draft, setDraft] = useState(initialDraft);
  const [replacementId, setReplacementId] = useState("");
  const [equipmentInput, setEquipmentInput] = useState("");
  const [managerSearch, setManagerSearch] = useState("");
  const [validation, setValidation] = useState({});
  const [dismissedError, setDismissedError] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const fields = useRef({});
  const feedback = useRef(null);
  const continueButton = useRef(null);
  const confirmOrigin = useRef(null);
  const composing = useRef(false);
  const activeError = error !== dismissedError ? error : null;
  const fieldsLocked = Boolean(busy || error?.unknown);
  const effectiveDraft = type === "rooms"
    ? includePendingEquipment(draft, equipmentInput)
    : draft;
  const dirty = adminDraftKey(type, effectiveDraft) !== adminDraftKey(type, initialDraft);
  const fieldErrors = { ...validation };
  if (activeError?.field && activeError.field !== "_form")
    fieldErrors[activeError.field] ||= activeError.message;
  const fieldErrorCount = Object.entries(fieldErrors)
    .filter(([field, reason]) => field !== "_form" && reason).length;
  const formMessage = validation._form || (
    activeError && (!activeError.field || activeError.field === "_form" || activeError.unknown || activeError.canReload)
      ? activeError.message
      : ""
  );
  const message = formMessage || (fieldErrorCount
    ? `有 ${fieldErrorCount} 项内容需要完善。`
    : activeError?.message || "");
  const members = data.members || [];
  const activeMembers = members.filter((member) => member.active);
  const disabling = type === "members" && !draft.active && canDisableMember(data.user, record);
  const needsReplacement = disabling && Array.isArray(editor.replacementIds);
  const replacements = needsReplacement ? activeMembers.filter((m) =>
    m.id !== record.id && m.id !== data.user.id && editor.replacementIds.includes(m.id)) : [];
  const nameCounts = new Map();
  for (const member of members)
    nameCounts.set(member.name, (nameCounts.get(member.name) || 0) + 1);
  const query = managerSearch.trim().toLocaleLowerCase();
  const visibleManagers = activeMembers.filter((member) =>
    `${member.name} ${member.id}`.toLocaleLowerCase().includes(query),
  );

  function focusField(field) {
    const node = fields.current[field] || feedback.current;
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "nearest" });
  }
  useEffect(() => {
    if (error && !busy)
      focusField(error.unknown ? "_form" : error.field);
  }, [error, busy]);
  useEffect(() => {
    setReplacementId("");
    if (needsReplacement) focusField("replacementId");
  }, [needsReplacement, editor.replacementIds]);
  useEffect(() => {
    if (confirmation) continueButton.current?.focus({ preventScroll: true });
  }, [confirmation]);
  useEffect(() => {
    if (!dirty && !busy && !error?.unknown) return;
    function protectDraft(event) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", protectDraft);
    return () => window.removeEventListener("beforeunload", protectDraft);
  }, [dirty, busy, error?.unknown]);

  function clearFieldError(field) {
    setValidation((previous) => {
      if (!previous[field]) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
    if (error?.field === field && !error.canReload && !error.unknown)
      setDismissedError(error);
  }
  function update(field, value) {
    setDraft((previous) => ({ ...previous, [field]: value }));
    if (field === "active") {
      setReplacementId("");
      clearFieldError("replacementId");
    }
    clearFieldError(field);
    setConfirmation(null);
  }
  function fieldProps(field) {
    return {
      id: `${formId}-${field}`,
      name: field,
      ref: (node) => { fields.current[field] = node; },
      "aria-invalid": fieldErrors[field] ? true : undefined,
      "aria-describedby": fieldErrors[field] ? `${formId}-${field}-error` : undefined,
    };
  }
  function fieldError(field) {
    return fieldErrors[field] ? (
      <p className="adm-field-error" id={`${formId}-${field}-error`}>
        {fieldErrors[field]}
      </p>
    ) : null;
  }
  function askConfirmation(kind, nextMode) {
    confirmOrigin.current = document.activeElement;
    setConfirmation({ kind, nextMode });
  }
  function continueEditing() {
    setConfirmation(null);
    const origin = confirmOrigin.current;
    requestAnimationFrame(() => {
      const name = fields.current.name;
      const dialog = name?.closest("dialog");
      const target = origin?.isConnected && dialog?.contains(origin) && !origin.matches(":disabled")
        ? origin
        : name && !name.matches(":disabled")
          ? name
          : feedback.current?.querySelector("button:not(:disabled)") ||
            dialog?.querySelector(".sheet-head button:not(:disabled)");
      target?.focus();
    });
  }
  function requestClose() {
    if (busy) return;
    if (confirmation) return continueEditing();
    if (dirty || error?.unknown) askConfirmation("close");
    else close();
  }
  function requestReload() {
    if (busy) return;
    if (dirty) askConfirmation("reload");
    else reload();
  }
  function changeMode(next) {
    if (mode === "register") {
      setDraft(initialDraft);
      setValidation({});
      setDismissedError(null);
    }
    clearError();
    setMode(next);
  }
  function requestMode(next) {
    if (fieldsLocked || confirmation || next === mode) return;
    if (mode === "register" && dirty) askConfirmation("switch", next);
    else changeMode(next);
  }
  function confirmAction() {
    const { kind, nextMode } = confirmation;
    if (busy || (kind === "switch" && fieldsLocked)) return;
    setConfirmation(null);
    if (kind === "switch") changeMode(nextMode);
    else if (kind === "reload") reload();
    else close();
  }
  function addEquipment() {
    if (fieldsLocked || composing.current) return;
    const next = includePendingEquipment(draft, equipmentInput);
    const equipmentError = validateAdminDraft(type, next, data, record).equipment;
    if (equipmentError) {
      setValidation((previous) => ({ ...previous, equipment: equipmentError }));
    } else {
      update("equipment", next.equipment);
      setEquipmentInput("");
    }
    focusField("equipment");
  }
  function toggleManager(id, checked) {
    update("managerIds", checked
      ? [...new Set([...draft.managerIds, id])]
      : draft.managerIds.filter((value) => value !== id));
  }
  function submit(event) {
    event.preventDefault();
    if (fieldsLocked || composing.current || confirmation) return;
    const errors = validateAdminDraft(type, effectiveDraft, data, record);
    if (needsReplacement && !replacements.some((m) => m.id === replacementId))
      errors.replacementId = "请选择接替负责人。";
    setValidation(errors);
    if (Object.keys(errors).length) {
      // Defer focus until the invalid fields' descriptions have rendered.
      requestAnimationFrame(() =>
        focusField(fieldOrder[type].find((field) => errors[field]) || "_form"),
      );
      return;
    }
    if (type === "rooms") {
      setDraft(effectiveDraft);
      setEquipmentInput("");
    }
    setDismissedError(error);
    save(disabling
      ? disablePayload(record, effectiveDraft.name, needsReplacement ? replacementId : null)
      : buildAdminPayload(type, editor, effectiveDraft));
  }

  const nameField = (
    <div className="adm-field">
      <label htmlFor={`${formId}-name`}>{entity.name}</label>
      <input
        {...fieldProps("name")}
        value={draft.name}
        onChange={(event) => update("name", event.target.value)}
        required
        autoComplete="off"
      />
      {fieldError("name")}
    </div>
  );

  const catalogForm = (
      <form className="entry adm-form" onSubmit={submit} noValidate aria-busy={busy || undefined}>
        <div className="adm-editor-body">
          <fieldset className="adm-editor-fields" disabled={fieldsLocked} aria-label={`${title}资料`}>
          {type === "rooms" ? (
            <>
              <section className="adm-form-section" aria-labelledby={`${formId}-basic`}>
                <h3 id={`${formId}-basic`}>基本信息</h3>
                {nameField}
                <div className="adm-location-row">
                  <div className="adm-field">
                    <label htmlFor={`${formId}-siteId`}>所属地点</label>
                    <select
                      {...fieldProps("siteId")}
                      value={draft.siteId}
                      onChange={(event) => update("siteId", event.target.value)}
                      required
                    >
                      <option value="" disabled>请选择地点</option>
                      {data.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
                    </select>
                    {fieldError("siteId")}
                  </div>
                  <div className="adm-field">
                    <label htmlFor={`${formId}-location`}>具体位置</label>
                    <input
                      {...fieldProps("location")}
                      value={draft.location}
                      onChange={(event) => update("location", event.target.value)}
                      required
                      placeholder="如 A 座 3 层东侧"
                      autoComplete="off"
                    />
                    {fieldError("location")}
                  </div>
                </div>
                <div className="adm-field adm-capacity-field">
                  <label htmlFor={`${formId}-capacity`}>座位容量</label>
                  <div className="adm-input-unit">
                    <input
                      {...fieldProps("capacity")}
                      value={draft.capacity}
                      onChange={(event) => update("capacity", event.target.value)}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={999999999}
                      step={1}
                      required
                    />
                    <span aria-hidden="true">人</span>
                  </div>
                  {fieldError("capacity")}
                </div>
              </section>
              <section className="adm-form-section" aria-labelledby={`${formId}-equipment-label`}>
                <div className="adm-label-row">
                  <label id={`${formId}-equipment-label`} htmlFor={`${formId}-equipment`}>配备设备</label>
                  <span>选填</span>
                </div>
                {draft.equipment.length > 0 && (
                  <ul className="adm-tokens" aria-label="已添加设备">
                    {draft.equipment.map((item) => (
                      <li key={item}>
                        <span>{item}</span>
                        <button
                          type="button"
                          aria-label={`移除设备${item}`}
                          onClick={() => update("equipment", draft.equipment.filter((value) => value !== item))}
                        ><X size={14} aria-hidden="true" /></button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="adm-equipment-entry">
                  <input
                    {...fieldProps("equipment")}
                    value={equipmentInput}
                    onChange={(event) => {
                      setEquipmentInput(event.target.value);
                      clearFieldError("equipment");
                      setConfirmation(null);
                    }}
                    onCompositionStart={() => { composing.current = true; }}
                    onCompositionEnd={() => { composing.current = false; }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !composing.current &&
                        !event.nativeEvent.isComposing && event.keyCode !== 229) {
                        event.preventDefault();
                        addEquipment();
                      }
                    }}
                    placeholder="输入一项设备，按 Enter 添加"
                    autoComplete="off"
                  />
                  <button type="button" onClick={addEquipment} disabled={!equipmentInput.trim()}>
                    添加设备
                  </button>
                </div>
                {fieldError("equipment")}
              </section>
              <fieldset className="adm-manager-group">
                <legend>房间负责人</legend>
                <div className="adm-manager-heading">
                  <span className="adm-selected-count" aria-live="polite">已选 {draft.managerIds.length} 人</span>
                </div>
                {draft.managerIds.length > 0 && (
                  <ul className="adm-tokens adm-manager-tokens" aria-label="已选负责人">
                    {draft.managerIds.map((id) => {
                      const member = members.find((item) => item.id === id) || { id, name: id };
                      return (
                        <li key={id}>
                          <span>{member.name}{nameCounts.get(member.name) > 1 && <small>{id}</small>}</span>
                          <button
                            type="button"
                            aria-label={`移除负责人${member.name}（${id}）`}
                            onClick={() => toggleManager(id, false)}
                          ><X size={14} aria-hidden="true" /></button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <div className="adm-manager-search">
                  <Search size={16} aria-hidden="true" />
                  <input
                    {...fieldProps("managerIds")}
                    name="managerSearch"
                    aria-label="搜索负责人"
                    aria-controls={`${formId}-manager-options`}
                    type="search"
                    value={managerSearch}
                    onChange={(event) => setManagerSearch(event.target.value)}
                    placeholder="搜索姓名或成员标识"
                    autoComplete="off"
                  />
                </div>
                <div className="adm-manager-options" id={`${formId}-manager-options`}>
                  {visibleManagers.map((member) => {
                    const duplicateName = nameCounts.get(member.name) > 1;
                    return (
                      <label key={member.id} className="adm-manager-option">
                        <input
                          name="managerIds"
                          type="checkbox"
                          value={member.id}
                          aria-label={duplicateName ? `${member.name}（${member.id}）` : member.name}
                          checked={draft.managerIds.includes(member.id)}
                          onChange={(event) => toggleManager(member.id, event.target.checked)}
                        />
                        <span title={member.id}>{member.name}{duplicateName && <small>{member.id}</small>}</span>
                      </label>
                    );
                  })}
                  {!visibleManagers.length && (
                    <p className="adm-choice-empty">
                      {activeMembers.length ? "没有匹配的成员" : "暂无启用成员，可先保存为暂停预约。"}
                    </p>
                  )}
                </div>
                {fieldError("managerIds")}
              </fieldset>
            </>
          ) : nameField}
          {type === "members" && (
            <div className="adm-field">
              <label htmlFor={`${formId}-id`}>成员标识</label>
              <input
                {...fieldProps("id")}
                value={draft.id}
                onChange={(event) => update("id", event.target.value)}
                readOnly={Boolean(record)}
                required
                autoComplete="off"
                spellCheck={false}
              />
              {fieldError("id")}
              <p className="adm-field-hint">{!record && data.passwordMode
                ? "请填写已有邮箱账号的 Auth UUID。此操作仅登记成员，保留原密码。" +
                  (addingMember ? "" : "新建登录账号请联系超级管理员。")
                : "用于关联登录账号，创建后不可修改。"}</p>
              <details className="adm-account-help">
                <summary>账号标识说明</summary>
                <p>此处仅登记成员，不会创建登录账号。邮箱登录使用账号对应的 Auth UUID。已有成员接入企业微信时，由管理员将企业 UserID 绑定到原成员标识，保留预约和角色。</p>
              </details>
            </div>
          )}
          {type !== "sites" && (
            <div className={`adm-field ${type === "rooms" ? "adm-form-section adm-status-field" : ""}`}>
              <label htmlFor={`${formId}-active`}>{type === "rooms" ? "开放状态" : "成员状态"}</label>
              <select
                {...fieldProps("active")}
                value={String(draft.active)}
                onChange={(event) => update("active", event.target.value === "true")}
              >
                <option value="true">{type === "rooms" ? "开放预约" : "已启用"}</option>
                <option value="false" disabled={type === "members" && record?.active && (
                  record.id === data.user?.id || record.isSuperAdmin || (record.isAdmin && !data.user?.isSuperAdmin)
                )}>{type === "rooms" ? "暂停预约" : "已停用"}</option>
              </select>
              {fieldError("active")}
              {type === "rooms" && !draft.active && (
                <p className="adm-field-hint">暂停后不接受新预约。</p>
              )}
              {disabling && (
                <p className="adm-field-hint">
                  停用后无法登录，{record.isAdmin && "管理员权限将撤销，"}已有预约和附件保留。
                  {data.rooms?.some((room) => room.managerIds?.includes(record.id)) &&
                    "系统将交接会议室，缺少负责人的房间由您接管。"}
                </p>
              )}
              {type === "members" && record?.active === false && draft.active && !record.isAdmin && (
                <p className="adm-field-hint">启用后为普通成员，管理员权限需另行授予。</p>
              )}
            </div>
          )}
          {needsReplacement && (
            <div className="adm-field">
              <label htmlFor={`${formId}-replacementId`}>选择接替负责人</label>
              <p className="adm-field-hint">您有待审预约，需再指定一位负责人处理您的申请。</p>
              <select {...fieldProps("replacementId")} value={replacementId}
                onChange={(event) => {
                  setReplacementId(event.target.value);
                  clearFieldError("replacementId");
                }}>
                <option value="" disabled>请选择接替负责人</option>
                {replacements.map((m) => <option key={m.id} value={m.id}>{m.name} · {m.id}</option>)}
              </select>
              {fieldError("replacementId")}
              {!replacements.length && (
                <p role="alert" className="adm-field-error">暂无可接替的成员，请先为其他已启用成员配置登录身份。</p>
              )}
            </div>
          )}
          </fieldset>
        </div>
        <footer className="adm-editor-footer">
          {message && (
            <div className="adm-form-feedback" ref={feedback} tabIndex={-1}>
              <p className="adm-field-error" role="alert">{message}</p>
              {!confirmation && activeError?.canReload && (
                <button type="button" disabled={busy} onClick={requestReload}>载入最新资料</button>
              )}
              {!confirmation && error?.unknown && checkSaved && (
                <button type="button" disabled={busy} onClick={checkSaved}>核对保存结果</button>
              )}
            </div>
          )}
          {confirmation ? (
            <div className="adm-confirmation" role="group" aria-label={confirmation.kind === "reload" ? "确认载入最新资料" : "确认放弃修改"}>
              <p role="status">{confirmation.kind === "reload"
                ? "载入最新资料会覆盖当前修改。"
                : confirmation.kind === "switch"
                  ? "切换后将放弃未保存的成员登记资料。"
                  : error?.unknown
                    ? "保存请求可能已生效，关闭后请刷新列表核对。"
                    : "有未保存的修改。"}</p>
              <div className="adm-editor-actions">
                <button type="button" ref={continueButton} onClick={continueEditing} disabled={busy}>继续编辑</button>
                <button type="button" onClick={confirmAction} disabled={busy}>
                  {confirmation.kind === "reload" ? "覆盖当前修改" : "放弃修改"}
                </button>
              </div>
            </div>
          ) : (
            <div className="adm-editor-actions">
              <button type="button" onClick={requestClose} disabled={busy}>取消</button>
              <button type="submit" className="primary" disabled={fieldsLocked || (needsReplacement && !replacements.length)}>
                {busy ? busyLabel : "保存"}
              </button>
            </div>
          )}
        </footer>
      </form>
  );

  return (
    <Modal
      title={title}
      className={`adm-editor adm-editor-${type}`}
      initialFocus='[name="name"]'
      returnFocus
      loopFocus
      close={accountForm ? close : requestClose}
      busy={busy}
    >
      {addingMember ? (
        <MemberCreation
          data={data}
          mode={mode}
          onChange={requestMode}
          disabled={fieldsLocked || Boolean(confirmation)}
          busy={busy}
          error={error?.message}
          save={save}
          close={close}
        >
          {catalogForm}
        </MemberCreation>
      ) : catalogForm}
    </Modal>
  );
}
