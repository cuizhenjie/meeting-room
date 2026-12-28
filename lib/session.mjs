import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServices } from "./context.mjs";
import { HttpError } from "./data.mjs";
import { passwordMember } from "./password.mjs";
import { safeReturn, SESSION, sessionClaims } from "./tickets.mjs";

async function readUser(value) {
  const { cfg, wecom, rpc } = getServices();
  const provider = wecom ? "wecom:" + cfg.corpId : "password";
  const claims = sessionClaims(value, cfg.sessionSecret, provider);
  if (!claims) return null;
  try {
    const current = wecom
      ? await rpc("mr_wecom_actor", { p_corp: cfg.corpId, p_userid: claims.externalId })
      : await passwordMember(rpc, claims.externalId, claims.sessionId);
    return current === claims.user ? current : null;
  } catch (error) {
    if (error instanceof HttpError && error.status === 403) return null;
    throw error;
  }
}
export async function actorFor(request) {
  const user = await readUser(request.cookies.get(SESSION)?.value);
  if (!user) throw new HttpError(401, "请重新登录会议室预约");
  return user;
}
export function sameOrigin(request) {
  const origin = request.headers.get("origin");
  const configured = getServices().cfg.publicOrigin;
  if (configured) {
    if (origin === configured) return;
  } else if (origin) {
    // A TLS reverse proxy may connect to Next over HTTP. Use the original Host it preserves.
    const url = URL.canParse(origin) ? new URL(origin) : null;
    if (url && url.origin === origin && url.host === request.headers.get("host")) {
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (url.protocol === "https:" || (local && url.protocol === "http:")) return;
    }
  }
  throw new HttpError(403, "请从本应用提交");
}
export async function requirePageSession(back = "/") {
  const user = await readUser((await cookies()).get(SESSION)?.value);
  if (!user)
    redirect("/auth/login?next=" + encodeURIComponent(safeReturn(back)));
  return user;
}
