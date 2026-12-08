import { NextResponse } from "next/server";
import { getServices } from "./context.mjs";
import { HttpError } from "./data.mjs";
import { GUEST, guestKey, guestSeconds, issueGuestTicket } from "./guest-ticket.mjs";
import { handle, jsonObject } from "./http.mjs";
import { sendPendingNoticesAfterResponse } from "./mutation.mjs";
import { sameOrigin } from "./session.mjs";
import { cookieOptions } from "./tickets.mjs";

export function guestBootstrap(request) {
  return handle(async () => {
    const { cfg, rpc } = getServices();
    let key = guestKey(request.cookies.get(GUEST)?.value, cfg.sessionSecret);
    let ticket;
    if (!key) {
      ticket = issueGuestTicket(cfg.sessionSecret);
      key = guestKey(ticket, cfg.sessionSecret);
    }
    const snapshot = await rpc("mr_guest_bootstrap", { p_guest: key });
    const response = NextResponse.json(snapshot);
    if (ticket)
      response.cookies.set(GUEST, ticket, { ...cookieOptions, maxAge: guestSeconds });
    return response;
  });
}

export function guestMutation(request, id = null) {
  return handle(async () => {
    sameOrigin(request);
    const { cfg, rpc } = getServices();
    const key = guestKey(request.cookies.get(GUEST)?.value, cfg.sessionSecret);
    if (!key)
      throw new HttpError(401, "访客凭证已失效，请刷新访客预约页面后重试");
    const payload = await jsonObject(request);
    const result = await rpc("mr_guest_mutate", {
      p_guest: key,
      p_id: id,
      p_payload: payload,
      p_wecom_corp: cfg.corpId,
    });
    sendPendingNoticesAfterResponse();
    return result;
  });
}
