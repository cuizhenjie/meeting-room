import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getServices } from "../../../lib/context.mjs";
import {
  FLOW,
  safeReturn,
  sign,
  cookieOptions,
} from "../../../lib/tickets.mjs";

export const dynamic = "force-dynamic";
export function GET(request) {
  const { cfg, wecom } = getServices();
  const back = safeReturn(request.nextUrl.searchParams.get("next"));
  if (!wecom) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: "/auth/login?next=" + encodeURIComponent(back),
        "Cache-Control": "private, no-store",
      },
    });
  }
  const nonce = randomBytes(24).toString("hex");
  const response = NextResponse.redirect(wecom.authorizeUrl(nonce), 302);
  response.cookies.set(
    FLOW,
    sign(
      { kind: "oauth", corp: cfg.corpId, nonce, back, exp: Date.now() + 600000 },
      cfg.sessionSecret,
    ),
    { ...cookieOptions, maxAge: 600 },
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}
