import { NextResponse } from "next/server";
import { handle } from "../../../lib/http.mjs";
import { sameOrigin } from "../../../lib/session.mjs";
import { cookieOptions, FLOW, SESSION } from "../../../lib/tickets.mjs";

export function POST(request) {
  return handle(() => {
    sameOrigin(request);
    const response = new NextResponse(null, {
      status: 303,
      headers: { Location: "/auth/login" },
    });
    for (const name of [SESSION, FLOW]) {
      response.cookies.set(name, "", { ...cookieOptions, maxAge: 0 });
    }
    return response;
  });
}
