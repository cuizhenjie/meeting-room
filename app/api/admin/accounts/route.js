import { NextResponse } from "next/server";
import { manageAccount } from "../../../../lib/admin-accounts.mjs";
import { getServices } from "../../../../lib/context.mjs";
import { handle, jsonObject } from "../../../../lib/http.mjs";
import { actorFor, sameOrigin } from "../../../../lib/session.mjs";
import { cookieOptions, SESSION } from "../../../../lib/tickets.mjs";

export const dynamic = "force-dynamic";

export function POST(request) {
  return handle(async () => {
    const actor = await actorFor(request);
    sameOrigin(request);
    const result = await manageAccount(getServices(), actor, await jsonObject(request));
    const response = NextResponse.json(result);
    if (result.reauthenticate)
      response.cookies.set(SESSION, "", { ...cookieOptions, maxAge: 0 });
    return response;
  });
}
