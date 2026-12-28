"use client";
import { useState } from "react";
import Button from "@douyinfe/semi-ui/lib/es/button";
import { Form } from "@douyinfe/semi-ui/lib/es/form";
import Modal from "@douyinfe/semi-ui/lib/es/modal";
import Radio from "@douyinfe/semi-ui/lib/es/radio";
import { Problem } from "../shared";

const titles = {
  grant: "新增管理员",
  reset: "重置密码",
  change: "修改我的密码",
};
const confirmText = {
  grant: "确认授权",
  create: "确认新增",
  reset: "确认重置",
  change: "确认修改",
};

function accountLabel(member) {
  return [member.name, member.email, member.id].filter(Boolean).join(" · ");
}

export default function AccountDialog({ account, data, busy, error, save, close, clearError }) {
  const [action, setAction] = useState(account.action);
  const [validation, setValidation] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const candidates = data.members.filter((m) => m.canGrant);
  const selected = candidates.find((m) => m.id === selectedId);
  const member = account.member;
  const adding = account.action === "grant";
  const grant = action === "grant";

  function submit(values) {
    if (busy) return;
    setValidation("");
    if (grant) {
      const target = candidates.find((m) => m.id === values.id);
      if (!target) return setValidation("请选择要授权的成员。");
      return save(
        { action, id: target.id, email: target.email ?? null },
        "已将「" + target.name + "」设为场地管理员。",
      );
    }
    const { currentPassword, password, confirmPassword } = values;
    if (action === "change" && !currentPassword)
      return setValidation("请输入当前密码。");
    if (!password?.trim() || [...password].length < 12 ||
        new TextEncoder().encode(password).length > 72)
      return setValidation("密码至少 12 个字符，最多 72 字节，不能全为空白。");
    if (password !== confirmPassword) return setValidation("两次输入的密码不一致。");
    if (action === "change") {
      if (password === currentPassword) return setValidation("新密码不能与当前密码相同。");
      return save({ action, currentPassword, password });
    }
    if (action === "create") {
      const name = values.name?.trim();
      const email = values.email?.trim();
      if (!name || !email) return setValidation("请填写姓名与登录邮箱。");
      return save({ action, name, email, password }, "已为「" + name + "」创建场地管理员账号。");
    }
    return save(
      { action, id: member.id, email: member.email, password },
      "已重置「" + member.name + "」的密码，请通知对方重新登录。",
    );
  }

  return (
    <Modal
      visible
      centered
      title={titles[account.action]}
      onCancel={() => { if (!busy) close(); }}
      maskClosable={false}
      closable={!busy}
      footer={null}
      style={{ maxWidth: "94vw" }}
      bodyStyle={{ maxHeight: "72dvh", overflowY: "auto" }}
    >
      <div className="adm-account">
        {adding ? (
          <>
            <p>场地管理员可以管理地点、会议室和成员。只有被指定为会议室负责人后，才能审批该房间的预约。</p>
            {data.passwordMode && (
              <Radio.Group
                type="button"
                aria-label="新增方式"
                value={action}
                disabled={busy}
                onChange={(event) => {
                  setValidation("");
                  setSelectedId(null);
                  clearError();
                  setAction(event.target.value);
                }}
              >
                <Radio value="grant">授权已有成员</Radio>
                <Radio value="create">新建邮箱账号</Radio>
              </Radio.Group>
            )}
          </>
        ) : (
          <>
            <p className="adm-account-id">{accountLabel(member)}</p>
            <p>{action === "reset"
              ? "重置后，该成员需要用新密码重新登录。"
              : "修改后，请使用新密码重新登录。"}</p>
          </>
        )}
        <Form key={action} onSubmit={submit} disabled={busy}>
          {grant ? (
            candidates.length ? (
              <Form.Select
                field="id"
                label="选择成员"
                filter
                optionList={candidates.map((m) => ({ value: m.id, label: accountLabel(m) }))}
                placeholder={data.passwordMode ? "搜索姓名、成员标识或邮箱" : "搜索姓名或成员标识"}
                onChange={setSelectedId}
                extraText={selected ? accountLabel(selected) : undefined}
                style={{ width: "100%" }}
              />
            ) : (
              <p className="context">
                {data.passwordMode
                  ? "暂无可授权的成员。请先核对邮箱绑定，或新建邮箱账号。"
                  : "暂无可授权的成员。请先启用成员并绑定本企业的企微账号。"}
              </p>
            )
          ) : (
            <>
              {action === "create" && (
                <>
                  <p className="warning">创建后可直接使用邮箱和初始密码登录，请先核对邮箱归属。</p>
                  <Form.Input field="name" name="name" label="成员姓名" autoComplete="off" maxLength={128} />
                  <Form.Input field="email" name="email" label="登录邮箱" type="email" autoComplete="off" maxLength={320} />
                </>
              )}
              {action === "change" && (
                <Form.Input field="currentPassword" name="currentPassword" label="当前密码"
                  mode="password" autoComplete="current-password" />
              )}
              <Form.Input field="password" name="password" mode="password" autoComplete="new-password"
                label={action === "create" ? "初始密码" : "新密码"}
                extraText="至少 12 个字符，最多 72 字节。" />
              <Form.Input field="confirmPassword" name="confirmPassword" mode="password"
                autoComplete="new-password" label="确认密码" />
            </>
          )}
          <Problem message={validation || error} />
          <div className="actions">
            <Button type="tertiary" disabled={busy} onClick={close}>取消</Button>
            <Button theme="solid" htmlType="submit" loading={busy} disabled={busy || (grant && !candidates.length)}>
              {confirmText[action]}
            </Button>
          </div>
        </Form>
      </div>
    </Modal>
  );
}
