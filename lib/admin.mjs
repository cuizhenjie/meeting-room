import { redirect } from "next/navigation";
import { getServices } from "./context.mjs";
import { HttpError } from "./data.mjs";
import { requirePageSession } from "./session.mjs";

export async function requireAdminPage() {
  const actor = await requirePageSession("/admin");
  try {
    return await getServices().rpc("mr_admin_snapshot", { p_actor: actor });
  } catch (error) {
    if (error instanceof HttpError && error.status === 403) {
      redirect("/?access=admin");
    }
    throw error;
  }
}
