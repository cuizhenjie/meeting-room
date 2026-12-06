import { after } from "next/server";
import { getServices } from "./context.mjs";
import { drainNotifications } from "./data.mjs";
import { handle, jsonObject } from "./http.mjs";
import { actorFor, sameOrigin } from "./session.mjs";

export function sendPendingNoticesAfterResponse() {
  const { rpc, wecom } = getServices();
  if (!wecom) return;
  after(async () => {
    try {
      await drainNotifications(rpc, wecom);
    } catch {
      console.error("变更已保存，待发通知可用 npm run notify 补送");
    }
  });
}

export function mutate(request, bookingId = null) {
  return handle(async () => {
    const actor = actorFor(request);
    sameOrigin(request);
    const payload = await jsonObject(request);
    const result = await getServices().rpc("mr_mutate", {
      p_actor: actor,
      p_id: bookingId,
      p_payload: payload,
    });
    sendPendingNoticesAfterResponse();
    return result;
  });
}
