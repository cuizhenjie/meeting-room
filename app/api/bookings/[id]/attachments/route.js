import { getServices } from "../../../../../lib/context.mjs";
import { actorFor, sameOrigin } from "../../../../../lib/session.mjs";
import { handle } from "../../../../../lib/http.mjs";
import { parseUpload, saveFile } from "../../../../../lib/attachments.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request, { params }) {
  return handle(async () => {
    const actor = await actorFor(request),
      { id } = await params;
    const { rpc } = getServices();
    return rpc("mr_attachment_read", {
      p_actor: actor,
      p_booking: id,
      p_attachment: null,
    });
  });
}

export function POST(request, { params }) {
  return handle(async () => {
    await sameOrigin(request);
    const actor = await actorFor(request),
      { id } = await params;
    const upload = await parseUpload(request);
    return saveFile(getServices(), actor, id, upload);
  });
}
