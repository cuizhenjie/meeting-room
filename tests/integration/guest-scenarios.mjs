import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { query } from "./gateway.mjs";

export async function runGuestScenarios({ session, origin }) {
  await query(`insert into mr_private.rooms(id,name,site,location,capacity) values
    ('guest-ui-room','访客预约验收室','访客验收','201',8);
    insert into mr_private.room_managers(room_id,userid) values ('guest-ui-room','replace_manager_a')`);
  const guests = await Promise.all([session(null, "/guest", true), session(null, "/guest")]);
  const clients = guests.map((page) => page.context().request);
  const guestUrl = origin + "/api/guest";
  const headers = { Origin: origin };
  const post = (client, path, data) => client.post(guestUrl + path, { headers, data });
  const snapshot = async (client) => {
    const response = await client.get(guestUrl + "/bootstrap");
    assert.equal(response.status(), 200);
    return response.json();
  };
  try {
    for (const [i, page] of guests.entries()) {
      assert.equal(new URL(page.url()).pathname, "/guest");
      assert.equal((await snapshot(clients[i])).user.isGuest, true);
      const cookies = await page.context().cookies();
      const guest = cookies.find((c) => c.name === "__Host-room_guest");
      assert.ok(guest?.httpOnly && guest.secure && guest.sameSite === "Lax");
      assert.ok(!cookies.some((c) => c.name === "__Host-room_session"));
    }
    const requestId = randomUUID();
    const form = {
      requestId, roomId: "guest-ui-room", date: new Date(Date.now() + 8 * 86400000).toISOString().slice(0,10),
      start: "14:00", end: "15:00", contactName: "访客验收甲", contactInfo: "访客分机212",
      purpose: "访客预约隐私回归", needs: "白板", people: 2,
    };
    assert.equal((await clients[0].post(guestUrl + "/bookings", {
      headers: { Origin: "https://other.example" }, data: form,
    })).status(), 403);
    assert.equal((await post(clients[0], "/bookings", { ...form, contactName: "  " })).status(), 400);
    // Two independent HTTP requests, two browser proofs, two database transactions.
    const raced = await Promise.all(clients.map((client) => post(client, "/bookings", form)));
    assert.deepEqual(raced.map((r) => r.status()).sort(), [200,409]);
    const index = raced.findIndex((r) => r.status() === 200);
    const owner = clients[index], other = clients[1-index];
    const item = await raced[index].json();
    assert.ok(item.id && item.status === "pending");
    const again = await post(owner, "/bookings", form);
    assert.deepEqual(await again.json(), item);
    const mine = (await snapshot(owner)).bookings.find((b) => b.id === item.id);
    assert.equal(mine.contactInfo, form.contactInfo);
    const busy = (await snapshot(other)).bookings.find((b) => b.roomId === form.roomId);
    assert.equal(busy.status, "busy");
    assert.notEqual(busy.id, item.id);
    assert.deepEqual(Object.keys(busy).sort(), ["date","end","id","roomId","start","status"]);
    const action = "/bookings/" + item.id + "/actions";
    assert.equal((await post(other, action, { action: "cancel", version: 1 })).status(), 403);
    assert.equal((await post(owner, action, { action: "approve", version: 1 })).status(), 403);
    assert.equal((await owner.get(origin + "/api/admin")).status(), 401);
    assert.equal((await owner.get(origin + "/api/bookings/" + item.id + "/attachments")).status(), 401);
    // The fixture reviewer makes a normal proposal; the visitor follows it from the same browser.
    assert.match(item.id, /^[a-f0-9-]{36}$/);
    await query("select public.mr_mutate('replace_manager_a','" + item.id + "'," +
      "jsonb_build_object('action','propose','version',1,'date','" + form.date +
      "','start','16:00','end','16:30','note','换至稍晚时段'))");
    assert.equal((await (await post(owner, action, { action: "accept", version: 2 })).json()).status, "approved");
    assert.equal((await (await post(owner, action, { action: "cancel", version: 3 })).json()).status, "cancelled");
    assert.equal((await owner.post(origin + "/auth/logout?guest=1", { headers, maxRedirects: 0 })).status(), 303);
    assert.equal((await post(owner, action, { action: "cancel", version: 4 })).status(), 401);
    const nextGuest = await snapshot(owner);
    assert.ok(!nextGuest.bookings.some((b) => b.id === item.id));
    console.log("PASS guest HTTPS cookie, simultaneous booking exclusion, idempotency, private receipt, role isolation, reschedule and logout");
  } finally {
    await Promise.all(guests.map((page) => page.context().close()));
  }
}
