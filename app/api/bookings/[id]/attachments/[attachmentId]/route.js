import { getServices } from "../../../../../../lib/context.mjs";
import { actorFor } from "../../../../../../lib/session.mjs";
import { handle } from "../../../../../../lib/http.mjs";
import { downloadFile } from "../../../../../../lib/attachments.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request, { params }) {
  return handle(async () => {
    const actor = await actorFor(request),
      { id, attachmentId } = await params;
    return downloadFile(getServices(), actor, id, attachmentId);
  });
}
