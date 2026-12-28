import { getServices } from "../../../../../lib/context.mjs";
import { handle } from "../../../../../lib/http.mjs";
import { actorFor } from "../../../../../lib/session.mjs";

export const dynamic = "force-dynamic";

export function GET(request, { params }) {
  return handle(async () => {
    const actor = await actorFor(request);
    const { id } = await params;
    return getServices().rpc("mr_review_detail", { p_actor: actor, p_id: id });
  });
}
