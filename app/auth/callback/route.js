import { NextResponse } from "next/server";
import { getServices } from "../../../lib/context.mjs";
import { HttpError } from "../../../lib/data.mjs";
import { handle } from "../../../lib/http.mjs";
import {
  FLOW,
  equal,
  safeReturn,
  setSession,
  verify,
} from "../../../lib/tickets.mjs";

export const dynamic = "force-dynamic";
export async function GET(request) {
  const { cfg, rpc, wecom } = getServices();
  const response = await handle(async () => {
    if (!wecom) throw new HttpError(403, "企业微信登录未启用");
    const query = request.nextUrl.searchParams;
    const flow = verify(
      request.cookies.get(FLOW)?.value,
      "oauth",
      cfg.sessionSecret,
    );
    const code = query.get("code");
    if (
      !flow || flow.corp !== cfg.corpId ||
      !equal(flow.nonce, query.get("state")) ||
      !code ||
      code.length > 1024
    ) {
      throw new HttpError(403, "企微授权已失效，请从群内应用入口重新打开");
    }
    let userId;
    try {
      userId = await wecom.identity(code);
    } catch {
      throw new HttpError(403, "无法识别企业成员，请在企业微信内重新打开");
    }
    const user = await rpc("mr_wecom_actor", { p_corp: cfg.corpId, p_userid: userId });
    const next = NextResponse.redirect(
      new URL(safeReturn(flow.back), cfg.publicOrigin),
      302,
    );
    setSession(next, user, cfg.sessionSecret, "wecom:" + cfg.corpId, userId);
    return next;
  });
  // Keep the state cookie only until callback processing has ended.
  response.headers.append(
    "Set-Cookie",
    FLOW + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
  );
  return response;
}
