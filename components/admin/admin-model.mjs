const actions = {
  sites: "site.save",
  rooms: "room.save",
  members: "member.save",
};
const versionConflict = "记录已存在或已被其他管理员更新，请刷新后重试";
const validStatuses = new Set(["pending", "approved", "proposed"]);
const invalidId = /[\p{Cc}\/\\?#]/u;
const text = (value) => typeof value === "string" ? value.trim() : "";
const length = (value) => [...value].length;
const rows = (value) => Array.isArray(value) ? value : [];
const list = (value) => [...new Set(rows(value).map(text))];
const capacity = (value) => {
  if (typeof value !== "number" && typeof value !== "string") return NaN;
  if (typeof value === "string" && !value.trim()) return NaN;
  return Number(value);
};
const validCapacity = (value) => Number.isInteger(value) && value >= 1 && value <= 999999999;
const validVersion = (value) => Number.isInteger(value) && value >= 0 && value <= 999999999;

function requireType(type) {
  if (!Object.hasOwn(actions, type)) throw new TypeError("不支持的管理操作。");
}

function canManageMember(user, member) {
  return user?.isSuperAdmin === true && Boolean(text(user.id)) && Boolean(text(member?.id)) &&
    member.id !== user.id && !member.isSuperAdmin && !member.id.startsWith("/guest/");
}

export function canDisableMember(user, member) {
  return canManageMember(user, member) && member.active === true;
}

export function canDeleteMember(user, member) {
  return canManageMember(user, member) && member.isAdmin === false && typeof member.active === "boolean";
}

// Older dashboard snapshots may lack isOwn. Only an explicit server grant permits review.
export function bookingReviewState(booking, user, now) {
  if (user?.isSuperAdmin !== true || !text(user.id) || booking.status !== "pending") return null;
  if (booking.isOwn === true || booking.ownerId === user.id) return "own";
  if (!text(booking.date) || !text(booking.start) || !text(now)) return "unavailable";
  if (booking.date + "T" + booking.start <= now) return "started";
  return booking.canReview === true ? "available" : "unavailable";
}

// The URL identifies a booking. Only the current dashboard can supply its filters.
export function reviewTargetFilters(encodedId, data, now) {
  if (!encodedId || encodedId.includes("/")) return null;
  let id;
  try {
    id = decodeURIComponent(encodedId);
  } catch {
    return null;
  }
  const target = data.bookings.find((booking) => booking.id === id);
  if (!text(target?.roomId) || bookingReviewState(target, data.user, now) !== "available") return null;
  return { date: target.date, room: target.roomId };
}

export function disablePayload(member, name = null, replacementId = null) {
  return {
    action: "disable", id: member.id, version: member.version,
    name: name === null ? null : text(name), replacementId,
  };
}

// Drafts own their arrays; editing never mutates the latest server snapshot.
export function createAdminDraft(type, record, data = {}) {
  requireType(type);
  const common = { name: record?.name ?? "" };
  if (type === "sites") return common;
  if (type === "members") {
    return { id: record?.id ?? "", ...common, active: record?.active ?? true };
  }
  return {
    ...common,
    siteId: record?.siteId ?? "",
    location: record?.location ?? "",
    capacity: record?.capacity == null ? "" : String(record.capacity),
    equipment: [...rows(record?.equipment)],
    managerIds: [...rows(record?.managerIds)],
    active: record?.active ?? rows(data.members).some((member) => member.active === true),
  };
}

// Explicit fields preserve the RPC allowlist. Identity and version of an edit
// come from its snapshot, never from form fields or arbitrary draft properties.
export function buildAdminPayload(type, editor, draft) {
  requireType(type);
  const record = editor?.record;
  const payload = {
    action: actions[type],
    id: text(record?.id ?? (type === "members" ? draft.id : editor?.id)),
    name: text(draft.name),
    version: record?.version ?? 0,
  };
  if (type !== "sites") payload.active = draft.active;
  if (type === "rooms") {
    Object.assign(payload, {
      siteId: text(draft.siteId),
      location: text(draft.location),
      capacity: capacity(draft.capacity),
      // Each entry is one device, including any punctuation in its label.
      equipment: list(draft.equipment),
      managerIds: list(draft.managerIds),
    });
  }
  return payload;
}

function textError(value, label, max) {
  if (typeof value !== "string" || !text(value)) return `请填写${label}。`;
  if (length(text(value)) > max) return `${label}最多支持 ${max} 个字符。`;
  return "";
}

function listError(value, label, maxLength, maxCount) {
  if (!Array.isArray(value)) return `${label}须逐项填写。`;
  if (value.length > maxCount) return `${label}最多支持 ${maxCount} 项。`;
  if (value.some((entry) => typeof entry !== "string" || !text(entry) || length(text(entry)) > maxLength)) {
    return `${label}每项须为 1–${maxLength} 个字符。`;
  }
  return "";
}

export function validateAdminDraft(type, draft, data = {}, record = null) {
  if (!Object.hasOwn(actions, type)) return { _form: "不支持的管理操作。" };
  const errors = {};
  const set = (field, message) => { if (message) errors[field] = message; };
  set("name", textError(draft.name, type === "members" ? "成员姓名" : type === "rooms" ? "会议室名称" : "地点名称", 128));
  if (type === "sites") {
    if (!errors.name && rows(data.sites).some((site) => site.id !== record?.id && site.name === text(draft.name))) {
      errors.name = "办公地点名称已存在，请使用其他名称。";
    }
    return errors;
  }
  if (typeof draft.active !== "boolean") errors.active = "请选择有效的启用状态。";
  if (type === "members") {
    const id = record?.id ?? draft.id;
    set("id", textError(id, "成员标识", 128));
    if (!errors.id && (invalidId.test(text(id)) || [".", ".."].includes(text(id)))) {
      errors.id = "成员标识不能包含控制字符、/、\\、?、#，也不能为 . 或 ..。";
    }
    if (draft.active === false) {
      const member = record || rows(data.members).find((item) => item.id === text(id));
      if (canDisableMember(data.user, record)) return errors;
      if (member && member.id === data.user?.id) {
        errors.active = "不能停用自己的账号。";
      } else if (member?.isSuperAdmin) {
        errors.active = "不能停用超级管理员。";
      } else if (member?.isAdmin) {
        errors.active = "仅超级管理员可停用其他场地管理员。";
      } else if (rows(data.rooms).some((room) => rows(room.managerIds).includes(text(id)))) {
        errors.active = "请先交接该成员负责的会议室，再停用。";
      }
      // The snapshot deliberately omits booking owners. Their deactivation
      // constraint remains a server check; do not infer or request that data.
    }
    return errors;
  }

  set("siteId", textError(draft.siteId, "所属地点", 128));
  if (!errors.siteId && !rows(data.sites).some((site) => site.id === text(draft.siteId))) {
    errors.siteId = "请选择已有办公地点。";
  }
  set("location", textError(draft.location, "具体位置", 256));
  const headcount = capacity(draft.capacity);
  if (!validCapacity(headcount)) errors.capacity = "座位容量须为 1–999999999 的整数。";
  set("equipment", listError(draft.equipment, "配备设备", 80, 64));
  set("managerIds", listError(draft.managerIds, "负责人", 128, 100));
  const managers = list(draft.managerIds);
  if (!errors.managerIds) {
    if (draft.active === true && !managers.length) {
      errors.managerIds = "开放预约的会议室至少需要一位负责人。";
    } else if (managers.some((id) => !rows(data.members).some((member) => member.id === id && member.active === true))) {
      errors.managerIds = "负责人必须为已启用的成员，请重新选择。";
    }
  }
  // Snapshot dates/end times already use the effective (possibly proposed)
  // schedule in Asia/Shanghai. Only visible operational fields are needed.
  const now = Date.now();
  const unfinished = record ? rows(data.bookings).filter((booking) =>
    booking.roomId === record.id && validStatuses.has(booking.status) &&
    Date.parse(`${booking.date}T${booking.end}:00+08:00`) > now,
  ) : [];
  if (unfinished.length && draft.active === false) {
    errors.active = "该会议室仍有尚未结束的有效预约，暂不能暂停预约。";
  }
  if (!errors.capacity) {
    const required = unfinished.reduce((max, booking) => Math.max(max, Number(booking.people) || 0), 0);
    if (headcount < required) errors.capacity = `已有尚未结束的有效预约，座位容量至少需保留 ${required} 人。`;
  }
  return errors;
}

export function adminDraftKey(type, draft) {
  requireType(type);
  const value = { name: text(draft.name) };
  if (type === "members") Object.assign(value, { id: text(draft.id), active: draft.active });
  if (type === "rooms") {
    const numericCapacity = capacity(draft.capacity);
    Object.assign(value, {
      siteId: text(draft.siteId),
      location: text(draft.location),
      capacity: Number.isFinite(numericCapacity) ? numericCapacity : text(draft.capacity),
      equipment: list(draft.equipment),
      managerIds: list(draft.managerIds).sort(),
      active: draft.active,
    });
  }
  return JSON.stringify(value);
}

// A successful read can establish that the desired state is stored. It cannot
// prove who wrote it, so compare all submitted fields, identity and version.
export function adminRecordMatches(type, record, payload) {
  if (type === "members" && payload?.action === "disable") {
    return Boolean(record && record.id === payload.id && validVersion(payload.version) &&
      Number.isInteger(record.version) && record.version > payload.version &&
      record.active === false && record.isAdmin === false &&
      (payload.name === null || record.name === payload.name));
  }
  if (!Object.hasOwn(actions, type) || !record || !payload || payload.action !== actions[type]) return false;
  const fields = type === "sites" ? ["name"] : type === "members" ? ["name", "active"] :
    ["name", "siteId", "location", "capacity", "equipment", "managerIds", "active"];
  const allowed = new Set(["action", "id", "version", ...fields]);
  if (Object.keys(payload).some((key) => !allowed.has(key))) return false;
  if (typeof payload.id !== "string" || !text(payload.id) || record.id !== text(payload.id)) return false;
  if (!validVersion(payload.version) || !Number.isInteger(record.version) || record.version < Math.max(1, payload.version)) return false;
  for (const field of fields) {
    const actual = record[field];
    const expected = payload[field];
    if (field === "equipment" || field === "managerIds") {
      if (![actual, expected].every((value) => Array.isArray(value) && value.every((entry) => typeof entry === "string"))) return false;
      const a = list(actual), b = list(expected);
      if (field === "managerIds") { a.sort(); b.sort(); }
      if (JSON.stringify(a) !== JSON.stringify(b)) return false;
    } else if (field === "capacity") {
      if (!validCapacity(actual) || !validCapacity(expected) || actual !== expected) return false;
    } else if (field === "active") {
      if (typeof actual !== "boolean" || typeof expected !== "boolean" || actual !== expected) return false;
    } else if (typeof actual !== "string" || typeof expected !== "string" || text(actual) !== text(expected)) return false;
  }
  return true;
}

export function adminErrorInfo(error) {
  const status = Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599 ? error.status : null;
  const unknown = status === null || status >= 500;
  const message = text(typeof error === "string" ? error : error?.message) ||
    (unknown ? "尚无法确认保存结果，请核对最新资料。" : "操作未完成，请稍后重试。");
  let field = "_form";
  if (!unknown) {
    const named = message.match(/(?:请填写有效的字段|字段须为列表|列表数量或内容无效)：(id|name|siteId|location|equipment|managerIds)$/);
    if (named) field = named[1];
    else if (message === "办公地点名称已存在") field = "name";
    else if (message === "记录编号不能包含路径字符") field = "id";
    else if (message === "请选择已有办公地点") field = "siteId";
    else if (message === "会议室容量须为正整数") field = "capacity";
    else if (["启用的会议室至少需要一位负责人", "负责人必须为已启用的成员", "待审批预约需要保留一位不同于申请人的负责人"].includes(message)) field = "managerIds";
    else if (["请指定有效的启用状态", "管理员成员须先由工作区管理员交接权限", "请先交接该成员负责的会议室", "该成员仍有未结束的有效预约，请先处理"].includes(message)) field = "active";
  }
  return { message, status, canReload: status === 409 && message === versionConflict, field, unknown };
}
