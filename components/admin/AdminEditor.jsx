"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Modal } from "../shared";
import {
  adminDraftKey,
  buildAdminPayload,
  createAdminDraft,
  validateAdminDraft,
} from "./admin-model.mjs";

const entities = {
  sites: { label: "地点", name: "地点名称" },
  rooms: { label: "会议室", name: "会议室名称" },
  members: { label: "成员", name: "成员姓名" },
};
const fieldOrder = {
  sites: ["name"],
  members: ["name", "id", "active"],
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
  close,
  save,
  reload,
  checkSaved,
}) {
  const { record } = editor;
  const entity = entities[type];
  const title = (record ? "编辑" : "新增") + entity.label;
  const formId = useId();
  const [initialDraft] = useState(() => {
    const initial = createAdminDraft(type, record, data);
    if (type === "rooms" && !record && editor.defaultSiteId)
      initial.siteId = editor.defaultSiteId;
    return initial;
  });
  const [draft, setDraft] = useState(initialDraft);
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
  function askConfirmation(kind) {
    confirmOrigin.current = document.activeElement;
    setConfirmation(kind);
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
  function confirmAction() {
    const action = confirmation;
    setConfirmation(null);
    if (action === "reload") reload();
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
    save(buildAdminPayload(type, editor, effectiveDraft));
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

  return (
    <Modal
      title={title}
      className={`adm-editor adm-editor-${type}`}
      initialFocus='[name="name"]'
      returnFocus
      loopFocus
      close={requestClose}
      busy={busy}
    >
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
              <p className="adm-field-hint">用于关联登录账号，创建后不可修改。</p>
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
                <option value="false">{type === "rooms" ? "暂停预约" : "已停用"}</option>
              </select>
              {fieldError("active")}
              {type === "rooms" && !draft.active && (
                <p className="adm-field-hint">暂停后不接受新预约。</p>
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
            <div className="adm-confirmation" role="group" aria-label={confirmation === "reload" ? "确认载入最新资料" : "确认放弃修改"}>
              <p role="status">{confirmation === "reload"
                ? "载入最新资料会覆盖当前修改。"
                : error?.unknown
                  ? "保存请求可能已生效，关闭后请刷新列表核对。"
                  : "有未保存的修改。"}</p>
              <div className="adm-editor-actions">
                <button type="button" ref={continueButton} onClick={continueEditing} disabled={busy}>继续编辑</button>
                <button type="button" onClick={confirmAction} disabled={busy}>
                  {confirmation === "reload" ? "覆盖当前修改" : "放弃修改"}
                </button>
              </div>
            </div>
          ) : (
            <div className="adm-editor-actions">
              <button type="button" onClick={requestClose} disabled={busy}>取消</button>
              <button type="submit" className="primary" disabled={fieldsLocked}>
                {busy ? busyLabel : "保存"}
              </button>
            </div>
          )}
        </footer>
      </form>
    </Modal>
  );
}
