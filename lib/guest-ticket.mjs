import { createHash, randomBytes } from "node:crypto";
import { sign, verify } from "./tickets.mjs";

export const GUEST = "__Host-room_guest";
export const guestSeconds = 30 * 24 * 3600;

export function issueGuestTicket(secret) {
  return sign({
    kind: "guest",
    nonce: randomBytes(32).toString("hex"),
    exp: Date.now() + guestSeconds * 1000,
  }, secret);
}

export function guestKey(ticket, secret, now) {
  const data = verify(ticket, "guest", secret, now);
  if (typeof data?.nonce !== "string" || !/^[a-f0-9]{64}$/.test(data.nonce))
    return null;
  // Database rows store only the digest. Never expose it through a browser response.
  return createHash("sha256").update(data.nonce).digest("hex");
}
