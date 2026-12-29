import test from "node:test";
import assert from "node:assert/strict";
import {
  createAdminDraft,
  buildAdminPayload,
  bookingReviewState,
  reviewTargetFilters,
  canDeleteMember,
  canDisableMember,
  disablePayload,
  validateAdminDraft,
  adminDraftKey,
  adminRecordMatches,
  adminErrorInfo,
} from "../components/admin/admin-model.mjs";

const room = () => ({
  id: "room-1", name: "会客室", siteId: "site-1", location: "A 座 3 层",
  capacity: 12, equipment: ["视频会议（摄像头、麦克风）", "屏幕, 4K", "白板"],
  managerIds: ["member-b", "member-a"], active: true, version: 3,
});
const snapshot = () => ({
  sites: [{ id: "site-1", name: "总部", version: 1 }],
  members: [
    { id: "member-a", name: "同名成员", active: true, isAdmin: false, version: 1 },
    { id: "member-b", name: "同名成员", active: true, isAdmin: false, version: 2 },
    { id: "member-off", name: "停用成员", active: false, isAdmin: false, version: 1 },
  ],
  rooms: [room()], bookings: [],
});
const roomDraft = () => createAdminDraft("rooms", room(), snapshot());
const error = (message, status) => Object.assign(new Error(message), { status });

test("草稿复制数组、容量保留为文本，新房间可在无负责人成员时先暂停登记", () => {
  const source = room();
  const draft = createAdminDraft("rooms", source, snapshot());
  assert.equal(draft.capacity, "12");
  draft.equipment.push("新设备");
  draft.managerIds.reverse();
  assert.deepEqual(source.equipment, room().equipment);
  assert.deepEqual(source.managerIds, room().managerIds);
  assert.deepEqual(createAdminDraft("sites", null, {}), { name: "" });
  assert.deepEqual(createAdminDraft("members", null, {}), { id: "", name: "", active: true });
  assert.deepEqual(createAdminDraft("rooms", null, {}), {
    name: "", siteId: "", location: "", capacity: "", equipment: [], managerIds: [], active: false,
  });
  assert.equal(createAdminDraft("rooms", null, snapshot()).active, true);
  assert.equal(createAdminDraft("rooms", { ...source, active: false }, snapshot()).active, false);
});

test("设备往返保留标签内的逗号与顿号，只去首尾空白和重复项", () => {
  const record = room();
  const draft = createAdminDraft("rooms", record, snapshot());
  draft.equipment.push("  白板 ", "HDMI，USB-C");
  draft.managerIds.push(" member-a ");
  const payload = buildAdminPayload("rooms", { id: record.id, record }, draft);
  assert.deepEqual(payload.equipment, [...record.equipment, "HDMI，USB-C"]);
  assert.deepEqual(payload.managerIds, record.managerIds);
  assert.equal(payload.capacity, 12);
  assert.deepEqual(validateAdminDraft("rooms", draft, snapshot(), record), {});
  assert.equal(adminRecordMatches("rooms", { ...record, ...payload, version: 4 }, payload), true);
});

test("RPC payload 始终使用实体白名单和可信 id/version，表单不能夹带权限或操作字段", () => {
  const injected = { id: "replacement", version: 500, action: "member.save", isAdmin: true, ownerId: "hidden", active: false };
  const site = buildAdminPayload("sites", { id: "site-new", version: 88 }, { name: " 新地点 ", ...injected });
  assert.deepEqual(site, { action: "site.save", id: "site-new", name: "新地点", version: 0 });
  const record = room();
  const payload = buildAdminPayload("rooms", { id: "wrong-editor-id", record }, { ...roomDraft(), ...injected });
  assert.equal(payload.action, "room.save");
  assert.equal(payload.id, record.id);
  assert.equal(payload.version, record.version);
  assert.deepEqual(Object.keys(payload).sort(), ["action", "active", "capacity", "equipment", "id", "location", "managerIds", "name", "siteId", "version"].sort());
  const member = snapshot().members[0];
  assert.deepEqual(buildAdminPayload("members", { id: "random", record: member }, {
    ...injected, id: "different-person", name: " 新姓名 ", active: true,
  }), { action: "member.save", id: member.id, name: "新姓名", version: member.version, active: true });
  assert.equal(buildAdminPayload("members", { id: "generated-unused" }, {
    id: " auth-uuid ", name: "张三", active: true,
  }).id, "auth-uuid");
  assert.throws(() => buildAdminPayload("admins", {}, {}), /不支持/);
});

test("文本长度按 PostgreSQL Unicode code points 校验，而不是 UTF-16 长度", () => {
  assert.deepEqual(validateAdminDraft("sites", { name: "  " + "😀".repeat(128) + " " }, snapshot()), {});
  assert.ok(validateAdminDraft("sites", { name: "😀".repeat(129) }, snapshot()).name);
  const draft = { ...roomDraft(), location: "📍".repeat(256), equipment: ["📺".repeat(80)] };
  assert.deepEqual(validateAdminDraft("rooms", draft, snapshot(), room()), {});
  assert.ok(validateAdminDraft("rooms", { ...draft, location: draft.location + "📍" }, snapshot()).location);
  assert.ok(validateAdminDraft("rooms", { ...draft, equipment: [draft.equipment[0] + "📺"] }, snapshot()).equipment);
  assert.ok(validateAdminDraft("sites", { name: " \n " }, snapshot()).name);
  assert.ok(validateAdminDraft("sites", { name: 123 }, snapshot()).name);
});

test("成员标识允许既有企业 ID，拒绝路径/控制字符、点路径和超长输入", () => {
  const valid = (id) => validateAdminDraft("members", { id, name: "成员", active: true }, snapshot());
  for (const id of ["wecom_User-01", "邮箱成员@example.test", "😀".repeat(128), "a.b"]) {
    assert.deepEqual(valid(id), {}, id);
  }
  for (const id of ["", ".", "..", "a/b", "a\\b", "a?b", "a#b", "a\nb", "a\tb", "a\u007fb", "a\u0085b", "😀".repeat(129)]) {
    assert.ok(valid(id).id, JSON.stringify(id));
  }
  assert.deepEqual(valid("member-a"), {}, "同 ID 新建由服务端版本冲突引导载入已有成员");
  const record = snapshot().members[0];
  assert.deepEqual(validateAdminDraft("members", createAdminDraft("members", record), snapshot(), record), {});
  assert.ok(validateAdminDraft("members", { id: "new", name: "成员", active: "false" }, snapshot()).active);
});

test("设备和负责人按服务端列表数量/单项边界验证，不把非法项静默丢弃", () => {
  const data = snapshot();
  data.members = Array.from({ length: 101 }, (_, i) => ({ id: "member-" + i, active: true }));
  const draft = {
    ...roomDraft(), equipment: Array.from({ length: 64 }, (_, i) => "设备" + i),
    managerIds: data.members.slice(0, 100).map((member) => member.id),
  };
  assert.deepEqual(validateAdminDraft("rooms", draft, data), {});
  assert.ok(validateAdminDraft("rooms", { ...draft, equipment: [...draft.equipment, "多余"] }, data).equipment);
  assert.ok(validateAdminDraft("rooms", { ...draft, managerIds: data.members.map((member) => member.id) }, data).managerIds);
  for (const value of ["白板", [null], [" "], [17], [{}]]) {
    assert.ok(validateAdminDraft("rooms", { ...draft, equipment: value }, data).equipment);
  }
  for (const value of ["member-0", [null], [" "], ["a".repeat(129)]]) {
    assert.ok(validateAdminDraft("rooms", { ...draft, managerIds: value }, data).managerIds);
  }
  const longId = "🧑".repeat(128);
  data.members.push({ id: longId, active: true });
  assert.deepEqual(validateAdminDraft("rooms", { ...draft, managerIds: [longId] }, data), {});
  assert.ok(validateAdminDraft("rooms", { ...roomDraft(), managerIds: ["member-off"] }, snapshot()).managerIds);
  assert.ok(validateAdminDraft("rooms", { ...roomDraft(), managerIds: [] }, snapshot()).managerIds);
  assert.deepEqual(validateAdminDraft("rooms", { ...roomDraft(), managerIds: [], active: false }, snapshot()), {});
});

test("容量、所属地点和地点唯一性与 RPC 约束一致，不增加会议室名称唯一规则", () => {
  for (const value of ["1", "999999999", "0012", "12.0", " 12 "]) {
    assert.deepEqual(validateAdminDraft("rooms", { ...roomDraft(), capacity: value }, snapshot()), {}, value);
  }
  for (const value of ["", " ", "0", "-1", "1.5", "1000000000", "NaN", "Infinity", "不是数字", null]) {
    assert.ok(validateAdminDraft("rooms", { ...roomDraft(), capacity: value }, snapshot()).capacity, String(value));
  }
  assert.ok(validateAdminDraft("rooms", { ...roomDraft(), siteId: "unknown" }, snapshot()).siteId);
  assert.ok(validateAdminDraft("rooms", { ...roomDraft(), active: "true" }, snapshot()).active);
  assert.ok(validateAdminDraft("sites", { name: " 总部 " }, snapshot()).name);
  assert.deepEqual(validateAdminDraft("sites", { name: "总部" }, snapshot(), snapshot().sites[0]), {});
  assert.deepEqual(validateAdminDraft("rooms", roomDraft(), snapshot()), {});
});

test("停用成员只预检快照中已知的管理员/负责人约束，不读取或推断预约人", () => {
  const data = snapshot();
  const member = data.members[0];
  const draft = { ...createAdminDraft("members", member), active: false };
  assert.match(validateAdminDraft("members", draft, data, member).active, /交接.*会议室/);
  assert.match(validateAdminDraft("members", draft, data, { ...member, isAdmin: true }).active, /仅超级管理员/);
  data.rooms = [];
  data.bookings = [{ id: "booking", status: "approved", get ownerId() { throw new Error("不能读取私人预约人"); } }];
  assert.deepEqual(validateAdminDraft("members", draft, data, member), {});
});

test("超管可撤权并停用其他管理员或负责人，不可停用自己、其他超管或访客", () => {
  const data = { ...snapshot(), user: { id: "root", isSuperAdmin: true } };
  const member = { ...data.members[0], isAdmin: true };
  const draft = { ...createAdminDraft("members", member), active: false };
  assert.ok(canDisableMember(data.user, member));
  assert.ok(canDisableMember(data.user, data.members[0]));
  assert.deepEqual(validateAdminDraft("members", draft, data, member), {});
  for (const change of [{ id: "root" }, { isSuperAdmin: true }, { id: "/guest/system" }]) {
    const protectedMember = { ...member, ...change };
    assert.equal(canDisableMember(data.user, protectedMember), false);
    assert.ok(validateAdminDraft("members", draft, data, protectedMember).active);
  }
  assert.equal(canDisableMember({ ...data.user, isSuperAdmin: false }, member), false);
  assert.equal(canDisableMember(data.user, data.members[2]), false);
});

test("只有超管可删除其他普通成员，启用与停用均可，管理员只能先停用撤权", () => {
  const user = { id: "root", isSuperAdmin: true };
  for (const active of [true, false]) {
    const member = { ...snapshot().members[0], active };
    assert.equal(canDeleteMember(user, member), true);
    for (const change of [
      { id: user.id }, { id: "/guest/system" }, { id: "" }, { id: null },
      { isAdmin: true }, { isSuperAdmin: true }, { isAdmin: undefined }, { active: undefined },
    ]) {
      assert.equal(canDeleteMember(user, { ...member, ...change }), false);
    }
    for (const viewer of [null, { id: "admin", isAdmin: true }, { ...user, isSuperAdmin: false }])
      assert.equal(canDeleteMember(viewer, member), false);
  }
});

test("全站预约与审核队列共用超管审核资格，兼容旧快照并说明不可审核原因", () => {
  const user = { id: "root", isSuperAdmin: true };
  const now = "2030-06-07T10:00";
  const pending = { status: "pending", date: "2030-06-07", start: "10:30", canReview: true };
  const state = (change, viewer = user) => bookingReviewState({ ...pending, ...change }, viewer, now);
  assert.equal(state({}), "available");
  assert.equal(state({ isOwn: false }), "available");
  assert.equal(state({ isOwn: true, canReview: false }), "own");
  assert.equal(state({ isOwn: true }), "own");
  assert.equal(state({ ownerId: user.id, isOwn: false }), "own");
  assert.equal(state({ start: "10:00" }), "started");
  assert.equal(state({ date: "2030-06-06", canReview: false }), "started");
  assert.equal(state({ date: "2030-06-08", start: "09:30" }), "available");
  for (const canReview of [undefined, null, false, 1, "true"])
    assert.equal(state({ canReview }), "unavailable");
  assert.equal(state({ start: undefined }), "unavailable");
  for (const status of ["approved", "proposed", "cancelled", "rejected"])
    assert.equal(state({ status }), null);
  for (const viewer of [null, { id: "admin", isAdmin: true }, { ...user, isSuperAdmin: "true" }])
    assert.equal(state({}, viewer), null);
});

test("预约审核链接只从有权审核的当前预约读取日期和会议室", () => {
  const user = { id: "root", isSuperAdmin: true };
  const target = {
    id: "预约+1%23", roomId: "room-2", date: "2030-06-07", start: "10:30",
    status: "pending", canReview: true,
  };
  const encoded = encodeURIComponent(target.id);
  const resolve = (id, change = {}, viewer = user) => reviewTargetFilters(id, {
    user: viewer,
    bookings: [{ ...target, id: "other", roomId: "room-1" }, { ...target, ...change }],
  }, "2030-06-07T10:00");
  assert.deepEqual(resolve(encoded), { date: "2030-06-07", room: "room-2" });
  for (const id of ["", "unknown", "%E0%A4%A", encoded + "/other", encoded + "?room=room-1"])
    assert.equal(resolve(id), null);
  for (const change of [
    { status: "approved" }, { isOwn: true }, { ownerId: user.id }, { start: "10:00" },
    { canReview: false }, { canReview: undefined }, { roomId: "" },
  ]) assert.equal(resolve(encoded, change), null);
  assert.equal(resolve(encoded, {}, { id: "admin", isAdmin: true }), null);
});

test("停用请求按原始成员编号、版本提交，回查必须确认已撤权、已停用且姓名匹配", () => {
  const member = { ...snapshot().members[0], isAdmin: true };
  const direct = disablePayload(member);
  assert.deepEqual(direct, { action: "disable", id: member.id, version: 1, name: null, replacementId: null });
  const edited = disablePayload(member, " 新姓名 ", "member-b");
  assert.deepEqual(edited, { ...direct, name: "新姓名", replacementId: "member-b" });
  const latest = { ...member, active: false, isAdmin: false, version: 2 };
  assert.ok(adminRecordMatches("members", latest, direct));
  assert.equal(adminRecordMatches("members", latest, edited), false);
  assert.ok(adminRecordMatches("members", { ...latest, name: "新姓名" }, edited));
  for (const change of [{ active: true }, { isAdmin: true }, { version: 1 }, { id: "other" }])
    assert.equal(adminRecordMatches("members", { ...latest, ...change }, direct), false);
});

test("房间暂停与容量下调使用有效结束时间；已结束、取消、其他房间不阻塞", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2030-01-02T10:00:00+08:00") });
  const data = snapshot();
  data.bookings = [
    { roomId: "room-1", date: "2030-01-02", end: "10:30", status: "proposed", people: 10 },
    { roomId: "room-1", date: "2030-01-02", end: "10:00", status: "approved", people: 100 },
    { roomId: "room-1", date: "2030-01-02", end: "11:00", status: "cancelled", people: 100 },
    { roomId: "other", date: "2030-01-02", end: "11:00", status: "pending", people: 100 },
  ];
  assert.ok(validateAdminDraft("rooms", { ...roomDraft(), active: false }, data, room()).active);
  assert.match(validateAdminDraft("rooms", { ...roomDraft(), capacity: "9" }, data, room()).capacity, /10 人/);
  assert.deepEqual(validateAdminDraft("rooms", { ...roomDraft(), capacity: "10" }, data, room()), {});
  data.bookings[0].status = "rejected";
  assert.deepEqual(validateAdminDraft("rooms", { ...roomDraft(), active: false, capacity: "1" }, data, room()), {});
});

test("dirty 比较忽略首尾空白、负责人顺序及等价容量，仍保留设备顺序与未完成输入", () => {
  const draft = roomDraft();
  const key = adminDraftKey("rooms", draft);
  assert.equal(adminDraftKey("rooms", {
    ...draft, name: " 会客室 ", capacity: "012.0", equipment: [...draft.equipment, "白板"],
    managerIds: [...draft.managerIds].reverse(), isAdmin: true,
  }), key);
  assert.notEqual(adminDraftKey("rooms", { ...draft, equipment: [...draft.equipment].reverse() }), key);
  assert.notEqual(adminDraftKey("rooms", { ...draft, managerIds: ["member-a"] }), key);
  assert.notEqual(adminDraftKey("rooms", { ...draft, active: false }), key);
  assert.notEqual(adminDraftKey("rooms", { ...draft, capacity: "" }), adminDraftKey("rooms", { ...draft, capacity: "abc" }));
  assert.equal(adminDraftKey("sites", { name: " 总部 ", version: 4 }), adminDraftKey("sites", { name: "总部" }));
});

test("未知写回执只在同一身份、足够版本及所有提交字段一致时确认已有状态", () => {
  const record = room();
  const payload = buildAdminPayload("rooms", { id: record.id, record }, roomDraft());
  assert.equal(adminRecordMatches("rooms", { ...record, version: 4, managerIds: [...record.managerIds].reverse() }, payload), true);
  assert.equal(adminRecordMatches("rooms", record, payload), true, "无变化保存可保留原版本");
  for (const change of [
    { id: "other" }, { name: "其他名称" }, { version: 2 }, { version: undefined },
    { siteId: "other" }, { location: "别处" }, { capacity: 13 }, { capacity: "12" },
    { equipment: [...record.equipment].reverse() }, { equipment: undefined },
    { managerIds: ["member-a"] }, { active: false }, { active: "true" },
  ]) {
    assert.equal(adminRecordMatches("rooms", { ...record, ...change }, payload), false, JSON.stringify(change));
  }
  assert.equal(adminRecordMatches("rooms", record, { ...payload, isAdmin: true }), false);
  assert.equal(adminRecordMatches("rooms", record, { ...payload, action: "member.save" }), false);
  assert.equal(adminRecordMatches("rooms", record, { ...payload, version: "3" }), false);
  const sitePayload = buildAdminPayload("sites", { id: "new-site" }, { name: "新地点" });
  assert.equal(adminRecordMatches("sites", { id: "new-site", name: "新地点", version: 1 }, sitePayload), true);
  assert.equal(adminRecordMatches("sites", { id: "new-site", name: "新地点", version: 0 }, sitePayload), false);
  assert.equal(adminRecordMatches("sites", null, sitePayload), false);
  const member = snapshot().members[0];
  const memberPayload = buildAdminPayload("members", { record: member }, createAdminDraft("members", member));
  assert.equal(adminRecordMatches("members", { ...member, isAdmin: true }, memberPayload), true, "只确认开放的成员字段");
  assert.equal(adminRecordMatches("members", { ...member, active: false }, memberPayload), false);
});

test("错误分类仅允许确切版本冲突载入最新；业务冲突定位字段且不自动覆盖草稿", () => {
  const message = "记录已存在或已被其他管理员更新，请刷新后重试";
  assert.deepEqual(adminErrorInfo(error(message, 409)), {
    message, status: 409, canReload: true, field: "_form", unknown: false,
  });
  for (const [message, field] of [
    ["办公地点名称已存在", "name"],
    ["请先交接该成员负责的会议室", "active"],
    ["该成员仍有未结束的有效预约，请先处理", "active"],
    ["待审批预约需要保留一位不同于申请人的负责人", "managerIds"],
    ["已有尚未结束的预约，请保留房间启用状态及所需容量", "_form"],
    ["记录编号或地点名称已被占用，请刷新后重试", "_form"],
  ]) {
    const info = adminErrorInfo(error(message, 409));
    assert.equal(info.canReload, false, message);
    assert.equal(info.unknown, false, message);
    assert.equal(info.field, field, message);
  }
  assert.equal(adminErrorInfo(error(message, 400)).canReload, false);
  assert.equal(adminErrorInfo(error(message + "。", 409)).canReload, false);
  for (const [message, field] of [
    ["请填写有效的字段：name", "name"], ["请填写有效的字段：location", "location"],
    ["列表数量或内容无效：equipment", "equipment"], ["字段须为列表：managerIds", "managerIds"],
    ["会议室容量须为正整数", "capacity"], ["请选择已有办公地点", "siteId"],
    ["记录编号不能包含路径字符", "id"],
  ]) assert.equal(adminErrorInfo(error(message, 400)).field, field);
});

test("网络/5xx 是未知写结果，权限、业务4xx与不存在记录均为已知失败", () => {
  for (const value of [new TypeError("Failed to fetch"), error("网络连接失败，请稍后重试。", 0), error("服务异常", 500), error("上游超时", 504)]) {
    const info = adminErrorInfo(value);
    assert.equal(info.unknown, true);
    assert.equal(info.canReload, false);
    assert.equal(info.field, "_form");
  }
  for (const status of [400, 401, 403, 404, 409, 413, 429]) {
    const info = adminErrorInfo(error("请求未完成", status));
    assert.equal(info.unknown, false);
    assert.equal(info.status, status);
    assert.equal(info.canReload, false);
  }
  assert.equal(adminErrorInfo(undefined).unknown, true);
  assert.ok(adminErrorInfo(undefined).message);
});
