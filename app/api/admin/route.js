import { getServices } from "../../../lib/context.mjs";
import { handle, jsonObject } from "../../../lib/http.mjs";
import { sendPendingNoticesAfterResponse } from "../../../lib/mutation.mjs";
import { actorFor, sameOrigin } from "../../../lib/session.mjs";

export const dynamic = "force-dynamic";

export function GET(request) {
  return handle(() => {
    const actor = actorFor(request);
    return getServices().rpc("mr_admin_snapshot", { p_actor: actor });
  });
}

export function POST(request) {
  return handle(async () => {
    const actor = actorFor(request);
    sameOrigin(request);
    const payload = await jsonObject(request);
    const result = await getServices().rpc("mr_admin_mutate", {
      p_actor: actor,
      p_payload: payload,
    });
    if (payload.action === "room.save" && payload.version > 0) {
      sendPendingNoticesAfterResponse();
    }
    return result;
  });
}
