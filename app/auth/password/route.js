import { NextResponse } from "next/server";
import { getServices } from "../../../lib/context.mjs";
import { HttpError } from "../../../lib/data.mjs";
import { handle, jsonObject } from "../../../lib/http.mjs";
import { passwordIdentity, passwordMember } from "../../../lib/password.mjs";
import { sameOrigin } from "../../../lib/session.mjs";
import { safeReturn, setSession } from "../../../lib/tickets.mjs";

export const dynamic = "force-dynamic";
export const POST = (request) =>
  handle(async () => {
    const { cfg, rpc, wecom } = getServices();
    if (wecom) throw new HttpError(403, "请使用企业微信登录");
    sameOrigin(request);
    const input = await jsonObject(request);
    const { authId, sessionId } = await passwordIdentity(cfg, input);
    const user = await passwordMember(rpc, authId, sessionId);
    const response = NextResponse.json({ next: safeReturn(input.next) });
    setSession(response, user, cfg.sessionSecret, "password", authId, sessionId);
    return response;
  });
