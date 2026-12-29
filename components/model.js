export const statusLabel = {
  busy: "已占用",
  pending: "待审批",
  expired: "已过期",
  approved: "已通过",
  proposed: "待确认改期",
  rejected: "已驳回",
  cancelled: "已取消",
};
export const active = (b) =>
  ["pending", "approved", "proposed", "busy"].includes(b.status);
export const slot = (b) =>
  b.status === "proposed" && b.proposal ? b.proposal : b;
export const shanghaiNow = () =>
  new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16);
export const today = () => shanghaiNow().slice(0, 10);
export const isFuture = (s, now = shanghaiNow()) => s.date + "T" + s.start > now;
// 审核截止于预约开始时刻。过期只影响展示，不改变预约原有的时段占用。
export function displayStatus(booking, now = shanghaiNow()) {
  if (booking.status === "pending" && booking.date && booking.start && !isFuture(booking, now))
    return "expired";
  return booking.status;
}
// 首页摘要会隐藏他人的 ownerId，但本人的始终可见。此处仅决定导航，审核权限由后台复核。
export function homeReviewPath(user, booking, now = shanghaiNow()) {
  if (
    user?.isSuperAdmin !== true || !user.id || user.isGuest ||
    booking?.status !== "pending" || !booking.id ||
    booking.ownerId === user.id || booking.isOwn || booking.canReview === false ||
    !booking.date || !booking.start || !isFuture(booking, now)
  ) return null;
  return "/admin#review/" + encodeURIComponent(booking.id);
}
export const finished = (b, now = shanghaiNow()) =>
  slot(b).date + "T" + slot(b).end <= now;
export const dayAt = (date, offset) =>
  new Date(Date.parse(date + "T12:00:00Z") + offset * 86400000)
    .toISOString()
    .slice(0, 10);
export const monday = (date) =>
  dayAt(date, -((new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7));
export const labelDate = (date) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(date + "T12:00:00Z"));
export const OPEN_TIME = "09:30";
export const CLOSE_TIME = "18:00";
const toMinutes = (t) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};
const toClock = (minutes) =>
  String(Math.floor(minutes / 60)).padStart(2, "0") +
  ":" +
  String(minutes % 60).padStart(2, "0");
// 可预约时段：从 OPEN_TIME 到 CLOSE_TIME，每 30 分钟一格，末格为 CLOSE_TIME。
export const times = Array.from(
  { length: (toMinutes(CLOSE_TIME) - toMinutes(OPEN_TIME)) / 30 + 1 },
  (_, i) => toClock(toMinutes(OPEN_TIME) + i * 30),
);
export function checkSlot(bookings, roomId, range, except) {
  if (
    !range.date ||
    !times.includes(range.start) ||
    !times.includes(range.end) ||
    range.end <= range.start
  )
    return `请选择 ${OPEN_TIME}–${CLOSE_TIME} 内有效的起止时间。`;
  if (!isFuture(range)) return "请选择尚未开始的时段。";
  const overlap = bookings.some((b) => {
    const s = slot(b);
    return (
      b.id !== except &&
      b.roomId === roomId &&
      active(b) &&
      s.date === range.date &&
      s.start < range.end &&
      range.start < s.end
    );
  });
  return overlap ? "该时段已有预约，请选择其他时间。" : "";
}
export function firstSlot(bookings, roomId, date, except) {
  const choices = times
    .slice(0, -1)
    .map((start, i) => ({ date, start, end: times[i + 1] }));
  return choices.find((s) => !checkSlot(bookings, roomId, s, except)) || null;
}
export async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
    });
  } catch {
    throw new Error("网络连接失败，请稍后重试。");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const e = new Error(
      (typeof data?.error === "string" && data.error) ||
        data?.error?.message ||
        data?.message ||
        "请求未成功，请刷新后重试。",
    );
    e.status = response.status;
    throw e;
  }
  return data;
}
export const postJSON = (path, payload) =>
  api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const u = crypto.getRandomValues(new Uint8Array(16));
  u[6] = (u[6] & 15) | 64;
  u[8] = (u[8] & 63) | 128;
  const s = Array.from(u, (n) => n.toString(16).padStart(2, "0")).join("");
  return [
    s.slice(0, 8),
    s.slice(8, 12),
    s.slice(12, 16),
    s.slice(16, 20),
    s.slice(20),
  ].join("-");
}
