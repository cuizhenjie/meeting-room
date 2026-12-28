import { adminDashboard } from "../../../lib/admin.mjs";
import { getServices } from "../../../lib/context.mjs";
import { handle, jsonObject } from "../../../lib/http.mjs";
import { sendPendingNoticesAfterResponse } from "../../../lib/mutation.mjs";
import { actorFor, sameOrigin } from "../../../lib/session.mjs";

export const dynamic = "force-dynamic";

export function GET(request) {
  return handle(async () => {
    const actor = await actorFor(request);
    return adminDashboard(actor);
  });
}

export function POST(request) {
  return handle(async () => {
    const actor = await actorFor(request);
    sameOrigin(request);
    const payload = await jsonObject(request);
    const { rpc, cfg } = getServices();
    const result = await rpc("mr_admin_mutate_with_channel", {
      p_wecom_corp: cfg.corpId,
      p_actor: actor,
      p_payload: payload,
    });
    if (payload.action === "room.save" && payload.version > 0) {
      sendPendingNoticesAfterResponse();
    }
    return result;
  });
}
