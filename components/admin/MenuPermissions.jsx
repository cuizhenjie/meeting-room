"use client";
import { useEffect, useId, useState } from "react";
import Button from "@douyinfe/semi-ui/lib/es/button";
import Checkbox from "@douyinfe/semi-ui/lib/es/checkbox";
import Select from "@douyinfe/semi-ui/lib/es/select";
import "./menu-permissions.css";

const menus = [
  ["overview", "管理总览", "查看已授权范围内的概况"],
  ["sites", "办公地点", "新增和维护办公地点"],
  ["rooms", "会议室", "管理会议室及其负责人"],
  ["members", "企业成员", "登记和维护企业成员"],
  ["bookings", "全站预约", "查看和筛选全站预约"],
  ["audit", "操作记录", "查看管理操作与变更记录"],
];
const allKeys = menus.map(([key]) => key);

function accountLabel(member) {
  return [member.name, member.email || member.id, !member.active && "已停用"]
    .filter(Boolean).join(" · ");
}

export default function MenuPermissions({ data, busy, onSave }) {
  const admins = data.members.filter((m) => m.isAdmin && !m.isSuperAdmin && m.id !== data.user.id);
  const [selectedId, setSelectedId] = useState(undefined);
  const member = admins.find((m) => m.id === selectedId);
  // After a removal, require a new choice even if the same account later reappears.
  useEffect(() => {
    if (selectedId && !member) setSelectedId(null);
  }, [selectedId, member]);

  if (!data.user.isSuperAdmin) return null;
  if (!member) {
    return (
      <section className="adm-panel adm-permissions" aria-label="场地管理员菜单权限">
        {selectedId !== undefined && (
          <p className="adm-perm-warning" role="alert">
            原管理员已不在可配置列表中，未保存的修改已清除。请重新选择管理员。
          </p>
        )}
        {admins.length ? (
          <AdminSelector admins={admins} onSelect={setSelectedId} disabled={busy} />
        ) : (
          <p className="adm-empty">暂无可配置的场地管理员。请在「企业成员」中点击「新增成员」，选择「场地管理员」。</p>
        )}
      </section>
    );
  }

  return (
    <PermissionEditor key={member.id} member={member} admins={admins}
      onSelect={setSelectedId} busy={busy} onSave={onSave} />
  );
}

function AdminSelector({ admins, value, disabled, onSelect, children }) {
  const labelId = useId();
  return (
    <div className="adm-perm-account">
      <span id={labelId}>选择管理员</span>
      <Select
        aria-labelledby={labelId}
        dropdownClassName="adm-perm-options"
        filter
        placeholder="请选择场地管理员"
        value={value}
        disabled={disabled}
        onChange={(id) => { if (!disabled) onSelect(id); }}
        optionList={admins.map((m) => ({ value: m.id, label: accountLabel(m) }))}
      />
      {children}
    </div>
  );
}

function PermissionEditor({ member, admins, onSelect, busy, onSave }) {
  const [draft, setDraft] = useState(null);
  const [failure, setFailure] = useState(null);
  const [saving, setSaving] = useState(false);
  const [savedVersion, setSavedVersion] = useState(null);
  const ready = Array.isArray(member.menuKeys) && Number.isInteger(member.menuVersion) && member.menuVersion > 0;
  const keys = draft?.menuKeys ?? (ready ? member.menuKeys : []);
  const changed = draft && member.menuVersion !== draft.menuVersion;
  const locked = busy || saving;
  const readOnly = locked || !ready || !member.active || changed || failure?.status === 409;

  function reset() {
    setDraft(null);
    setFailure(null);
    setSavedVersion(null);
  }

  function update(next) {
    if (readOnly) return;
    const menuKeys = allKeys.filter((key) => next.includes(key));
    if (allKeys.every((key) => menuKeys.includes(key) === member.menuKeys.includes(key))) {
      reset();
      return;
    }
    // A dashboard refresh must never rebase an unsaved change onto a newer version.
    setDraft({ id: member.id, menuVersion: draft?.menuVersion ?? member.menuVersion, menuKeys });
    setFailure(null);
    setSavedVersion(null);
  }

  async function save() {
    if (!draft || readOnly) return;
    setSaving(true);
    setFailure(null);
    try {
      const result = await onSave(draft);
      setDraft(null);
      setSavedVersion(result?.menuVersion ?? draft.menuVersion + 1);
    } catch (error) {
      setFailure({ message: error?.message || "保存失败，请稍后重试。", status: error?.status });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="adm-panel adm-permissions" aria-label="场地管理员菜单权限">
      <AdminSelector admins={admins} value={member.id} onSelect={onSelect} disabled={locked || !!draft}>
        <p>{draft ? "请先保存或放弃修改，再切换管理员。" : "新管理员默认可查看管理总览和全站预约。"}</p>
      </AdminSelector>
      <div className="adm-perm-body">
        <div className="adm-perm-heading">
          <h2>可用菜单</h2>
          <span aria-live="polite">已选 {keys.length} / {menus.length}</span>
          <Button theme="borderless" disabled={readOnly || keys.length === menus.length}
            onClick={() => update(allKeys)}>全选</Button>
          <Button theme="borderless" disabled={readOnly || !keys.length}
            onClick={() => update([])}>清空</Button>
        </div>
        <div className="adm-perm-grid" role="group" aria-label="可用菜单">
          {menus.map(([key, title, detail]) => (
            <Checkbox
              key={key}
              checked={keys.includes(key)}
              disabled={readOnly}
              extra={detail}
              onChange={(event) => update(event.target.checked ? [...keys, key] : keys.filter((k) => k !== key))}
            >
              {title}
            </Checkbox>
          ))}
        </div>
        <p>预约审批由会议室负责人处理。勾选菜单不会授予代审权限，也不能审批自己的预约。</p>
        {!member.active ? (
          <p className="adm-perm-warning">该管理员已停用，启用后才能修改菜单权限。</p>
        ) : !ready ? (
          <p className="adm-perm-warning" role="alert">未读取到菜单权限，请刷新管理数据。</p>
        ) : !keys.length && (
          <p className="adm-perm-warning" role="status">
            {draft ? "保存后，该管理员将无法访问任何后台菜单。" : "该管理员目前无法访问任何后台菜单。"}
            场地管理员身份和原有的会议室负责人职责仍保留。
          </p>
        )}
        {(changed || failure) && !saving && (
          <p className="adm-perm-warning" role="alert">
            {changed ? "权限已更新。请放弃修改后，核对最新权限并重新选择。" : failure.message}
            {!changed && failure?.status === 409 && " 请刷新管理数据，再放弃修改并重新选择。"}
          </p>
        )}
      </div>
      <div className="adm-perm-actions">
        <span role="status">
          {draft ? `正在修改「${accountLabel(member)}」的权限` :
            ready && savedVersion === member.menuVersion && !busy ? "菜单权限已保存" : ""}
        </span>
        <Button type="tertiary" disabled={locked || !draft} onClick={reset}>放弃修改</Button>
        <Button theme="solid" loading={saving} disabled={readOnly || !draft} onClick={save}>保存权限</Button>
      </div>
    </section>
  );
}
