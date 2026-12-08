import { NextResponse } from "next/server";
import { handle } from "../../../lib/http.mjs";
import { sameOrigin } from "../../../lib/session.mjs";
import { cookieOptions, FLOW, SESSION } from "../../../lib/tickets.mjs";
import { GUEST } from "../../../lib/guest-ticket.mjs";

export function POST(request) {
  return handle(() => {
    sameOrigin(request);
    const response = new NextResponse(null, {
      status: 303,
      headers: { Location: "/auth/login" },
    });
    const names = request.nextUrl.searchParams.get("guest") === "1"
      ? [GUEST]
      : [SESSION, FLOW];
    for (const name of names) {
      response.cookies.set(name, "", { ...cookieOptions, maxAge: 0 });
    }
    return response;
  });
}
