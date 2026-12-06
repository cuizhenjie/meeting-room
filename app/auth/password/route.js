import { NextResponse } from "next/server";
import { getServices } from "../../../lib/context.mjs";
import { HttpError } from "../../../lib/data.mjs";
import { handle, jsonObject } from "../../../lib/http.mjs";
import { passwordIdentity } from "../../../lib/password.mjs";
import { sameOrigin } from "../../../lib/session.mjs";
import { safeReturn, setSession } from "../../../lib/tickets.mjs";

export const dynamic = "force-dynamic";
export const POST = (request) =>
  handle(async () => {
    const { cfg, rpc, wecom } = getServices();
    if (wecom) throw new HttpError(403, "请使用企业微信登录");
    sameOrigin(request);
    const input = await jsonObject(request);
    const user = await passwordIdentity(cfg, input);
    await rpc("mr_bootstrap", { p_actor: user });
    const response = NextResponse.json({ next: safeReturn(input.next) });
    setSession(response, user, cfg.sessionSecret, "password");
    return response;
  });
