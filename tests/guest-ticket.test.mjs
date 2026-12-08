import assert from "node:assert/strict";
import { test } from "node:test";
import { guestKey, guestSeconds, issueGuestTicket } from "../lib/guest-ticket.mjs";
import { sign, verify } from "../lib/tickets.mjs";

test("guest receipt isolates browsers and signing domains", () => {
  const secret = "fixture-only-example";
  const ticket = issueGuestTicket(secret);
  const key = guestKey(ticket, secret);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(guestKey(ticket, secret), key);
  assert.notEqual(guestKey(issueGuestTicket(secret), secret), key);
  assert.notEqual(verify(ticket, "guest", secret).nonce, key);
  assert.equal(verify(ticket, "session", secret), null);
  assert.equal(guestKey(ticket, "another-secret"), null);
  assert.equal(guestKey(ticket, secret, Date.now() + guestSeconds * 1000 + 1), null);
  assert.equal(guestKey(sign({ kind: "session", exp: Date.now() + 1000, nonce: key }, secret), secret), null);
  assert.equal(guestKey(sign({ kind: "guest", exp: Date.now() + 1000, nonce: "short" }, secret), secret), null);
});
