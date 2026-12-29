"use client";
import dynamic from "next/dynamic";
import { useId, useRef } from "react";
import Radio from "@douyinfe/semi-ui/lib/es/radio";
import Select from "@douyinfe/semi-ui/lib/es/select";
import "./member-creation.css";

const AccountForm = dynamic(() => import("./AccountDialog").then((m) => m.AccountForm), { ssr: false });
const memberTypes = [
  { value: "member", label: "普通成员" },
  { value: "admin", label: "场地管理员" },
];

export default function MemberCreation({ data, mode, onChange, disabled, busy, error, save, close, children }) {
  const labelId = useId();
  const container = useRef(null);
  // Native modal dialogs make portals mounted outside the dialog inert.
  const getPopupContainer = () => container.current;
  const admin = mode === "create" || mode === "grant";
  const newAccount = admin ? "create" : "createMember";

  function selectType(value) {
    if (disabled) return;
    if (value === "admin") onChange(data.passwordMode ? "create" : "grant");
    else onChange(data.passwordMode ? "createMember" : "register");
  }

  return (
    <div className="adm-member-creation" ref={container}>
      <div className="adm-member-options">
        <span id={labelId}>成员类型</span>
        <Select
          aria-labelledby={labelId}
          optionList={memberTypes}
          value={admin ? "admin" : "member"}
          disabled={disabled}
          getPopupContainer={getPopupContainer}
          onChange={selectType}
        />
        {data.passwordMode && (
          <Radio.Group
            type="button"
            aria-label="新增方式"
            value={mode}
            disabled={disabled}
            onChange={(event) => { if (!disabled) onChange(event.target.value); }}
          >
            <Radio value={newAccount}>新建邮箱账号</Radio>
            {admin
              ? <Radio value="grant">授权已有成员</Radio>
              : <Radio value="register">登记已有账号</Radio>}
          </Radio.Group>
        )}
      </div>
      {mode === "register" ? children : (
        <div className="adm-account adm-editor-body">
          {admin && <p>场地管理员默认可查看管理总览和全站预约，其他菜单可在「菜单权限」中配置。</p>}
          <AccountForm
            key={mode === "grant" ? "grant" : "new"}
            action={mode}
            data={data}
            getPopupContainer={getPopupContainer}
            busy={busy}
            error={error}
            save={save}
            close={close}
          />
        </div>
      )}
    </div>
  );
}
