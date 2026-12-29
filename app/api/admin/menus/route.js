import { setAdminMenus } from "../../../../lib/admin-menus.mjs";
import { getServices } from "../../../../lib/context.mjs";
import { handle, jsonObject } from "../../../../lib/http.mjs";
import { actorFor, sameOrigin } from "../../../../lib/session.mjs";

export const dynamic = "force-dynamic";

export function POST(request) {
  return handle(async () => {
    const actor = await actorFor(request);
    sameOrigin(request);
    return setAdminMenus(getServices(), actor, await jsonObject(request));
  });
}
