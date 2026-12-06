import { NextResponse } from "next/server";
import { getServices } from "../../../lib/context.mjs";
import { HttpError } from "../../../lib/data.mjs";
import { handle } from "../../../lib/http.mjs";
import {
  FLOW,
  SESSION,
  cookieOptions,
  equal,
  safeReturn,
  sessionSeconds,
  sign,
  verify,
} from "../../../lib/tickets.mjs";

export const dynamic = "force-dynamic";
export async function GET(request) {
  const { cfg, rpc, wecom } = getServices();
  const response = await handle(async () => {
    const query = request.nextUrl.searchParams;
    const flow = verify(
      request.cookies.get(FLOW)?.value,
      "oauth",
      cfg.sessionSecret,
    );
    const code = query.get("code");
    if (
      !flow ||
      !equal(flow.nonce, query.get("state")) ||
      !code ||
      code.length > 1024
    ) {
      throw new HttpError(403, "企微授权已失效，请从群内应用入口重新打开");
    }
    let user;
    try {
      user = await wecom.identity(code);
    } catch {
      throw new HttpError(403, "无法识别企业成员，请在企业微信内重新打开");
    }
    await rpc("mr_bootstrap", { p_actor: user });
    const next = NextResponse.redirect(
      new URL(safeReturn(flow.back), cfg.publicOrigin),
      302,
    );
    next.cookies.set(
      SESSION,
      sign(
        { kind: "session", user, exp: Date.now() + sessionSeconds * 1000 },
        cfg.sessionSecret,
      ),
      { ...cookieOptions, maxAge: sessionSeconds },
    );
    return next;
  });
  // Keep the state cookie only until callback processing has ended.
  response.headers.append(
    "Set-Cookie",
    FLOW + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
  );
  return response;
}
