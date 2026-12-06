import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServices } from "./context.mjs";
import { HttpError } from "./data.mjs";
import { safeReturn, SESSION, verify } from "./tickets.mjs";

function readUser(value) {
  const session = verify(value, "session", getServices().cfg.sessionSecret);
  return typeof session?.user === "string" && session.user
    ? session.user
    : null;
}
export function actorFor(request) {
  const user = readUser(request.cookies.get(SESSION)?.value);
  if (!user) throw new HttpError(401, "会话已到期，请从企业微信重新打开");
  return user;
}
export function sameOrigin(request) {
  if (request.headers.get("origin") !== getServices().cfg.publicOrigin)
    throw new HttpError(403, "请从本应用提交");
}
export async function requirePageSession(back = "/") {
  const user = readUser((await cookies()).get(SESSION)?.value);
  if (!user)
    redirect("/auth/start?next=" + encodeURIComponent(safeReturn(back)));
  return user;
}
