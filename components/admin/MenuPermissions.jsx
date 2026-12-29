"use client";
import { useEffect, useId, useState } from "react";
import Button from "@douyinfe/semi-ui/lib/es/button";
import Checkbox from "@douyinfe/semi-ui/lib/es/checkbox";
import Select from "@douyinfe/semi-ui/lib/es/select";
import Tree from "@douyinfe/semi-ui/lib/es/tree";
import { ChevronDown, ChevronRight } from "lucide-react";
import "./menu-permissions.css";

// Keep the API's menu order independent of the presentation groups.
const menus = {
  overview: { label: "管理总览", detail: "查看已授权范围内的概况" },
  sites: { label: "办公地点", detail: "新增和维护办公地点" },
  rooms: { label: "会议室", detail: "管理会议室及其负责人" },
  members: { label: "企业成员", detail: "登记和维护企业成员" },
  bookings: { label: "全站预约", detail: "查看和筛选全站预约" },
  audit: { label: "操作记录", detail: "查看管理操作与变更记录" },
};
const allKeys = Object.keys(menus);

function menuGroup(key, label, ...items) {
  return { key, label, children: items.map((id) => ({ key: id, ...menus[id] })) };
}

const menuTree = [
  menuGroup("activity", "总览与预约", "overview", "bookings"),
  menuGroup("venues", "场地管理", "sites", "rooms"),
  menuGroup("people", "成员与审计", "members", "audit"),
];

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
          <>
            <AdminSelector admins={admins} onSelect={setSelectedId} disabled={busy}>
              <p>选择管理员后，可查看和调整其菜单权限。</p>
            </AdminSelector>
            <div className="adm-perm-body">
              <PermissionTree />
            </div>
          </>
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

function PermissionTree({ keys = [], readOnly = true, onChange }) {
  function renderNode({ data, level, checkStatus, expandStatus, onExpand, onCheck }) {
    const { checked, halfChecked } = checkStatus;
    const { expanded } = expandStatus;
    const branch = Boolean(data.children?.length);
    const Chevron = expanded ? ChevronDown : ChevronRight;
    const count = branch && data.children.filter((item) => keys.includes(item.key)).length;
    const summary = branch && onChange ? (
      <>
        <span aria-hidden="true">{count} / {data.children.length}</span>
        <span className="sr-only">
          {halfChecked && "部分选中，"}已选 {count} 项，共 {data.children.length} 项
        </span>
      </>
    ) : null;
    return (
      <div
        className={branch ? "adm-perm-branch" : "adm-perm-leaf"}
        role="treeitem"
        aria-label={data.label}
        aria-level={level + 1}
        aria-expanded={branch ? expanded : undefined}
        aria-checked={halfChecked ? "mixed" : Boolean(checked)}
      >
        {branch && (
          <Button
            theme="borderless"
            type="tertiary"
            icon={<Chevron size={16} aria-hidden="true" />}
            aria-expanded={expanded}
            aria-label={`${expanded ? "收起" : "展开"}${data.label}`}
            onClick={onExpand}
          />
        )}
        <Checkbox
          aria-label={data.label}
          checked={checked}
          indeterminate={halfChecked}
          disabled={readOnly}
          onChange={onCheck}
          extra={branch ? summary : data.detail}
        >
          {data.label}
        </Checkbox>
      </div>
    );
  }

  return (
    <>
      <div className="adm-perm-heading">
        <h2>可用菜单</h2>
        <span aria-live="polite">{onChange ? `已选 ${keys.length} / ${allKeys.length}` : "仅预览"}</span>
        <Button theme="borderless" disabled={readOnly || keys.length === allKeys.length}
          onClick={() => onChange(allKeys)}>全选</Button>
        <Button theme="borderless" disabled={readOnly || !keys.length}
          onClick={() => onChange([])}>清空</Button>
      </div>
      <div className="adm-perm-tree" role="group" aria-label="可用菜单">
        <Tree
          aria-label="管理员菜单权限树"
          multiple
          leafOnly
          defaultExpandAll
          motion={false}
          treeData={menuTree}
          value={keys}
          disabled={readOnly}
          onChange={onChange}
          renderFullLabel={renderNode}
        />
      </div>
      <p>预约审批由会议室负责人处理。勾选菜单不会授予代审权限，也不能审批自己的预约。</p>
    </>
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
        <PermissionTree keys={keys} readOnly={readOnly} onChange={update} />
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
