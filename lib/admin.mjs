import { redirect } from "next/navigation";
import { getServices } from "./context.mjs";
import { HttpError } from "./data.mjs";
import { requirePageSession } from "./session.mjs";

export function adminDashboard(actor) {
  const { cfg, rpc } = getServices();
  return rpc("mr_admin_dashboard", { p_actor: actor, p_corp: cfg.corpId });
}

export async function requireAdminPage() {
  const actor = await requirePageSession("/admin");
  try {
    return await adminDashboard(actor);
  } catch (error) {
    if (error instanceof HttpError && error.status === 403) {
      redirect("/?access=admin");
    }
    throw error;
  }
}
