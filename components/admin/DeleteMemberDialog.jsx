"use client";
import { useState } from "react";
import Modal from "@douyinfe/semi-ui/lib/es/modal";
import Select from "@douyinfe/semi-ui/lib/es/select";
import { Problem } from "../shared";

const countFields = ["bookingCount", "attachmentCount", "bindingCount", "roomCount", "transferCount"];

function validPreview(preview) {
  const impact = preview?.impact;
  return /^[0-9a-f]{64}$/i.test(preview?.stamp) && impact &&
    countFields.every((key) => Number.isSafeInteger(impact[key]) && impact[key] >= 0) &&
    typeof impact.requiresReplacement === "boolean" && typeof impact.authRetained === "boolean" &&
    Array.isArray(impact.replacementIds) &&
    impact.replacementIds.every((id) => typeof id === "string" && id.trim().length > 0) &&
    (impact.requiresReplacement || impact.replacementIds.length === 0) &&
    (impact.email === null || typeof impact.email === "string");
}

export default function DeleteMemberDialog({ account, data, busy, error, save, close }) {
  const [replacementId, setReplacementId] = useState(null);
  const { member, preview } = account;
  const impact = validPreview(preview) ? preview.impact : null;
  const invalid = Object.hasOwn(account, "preview") && !impact;
  const eligible = new Set(impact?.replacementIds);
  const options = impact?.requiresReplacement
    ? data.members
        .filter((m) => eligible.has(m.id) && m.active && m.id !== member.id && m.id !== data.user.id)
        .map((m) => ({ value: m.id, label: m.name + " · " + m.id }))
    : [];
  const canDelete = impact && !busy && (!impact.requiresReplacement ||
    options.some((option) => option.value === replacementId));

  function confirm() {
    if (!canDelete) return;
    save({
      action: "deleteMember",
      id: member.id,
      version: member.version,
      confirmed: true,
      stamp: preview.stamp,
      replacementId: impact.requiresReplacement ? replacementId : null,
    }, "已删除成员「" + member.name + "」及关联数据。");
  }

  return (
    <Modal
      visible
      centered
      className="adm-delete-modal"
      title="删除成员"
      maskClosable={false}
      closable={!busy}
      onCancel={close}
      cancelText="取消"
      cancelButtonProps={{ disabled: busy }}
      okText="确认删除"
      okType="danger"
      onOk={confirm}
      confirmLoading={busy}
      okButtonProps={{ disabled: !canDelete }}
      style={{ maxWidth: "94vw" }}
      bodyStyle={{ maxHeight: "min(65dvh, calc(100dvh - 160px))", overflowY: "auto" }}
    >
      <div className="adm-account adm-delete">
        <p className="adm-account-id">{member.name} · {member.id}</p>
        {!impact && !invalid && !error && <p role="status">正在核对关联数据…</p>}
        {impact && (
          <>
            <p className="warning">将永久删除该成员，原成员编号无法复用。此操作不可撤销。</p>
            <ul>
              <li>删除该成员发起的 {impact.bookingCount} 条预约、{impact.attachmentCount} 个附件以及这些预约的审批记录和通知，释放占用时段。</li>
              {impact.email && <li>删除登录账号 {impact.email}。</li>}
              {impact.authRetained && <li>保留外部登录账号，移除其在本系统的访问权限。</li>}
              {impact.bindingCount > 0 && (
                <li>解除 {impact.bindingCount} 个企业微信绑定，保留企业微信账号。</li>
              )}
              {impact.roomCount > 0 && (
                <li>移除 {impact.roomCount} 间会议室的负责权限。{impact.transferCount > 0 &&
                  "其中 " + impact.transferCount + " 间将由您接管。"}</li>
              )}
            </ul>
            <p>所有会议室、其他人的预约和审批历史都会保留。</p>
            {impact.requiresReplacement && (
              <>
                <p>您有待审预约，不能审批自己的申请。请再指定一名负责人。</p>
                {options.length ? (
                  <Select
                    aria-label="选择接替负责人"
                    placeholder="选择接替负责人"
                    filter
                    disabled={busy}
                    optionList={options}
                    onChange={setReplacementId}
                    style={{ width: "100%" }}
                  />
                ) : (
                  <Problem message="暂无可接替的成员，请先为其他已启用的成员配置本系统可用的登录身份。" />
                )}
              </>
            )}
          </>
        )}
        <Problem message={invalid ? "关联数据不完整，请取消并刷新列表后重试。" : error} />
      </div>
    </Modal>
  );
}
