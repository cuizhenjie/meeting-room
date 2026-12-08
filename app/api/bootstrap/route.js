import { getServices } from "../../../lib/context.mjs";
import { actorFor } from "../../../lib/session.mjs";
import { handle } from "../../../lib/http.mjs";

export const dynamic = "force-dynamic";
export const GET = (request) =>
  handle(async () =>
    getServices().rpc("mr_bootstrap", { p_actor: await actorFor(request) }),
  );
