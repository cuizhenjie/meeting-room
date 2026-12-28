import { createHmac, timingSafeEqual } from "node:crypto";

export const SESSION = "__Host-room_session",
  FLOW = "__Host-room_flow";
export const sessionSeconds = 8 * 3600;
export const cookieOptions = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "lax",
};
export function isCalendarDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T12:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
export function safeReturn(value) {
  if (value === "/calendar" || value === "/admin") return value;
  if (typeof value === "string" && value.startsWith("/rooms/") && value.length <= 1200) {
    const match = /^\/rooms\/([^/?#]+)(?:\?date=(\d{4}-\d{2}-\d{2}))?$/u.exec(value);
    if (!match || (match[2] && !isCalendarDay(match[2]))) return "/";
    try {
      const id = decodeURIComponent(match[1]);
      if (id && id !== "." && id !== ".." && !/[\/\\?#\u0000-\u001f\u007f]/u.test(id)) {
        return "/rooms/" + encodeURIComponent(id) + (match[2] ? "?date=" + match[2] : "");
      }
    } catch {
      return "/";
    }
  }
  return typeof value === "string" &&
    /^\/\?booking=[A-Za-z0-9_-]{1,100}$/.test(value)
    ? value
    : "/";
}
export function equal(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function sign(payload, key) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return (
    body + "." + createHmac("sha256", key).update(body).digest("base64url")
  );
}
export function verify(token, kind, key, now = Date.now()) {
  if (typeof token !== "string" || token.length > 4096) return null;
  const [body, sig, extra] = token.split(".");
  if (
    !body ||
    !sig ||
    extra !== undefined ||
    !equal(sig, createHmac("sha256", key).update(body).digest("base64url"))
  )
    return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString());
    if (data.kind !== kind || !Number.isFinite(data.exp) || data.exp <= now)
      return null;
    return data;
  } catch {
    return null;
  }
}

export function sessionClaims(value, sessionSecret, provider) {
  const session = verify(value, "session", sessionSecret);
  if (typeof session?.user !== "string" || !session.user) return null;
  if (session.provider !== provider) return null;
  if (typeof session.externalId !== "string" || !session.externalId) return null;
  if (provider === "password" && (typeof session.sessionId !== "string" || !session.sessionId)) return null;
  return session;
}

export function setSession(response, user, sessionSecret, provider, externalId, sessionId) {
  response.cookies.set(
    SESSION,
    sign({ kind: "session", user, provider, externalId, sessionId, exp: Date.now() + sessionSeconds * 1000 }, sessionSecret),
    { ...cookieOptions, maxAge: sessionSeconds },
  );
}
