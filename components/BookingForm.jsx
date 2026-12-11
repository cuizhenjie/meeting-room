"use client";
import { useRef, useState } from "react";
import { OPEN_TIME, checkSlot, dayAt, firstSlot, newId, postJSON, times, today } from "./model";
import { Modal, Problem, SlotFields } from "./shared";
import { FilePicker, uploadFiles } from "./Attachments";

export default function BookingForm({
  data,
  roomId,
  day,
  initialRange,
  close,
  created,
  refresh,
}) {
  const rooms = data.rooms.filter((r) => r.active !== false);
  const [selected, choose] = useState(roomId || rooms[0]?.id || "");
  const room = rooms.find((r) => r.id === selected);
  const [range, setRange] = useState(
    () =>
      initialRange ||
      firstSlot(data.bookings, selected, day) ||
      firstSlot(data.bookings, selected, dayAt(day, 1)) || {
        date: day,
        start: OPEN_TIME,
        end: times[times.indexOf(OPEN_TIME) + 1],
      },
  );
  const [files, setFiles] = useState([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const submission = useRef(null),
    sending = useRef(false);
  const timing = checkSlot(data.bookings, selected, range);
  const guest = data.user.isGuest === true;
  const hasReviewer = guest ? room?.hasReviewer : Boolean(
    room?.managerIds?.some((id) => id !== data.user.id),
  );
  async function submit(e) {
    e.preventDefault();
    if (sending.current || !room) return;
    if (timing || !hasReviewer) {
      setError(timing || "该会议室需要另一位负责人处理你的申请。");
      return;
    }
    const f = new FormData(e.currentTarget);
    const body = {
      roomId: selected,
      ...range,
      people: Number(f.get("people")),
    };
    for (const k of ["purpose", "needs", "contactName", "contactInfo"])
      body[k] = String(f.get(k) || "").trim();
    if (
      ["purpose", "needs", "contactName", "contactInfo"].some((k) => !body[k])
    ) {
      setError("请填写所有必填项目。");
      return;
    }
    const fingerprint = JSON.stringify(body);
    if (submission.current?.fingerprint !== fingerprint)
      submission.current = { fingerprint, id: newId() };
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const b = await postJSON(guest ? "/api/guest/bookings" : "/api/bookings", {
        ...body,
        requestId: submission.current.id,
      });
      const remaining = guest ? [] : await uploadFiles(b.id, files);
      await created(b.id, remaining);
    } catch (err) {
      setError(err.message);
      if (err.status === 409) await refresh?.().catch(() => {});
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal title="预约会议室" close={close} busy={busy}>
      <form className="entry" onSubmit={submit}>
        <div className="form-section-title">
          <h3>会议信息</h3>
        </div>
        <label>
          会议室
          <select
            name="roomId"
            value={selected}
            onChange={(e) => choose(e.target.value)}
            required
          >
            {!room && (
              <option value={selected} disabled>
                请重新选择可用会议室
              </option>
            )}
            {rooms.map((r) => (
              <option value={r.id} key={r.id}>
                {r.site} · {r.name}
              </option>
            ))}
          </select>
        </label>
        {room && (
          <p className="muted tucked">
            {room.location} · 可容纳 {room.capacity} 人
            {!guest && ' · 负责人 ' + ((room.managerNames || []).join('、') || '待配置')}
          </p>
        )}
        <SlotFields value={range} onChange={setRange} />
        {timing && <p className="warning">{timing}</p>}
        {!room && <p className="warning">会议室已停用，请重新选房。</p>}
        {room && !hasReviewer && (
          <p className="warning">该会议室需要另一位负责人处理你的申请。</p>
        )}
        <label>
          预约事由
          <input
            name="purpose"
            maxLength="120"
            required
            placeholder="例如，产品评审"
          />
        </label>
        <div className="field-row">
          <label>
            参会人数
            <input
              name="people"
              type="number"
              inputMode="numeric"
              min="1"
              max={room?.capacity}
              required
            />
          </label>
          <label>
            {guest ? "预约人姓名（必填）" : "主要联系人"}
            <input
              name="contactName"
              autoComplete="name"
              defaultValue={guest ? "" : data.user.name}
              maxLength="50"
              required
            />
          </label>
        </div>
        <label>
          {guest ? "预约人联系方式（必填）" : "联系方式"}
          <input
            name="contactInfo"
            placeholder="手机号、分机号或企微账号"
            maxLength="100"
            required
          />
        </label>
        <label>
          使用需求
          <textarea
            name="needs"
            maxLength="500"
            placeholder="设备、场地布置等，无需求可填「无」"
            required
          />
        </label>
        {!guest && <FilePicker items={files} change={setFiles} busy={busy} />}
        <Problem message={error} />
        <div className="actions">
          <button type="button" disabled={busy} onClick={close}>
            返回
          </button>
          <button
            className="primary"
            disabled={busy || Boolean(timing) || !hasReviewer}
            type="submit"
          >
            {busy ? "正在提交…" : "提交预约"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
