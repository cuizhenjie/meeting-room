// 独立 HTML 原型的虚构数据。真实应用由 Next.js 从已授权的工作区读取。
import { dayAt, today } from "../../components/model";

const sites = [
  { id: "chaoyang", name: "朝阳办公区", version: 1 },
  { id: "haidian", name: "海淀办公区", version: 1 },
];
const members = [
  { id: "office", name: "周宁", isAdmin: true },
  { id: "lin", name: "林晓" },
  { id: "chen", name: "陈静" },
  { id: "xu", name: "许晨" },
].map((p) => ({ version: 1, active: true, isAdmin: false, ...p }));
const rooms = [
  [
    "green",
    "青禾厅",
    "chaoyang",
    "A 座 3 层",
    12,
    ["投屏", "视频会议", "白板"],
    ["chen", "xu"],
  ],
  ["elm", "梧桐间", "chaoyang", "A 座 2 层", 6, ["白板"], ["chen"]],
  [
    "mountain",
    "远山厅",
    "haidian",
    "B 座 5 层",
    20,
    ["投影", "视频会议"],
    ["xu"],
  ],
  ["clear", "晴川间", "haidian", "B 座 2 层", 8, ["投屏"], ["xu"]],
].map(([id, name, siteId, location, capacity, equipment, managerIds]) => ({
  id,
  name,
  siteId,
  location,
  capacity,
  equipment,
  managerIds,
  version: 1,
  active: true,
}));
const bookings = [
  ["MR-DEMO-1", "green", 0, "10:00", "11:00", "approved", 8, "lin"],
  ["MR-DEMO-2", "mountain", 0, "14:00", "15:30", "pending", 12, "lin"],
  ["MR-DEMO-3", "elm", 1, "09:00", "10:00", "proposed", 4, "xu"],
  ["MR-DEMO-4", "green", 2, "11:00", "12:00", "pending", 6, "lin"],
].map(([id, roomId, offset, start, end, status, people, ownerId]) => ({
  id,
  roomId,
  date: dayAt(today(), offset),
  start,
  end,
  status,
  people,
  ownerId,
}));
const audit = [];
const user = {
  id: "office",
  name: "周宁",
  isAdmin: true,
  isSuperAdmin: false,
  menuKeys: ["overview", "sites", "rooms", "members", "bookings", "audit"],
};
const entityList = {
  "site.save": sites,
  "room.save": rooms,
  "member.save": members,
};
function conflict(message) {
  throw Object.assign(new Error(message), { status: 409 });
}

export function snapshot() {
  const roomViews = rooms.map((room) => ({
    ...room,
    site: sites.find((site) => site.id === room.siteId)?.name,
    managerNames: room.managerIds.map(
      (id) => members.find((m) => m.id === id)?.name,
    ),
  }));
  return structuredClone({
    user,
    sites,
    members,
    rooms: roomViews,
    bookings: bookings.map(({ ownerId, ...publicBooking }) => publicBooking),
    audit,
  });
}
export const demoTransport = {
  async read() {
    return snapshot();
  },
  async write(input) {
    const { action, version, ...value } = input;
    const list = entityList[action];
    if (!list) throw new Error("无法识别变更类型。");
    const old = list.find((v) => v.id === value.id);
    if ((old?.version ?? 0) !== version)
      conflict("资料已更新，请载入最新资料。");
    if (
      action === "site.save" &&
      sites.some((s) => s.id !== value.id && s.name === value.name)
    )
      conflict("地点名称已存在。");
    const now = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16);
    const live = bookings.filter(
      (b) =>
        ["approved", "pending", "proposed"].includes(b.status) &&
        b.date + "T" + b.end > now,
    );
    if (action === "room.save") {
      const reservations = live.filter((b) => b.roomId === value.id);
      if (!value.active && reservations.length)
        conflict("该会议室仍有未结束的预约，请先协调。");
      if (reservations.some((b) => b.people > value.capacity))
        conflict("容量不能小于未结束预约的参会人数。");
      if (
        reservations.some(
          (b) =>
            b.status === "pending" &&
            !value.managerIds.some((id) => id !== b.ownerId),
        )
      )
        conflict("待审批预约需要保留一位不同于申请人的负责人。");
    }
    if (
      action === "member.save" &&
      !value.active &&
      (old?.isAdmin ||
        rooms.some((r) => r.managerIds.includes(value.id)) ||
        live.some((b) => b.ownerId === value.id))
    )
      conflict(
        "该成员仍有管理员身份、负责会议室或持有未结束的预约，请先处理。",
      );
    const changes = {};
    for (const [key, next] of Object.entries(value)) {
      if (key !== "id" && JSON.stringify(next) !== JSON.stringify(old?.[key]))
        changes[key] = { before: old?.[key] ?? null, after: next };
    }
    if (old && Object.keys(changes).length === 0)
      return { id: old.id, version: old.version };
    const updated = { ...(old || {}), ...value, version: version + 1 };
    if (old) list[list.indexOf(old)] = updated;
    else list.push(updated);
    audit.unshift({
      id: audit.length + 1,
      actor: user.id,
      actorName: user.name,
      action: action.split(".")[0] + (old ? ".update" : ".create"),
      targetId: value.id,
      targetName: value.name,
      changes,
      createdAt: new Date().toISOString(),
      version: updated.version,
    });
    return { id: value.id, version: updated.version };
  },
};
