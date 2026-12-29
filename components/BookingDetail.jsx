"use client";
import { useState } from "react";
import {
  active,
  checkSlot,
  dayAt,
  displayStatus,
  firstSlot,
  isFuture,
  OPEN_TIME,
  postJSON,
  slot,
  times,
} from "./model";
import { Attachments } from "./Attachments";
import { Modal, Problem, SlotFields, Status } from "./shared";

const actions = {
  approve: ["通过预约", "确认通过", "通过后，申请人可按当前时段使用会议室。"],
  reject: ["驳回预约", "确认驳回", "驳回后释放该时段，并将原因告知申请人。"],
  propose: [
    "建议新时段",
    "提交新时段",
    "系统保留新时段并释放原时段，等待申请人确认。",
  ],
  accept: ["接受新时段", "确认接受", "接受后，新时段成为已通过的预约。"],
  decline: ["拒绝新时段", "确认拒绝", "拒绝后取消本次预约，并释放建议时段。"],
  cancel: ["取消预约", "确认取消", "取消后将释放该时段。"],
};
const format = (s) => s.date + " " + s.start + "–" + s.end;
export default function BookingDetail({
  data,
  booking: b,
  now,
  delegated = false,
  initialFiles,
  close,
  refresh,
  changed,
}) {
  const r = data.rooms.find((room) => room.id === b.roomId),
    effective = slot(b);
  const owner = b.ownerId === data.user.id,
    roomManager = r?.managerIds.includes(data.user.id),
    manager = delegated ? data.user.isSuperAdmin : roomManager,
    details = owner || manager;
  const [draft, setDraft] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [range, setRange] = useState(effective);
  const valid = isFuture(effective, now),
    choices = [];
  if (valid && manager && !owner && b.status === "pending")
    choices.push("approve", "propose", "reject");
  if (!delegated && valid && owner && b.status === "proposed")
    choices.push("accept", "decline");
  if (!delegated && valid && owner && active(b)) choices.push("cancel");
  const decision = draft && draft.version === b.version && choices.includes(draft.action)
    ? draft
    : null;
  function choose(action) {
    setError("");
    setDraft({ action, version: b.version });
    if (action === "propose")
      setRange(
        firstSlot(data.bookings, b.roomId, b.date) ||
          firstSlot(data.bookings, b.roomId, dayAt(b.date, 1)) || {
            date: b.date,
            start: OPEN_TIME,
            end: times[times.indexOf(OPEN_TIME) + 1],
          },
      );
  }
  async function submit(e) {
    e.preventDefault();
    if (!decision || busy) return;
    // 临界时刻可能先收到提交事件，稍后才触发页面时钟。
    if (!isFuture(effective)) {
      setDraft(null);
      return;
    }
    const { action, version } = decision;
    const note = String(new FormData(e.currentTarget).get("note") || "").trim();
    if (["reject", "propose"].includes(action) && !note) {
      setError("请填写处理说明。");
      return;
    }
    if (action === "propose") {
      const err = checkSlot(data.bookings, b.roomId, range, b.id);
      if (err || format(range) === format(b)) {
        setError(err || "请选择不同的时段。");
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const base = data.user.isGuest ? "/api/guest/bookings/" : "/api/bookings/";
      await postJSON(base + encodeURIComponent(b.id) + "/actions", {
        action,
        version,
        note,
        ...(action === "propose" ? range : {}),
      });
      await changed();
    } catch (e) {
      setError(e.message);
      if (delegated && [401, 403, 404, 409].includes(e.status)) {
        await refresh(e);
      } else if ([403, 404, 409].includes(e.status)) {
        setDraft(null);
        await refresh().catch(() => {});
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        decision
          ? actions[decision.action][0]
          : b.purpose || r?.name || "预约详情"
      }
      close={close}
      busy={busy}
    >
      <div data-testid="booking-detail">
        {decision ? (
          <form className="entry" onSubmit={submit}>
            <p className="context">
              {r?.name} · {format(effective)}
            </p>
            <p>{actions[decision.action][2]}</p>
            {decision.action === "propose" && (
              <SlotFields value={range} onChange={setRange} />
            )}
            {["reject", "propose"].includes(decision.action) && (
              <label>
                处理说明
                <textarea name="note" maxLength="500" required />
              </label>
            )}
            <Problem message={error} />
            <div className="actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDraft(null);
                  setError("");
                }}
              >
                返回
              </button>
              <button className="primary" disabled={busy} type="submit">
                {actions[decision.action][1]}
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="detail-lead">
              <Status value={displayStatus(b, now)} />
              {delegated && <strong>{roomManager ? "负责人审批" : "超管代审"}</strong>}
              <span>
                {r?.site} · {r?.name}
              </span>
            </div>
            <dl className="facts">
              <dt>预约时段</dt>
              <dd>{format(effective)}</dd>
              {b.proposal && (
                <>
                  <dt>原申请时段</dt>
                  <dd>{format(b)}</dd>
                </>
              )}
              {details && (
                <>
                  <dt>申请人</dt>
                  <dd>{b.ownerName}</dd>
                  <dt>参会人数</dt>
                  <dd>{b.people} 人</dd>
                  <dt>主要联系人</dt>
                  <dd>{b.contactName}</dd>
                  <dt>联系方式</dt>
                  <dd>{b.contactInfo}</dd>
                  <dt>使用需求</dt>
                  <dd>{b.needs}</dd>
                  {b.note && (
                    <>
                      <dt>处理说明</dt>
                      <dd>{b.note}</dd>
                    </>
                  )}
                </>
              )}
            </dl>
            {choices.length > 0 && (
              <div className="decisions">
                {choices.map((a) => (
                  <button
                    type="button"
                    key={a}
                    className={
                      ["approve", "accept"].includes(a) ? "primary" : ""
                    }
                    disabled={busy}
                    onClick={() => choose(a)}
                  >
                    {actions[a][0]}
                  </button>
                ))}
              </div>
            )}
            <Problem message={error} />
            {details && !delegated && !data.user.isGuest && (
              <Attachments
                key={b.id}
                bookingId={b.id}
                canUpload={owner && b.status === "pending" && valid}
                initialFiles={initialFiles}
                lock={setBusy}
              />
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
