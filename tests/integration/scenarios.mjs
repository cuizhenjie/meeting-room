import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { query } from "./gateway.mjs";

const pdf = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
);
export async function browserRequest(page, path, payload) {
  return page.evaluate(
    async ({ path, payload }) => {
      const response = await fetch(
        path,
        payload === undefined
          ? {}
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            },
      );
      return { status: response.status, data: await response.json() };
    },
    { path, payload },
  );
}
async function upload(page, path, name, bytes, requestId = randomUUID()) {
  return page.evaluate(
    async (args) => {
      const body = new FormData();
      body.set("requestId", args.requestId);
      body.set(
        "file",
        new File([new Uint8Array(args.bytes)], args.name, {
          type: "application/pdf",
        }),
      );
      const result = await fetch(args.path, { method: "POST", body });
      return { status: result.status, body: await result.json() };
    },
    { path, name, bytes: [...bytes], requestId },
  );
}
// 预约页的下拉已换成自定义 Picker：用触发按钮打开列表，再点选项。
export async function chooseOption(page, label, optionText) {
  await page.getByRole("button", { name: label, exact: true }).click();
  await page.getByRole("option", { name: optionText, exact: true }).click();
}
async function action(page, origin, id, open, confirm, data = {}) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: open, exact: true }).click();
  for (const [key, value] of Object.entries(data)) {
    const input = dialog.locator("[name=" + key + "]");
    if (key === "start") await chooseOption(dialog, "开始时间", value);
    else if (key === "end") await chooseOption(dialog, "结束时间", value);
    else await input.fill(value);
  }
  const pending = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      r.url() === origin + "/api/bookings/" + id + "/actions",
  );
  await dialog.getByRole("button", { name: confirm, exact: true }).click();
  const response = await pending;
  const value = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(value));
  return value;
}
export async function runScenarios({ session, fixture, origin, cleanup }) {
  const ownerId = "replace_employee_a",
    managerId = "replace_manager_a",
    otherId = "replace_manager_b";
  const owner = await session(ownerId, "/", true);
  const manager = await session(managerId);
  const other = await session(otherId);
  const disabledPassword = await owner.context().request.post(origin + "/auth/password", {
    headers: { Origin: origin }, data: { email: "ignored@example.test", password: "ignored" },
  });
  assert.equal(disabledPassword.status(), 403);
  assert.equal(fixture.state.passwordRequests, 0);
  const unknown = await session("absent-user");
  assert.match(await unknown.locator("body").innerText(), /尚未绑定已启用的预约成员/);
  for (const [page, id] of [
    [owner, ownerId],
    [manager, managerId],
    [other, otherId],
  ]) {
    const profile = await browserRequest(page, "/api/bootstrap");
    assert.equal(profile.data.user.id, id);
    const cookies = await page.context().cookies();
    assert.ok(
      cookies.some(
        (c) => c.name === "__Host-room_session" && c.secure && c.httpOnly,
      ),
    );
  }
  console.log(
    "PASS OAuth return, three independent app sessions, unknown employee rejected",
  );
  // Keep these records separate from tomorrow's scheduling matrix fixtures.
  const date = new Date(Date.now() + (3 * 24 + 8) * 3600000)
    .toISOString()
    .slice(0, 10);
  const input = {
    roomId: "a-201",
    date,
    start: "09:30",
    end: "10:00",
    purpose: "测试私密会议事项",
    people: 3,
    needs: "书写板",
    contactName: "甲联系人",
    contactInfo: "测试分机001",
  };
  const filename = "会务需求.pdf";
  await owner
    .getByRole("button", { name: "预约会议室", exact: true })
    .first()
    .click();
  const form = owner.getByRole("dialog");
  const roomLabel = await query(
    "select site || ' · ' || name from mr_private.rooms where id = '" +
      input.roomId +
      "'",
  );
  await chooseOption(form, "会议室", roomLabel);
  await form.locator("[name=date]").fill(date);
  await chooseOption(form, "开始时间", input.start);
  await chooseOption(form, "结束时间", input.end);
  for (const field of [
    "purpose",
    "people",
    "needs",
    "contactName",
    "contactInfo",
  ])
    await form.locator("[name=" + field + "]").fill(String(input[field]));
  await form.locator("input[type=file]").setInputFiles({
    name: filename,
    mimeType: "application/pdf",
    buffer: pdf,
  });
  const first = owner.waitForResponse(
    (r) =>
      r.url() === origin + "/api/bookings" && r.request().method() === "POST",
  );
  fixture.state.loseNextUploadAcknowledgment = true;
  await form.getByRole("button", { name: "提交预约", exact: true }).click();
  const created = await first;
  const booking = await created.json();
  assert.equal(created.status(), 200, JSON.stringify(booking));
  assert.equal(booking.status, "pending");
  const id = booking.id,
    detail = "/?booking=" + id,
    base = "/api/bookings/" + id + "/attachments";
  await owner.getByRole("button", { name: "重试上传", exact: true }).waitFor();
  assert.equal((await browserRequest(owner, base)).data.attachments.length, 0);
  const single = await query("select count(*) from mr_private.bookings");
  assert.equal(single, "1");
  await owner.getByRole("button", { name: "重试上传", exact: true }).click();
  await owner.getByRole("link", { name: filename, exact: true }).waitFor();
  assert.equal(await query("select count(*) from mr_private.bookings"), "1");
  assert.equal(fixture.state.objects.size, 1);
  let listing = await browserRequest(owner, base);
  const attachment = listing.data.attachments[0];
  assert.equal(attachment.name, filename);
  assert.equal(attachment.size, pdf.length);
  assert.deepEqual(listing.data.attachments.length, 1);
  const filePath = base + "/" + attachment.id;
  for (const page of [owner, manager]) {
    const result = await page.evaluate(async (path) => {
      const res = await fetch(path);
      return [
        res.status,
        res.headers.get("content-disposition"),
        [...new Uint8Array(await res.arrayBuffer())],
      ];
    }, filePath);
    assert.equal(result[0], 200);
    assert.match(result[1], /attachment/);
    assert.deepEqual(Buffer.from(result[2]), pdf);
  }
  const beforeAccess = fixture.state.downloads;
  assert.equal((await browserRequest(other, base)).status, 403);
  assert.equal((await browserRequest(other, filePath)).status, 403);
  assert.equal(fixture.state.downloads, beforeAccess);
  console.log(
    "PASS mobile reservation + lost Storage acknowledgment + UI retry: one booking and one object; owner and assigned manager download identical bytes, unrelated member denied",
  );
  const invalid = await upload(
    owner,
    base,
    "无效.pdf",
    Buffer.from("plain text"),
  );
  assert.ok([400, 415].includes(invalid.status), JSON.stringify(invalid));
  const beforeWrites = fixture.state.uploads;
  const blocked = await upload(other, base, "别人的.pdf", pdf);
  assert.equal(blocked.status, 403);
  const managerWrite = await upload(manager, base, "负责人.pdf", pdf);
  assert.equal(managerWrite.status, 403);
  assert.equal(fixture.state.uploads, beforeWrites);
  const extra = "补充.pdf";
  await owner
    .getByRole("dialog")
    .locator("input[type=file]")
    .setInputFiles({ name: extra, mimeType: "application/pdf", buffer: pdf });
  await owner.getByRole("button", { name: "上传附件", exact: true }).click();
  await owner.getByRole("link", { name: extra, exact: true }).waitFor();
  listing = await browserRequest(owner, base);
  assert.equal(listing.data.attachments.length, 2);
  const freeBusy = (
    await browserRequest(other, "/api/bootstrap")
  ).data.bookings.find((b) => b.id === id);
  assert.ok(freeBusy);
  for (const key of [
    "purpose",
    "contactInfo",
    "contactName",
    "attachments",
    "needs",
  ])
    assert.ok(!(key in freeBusy));
  const colliding = await browserRequest(other, "/api/bookings", {
    ...input,
    requestId: randomUUID(),
  });
  assert.equal(colliding.status, 409);
  const wrong = await browserRequest(
    other,
    "/api/bookings/" + id + "/actions",
    { action: "approve", version: 1 },
  );
  assert.equal(wrong.status, 403);
  console.log(
    "PASS detail supplementary upload, file signature validation, owner-only writes, occupancy privacy, overlapping booking 409, wrong-room approval 403",
  );
  await manager.goto(origin + detail);
  await manager.getByRole("link", { name: filename, exact: true }).waitFor();
  const proposal = await action(
    manager,
    origin,
    id,
    "建议新时段",
    "提交新时段",
    { date, start: "10:00", end: "11:00", note: "协调设备时间" },
  );
  assert.equal(proposal.status, "proposed");
  assert.equal((await upload(owner, base, "已改期.pdf", pdf)).status, 409);
  const occupy = (
    await browserRequest(other, "/api/bootstrap")
  ).data.bookings.find((b) => b.id === id);
  assert.equal(occupy.start, "10:00");
  assert.equal(occupy.end, "11:00");
  const reopened = await session(ownerId, detail);
  assert.equal(new URL(reopened.url()).searchParams.get("booking"), id);
  const approved = await action(reopened, origin, id, "接受新时段", "确认接受");
  assert.equal(approved.status, "approved");
  await other.goto(origin + "/calendar");
  await other.locator(".fc-dayGridMonth-view").waitFor();
  await other.getByRole("button", { name: "周", exact: true }).click();
  await other.locator(".fc-timeGridWeek-view").waitFor();
  await other.getByRole("button", { name: "日", exact: true }).click();
  await other.locator(".fc-timeGridDay-view").waitFor();
  assert.ok(
    !(await other.locator("body").innerText()).includes(input.contactInfo),
  );
  await reopened.goto(origin + detail);
  const cancelled = await action(reopened, origin, id, "取消预约", "确认取消");
  assert.equal(cancelled.status, "cancelled");
  assert.equal(await query("select count(*) from mr_private.slots"), "0");
  console.log(
    "PASS manager proposal → owner re-authenticated deep link → acceptance → cancellation; slot released; FullCalendar month/week/day rendered",
  );
  for (const decision of ["approve", "reject"]) {
    const fresh = await browserRequest(owner, "/api/bookings", {
      ...input,
      requestId: randomUUID(),
    });
    assert.equal(fresh.status, 200);
    const bookingId = fresh.data.id;
    await manager.goto(origin + "/?booking=" + bookingId);
    const result =
      decision === "approve"
        ? await action(manager, origin, bookingId, "通过预约", "确认通过")
        : await action(manager, origin, bookingId, "驳回预约", "确认驳回", {
            note: "场地维护",
          });
    assert.equal(
      result.status,
      decision === "approve" ? "approved" : "rejected",
    );
    if (decision === "approve") {
      assert.equal(
        (
          await browserRequest(
            owner,
            "/api/bookings/" + bookingId + "/actions",
            { action: "cancel", version: 2 },
          )
        ).status,
        200,
      );
    }
  }
  let confirmed = "0";
  for (let i = 0; i < 30; i++) {
    confirmed = await query(
      "select count(*) from mr_private.notifications where sent_at is not null",
    );
    if (confirmed === "9") break;
    await sleep(100);
  }
  assert.equal(confirmed, "9");
  assert.equal(fixture.state.notices.length, 9);
  assert.ok(
    fixture.state.notices.every(
      (n) =>
        [ownerId, managerId].includes(n.touser) &&
        n.textcard?.url.startsWith(origin + "/?booking="),
    ),
  );
  console.log(
    "PASS direct approve, reasoned reject, private WeCom outbox: nine simulated upstream notices acknowledged across three bookings",
  );

  const final = await browserRequest(owner, "/api/bookings", {
    ...input,
    requestId: randomUUID(),
  });
  const finalId = final.data.id;
  const lastBase = "/api/bookings/" + finalId + "/attachments";
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  fixture.state.onObjectWritten = () => {
    started.resolve();
    return resume.promise;
  };
  const uploading = upload(owner, lastBase, "预约变更时的暂存.pdf", pdf);
  let timer;
  try {
    await Promise.race([
      started.promise,
      new Promise((_, fail) => {
        timer = setTimeout(
          () => fail(Error("Storage write did not start")),
          5000,
        );
      }),
    ]);
    const concurrent = await browserRequest(
      manager,
      "/api/bookings/" + finalId + "/actions",
      { action: "approve", version: 1 },
    );
    assert.equal(concurrent.status, 200);
  } finally {
    clearTimeout(timer);
    resume.resolve();
  }
  assert.equal((await uploading).status, 409);
  assert.deepEqual(
    (await browserRequest(owner, lastBase)).data.attachments,
    [],
  );
  assert.equal(fixture.state.objects.size, 3);
  await query(
    "update mr_private.attachments set touched_at=now()-interval '26 hours' where state='staged'",
  );
  const collected = await cleanup();
  assert.match(collected.stdout, /1/);
  assert.equal(fixture.state.objects.size, 2);
  assert.equal((await browserRequest(owner, base)).data.attachments.length, 2);
  console.log(
    "PASS in-flight write versus concurrent approval: finalization denied, staged data hidden, maintenance removes aged object and retains both ready attachments",
  );
}
