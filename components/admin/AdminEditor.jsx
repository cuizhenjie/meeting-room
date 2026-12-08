"use client";
import { useState } from "react";
import { Modal, Problem } from "../shared";

const entities = {
  sites: { label: "地点", action: "site.save" },
  rooms: { label: "会议室", action: "room.save" },
  members: { label: "成员", action: "member.save" },
};

export default function AdminEditor({
  type,
  editor,
  data,
  busy,
  error,
  close,
  save,
  reload,
}) {
  const { record } = editor;
  const entity = entities[type];
  const [validation, setValidation] = useState("");
  const title = (record ? "编辑" : "新增") + entity.label;
  function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const string = (name) => String(form.get(name) ?? "").trim();
    const payload = {
      action: entity.action,
      id: editor.id,
      name: string("name"),
      version: record?.version || 0,
    };
    if (!payload.name) {
      setValidation("请填写名称。");
      return;
    }
    if (type === "members") {
      payload.id = record?.id || string("id");
      payload.active = string("active") === "true";
      if (!payload.id) {
        setValidation("请填写成员标识。");
        return;
      }
    }
    if (type === "rooms") {
      Object.assign(payload, {
        siteId: string("siteId"),
        location: string("location"),
        capacity: Number(string("capacity")),
        equipment: [
          ...new Set(
            string("equipment")
              .split(/[,，、\n]/)
              .map((v) => v.trim())
              .filter(Boolean),
          ),
        ],
        managerIds: form.getAll("managerIds"),
        active: string("active") === "true",
      });
      if (!payload.location) {
        setValidation("请填写会议室的具体位置。");
        return;
      }
      if (payload.active && !payload.managerIds.length) {
        setValidation("开放预约的会议室至少需要一位负责人。");
        return;
      }
    }
    setValidation("");
    save(payload);
  }
  return (
    <Modal title={title} close={close} busy={busy}>
      <form className="entry adm-form" onSubmit={submit}>
        {type === "members" && (
          <label>
            成员标识
            <input
              name="id"
              defaultValue={record?.id || ""}
              readOnly={Boolean(record)}
              required
              placeholder="例如邮箱账号对应的 Auth UUID"
              aria-describedby="member-identity-help"
              maxLength={128}
              autoComplete="off"
            />
          </label>
        )}
        {type === "members" && (
          <p className="tucked muted" id="member-identity-help">
            成员标识关联原有预约和角色。已有成员启用企微时，请管理员将企业 UserID 绑定到该标识。
          </p>
        )}
        <label>
          {type === "rooms"
            ? "会议室名称"
            : type === "members"
              ? "成员姓名"
              : "地点名称"}
          <input
            name="name"
            defaultValue={record?.name || ""}
            required
            autoComplete="off"
          />
        </label>
        {type === "rooms" && (
          <>
            <div className="field-row">
              <label>
                所属地点
                <select
                  name="siteId"
                  required
                  defaultValue={record?.siteId || ""}
                >
                  <option value="" disabled>
                    请选择地点
                  </option>
                  {data.sites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                座位容量
                <input
                  name="capacity"
                  type="number"
                  min={1}
                  step={1}
                  required
                  defaultValue={record?.capacity || ""}
                />
              </label>
            </div>
            <label>
              具体位置
              <input
                name="location"
                defaultValue={record?.location || ""}
                required
                placeholder="如 A 座 3 层东侧"
              />
            </label>
            <label>
              配备设备
              <input
                name="equipment"
                defaultValue={record?.equipment.join("、") || ""}
                placeholder="如 投屏、白板、视频会议"
              />
            </label>
            <fieldset className="adm-managers">
              <legend>房间负责人</legend>
              {data.members
                .filter((m) => m.active)
                .map((m) => (
                  <label key={m.id}>
                    <input
                      name="managerIds"
                      type="checkbox"
                      value={m.id}
                      aria-label={m.name}
                      defaultChecked={record?.managerIds.includes(m.id)}
                    />
                    <span>
                      {m.name}
                      <small>{m.id}</small>
                    </span>
                  </label>
                ))}
            </fieldset>
          </>
        )}
        {type !== "sites" && (
          <label>
            {type === "rooms" ? "开放状态" : "成员状态"}
            <select
              name="active"
              defaultValue={String(
                record?.active ??
                  (type !== "rooms" || data.members.some((m) => m.active)),
              )}
            >
              <option value="true">
                {type === "rooms" ? "开放预约" : "已启用"}
              </option>
              <option value="false">
                {type === "rooms" ? "暂停预约" : "已停用"}
              </option>
            </select>
          </label>
        )}
        <Problem message={validation || error?.message} />
        {error?.status === 409 && (
          <button type="button" disabled={busy} onClick={reload}>
            载入最新资料
          </button>
        )}
        <div className="actions">
          <button type="button" onClick={close} disabled={busy}>
            取消
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "处理中…" : "保存"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
