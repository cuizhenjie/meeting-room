import Workspace from "../components/Workspace";
import { getServices } from "../lib/context.mjs";
import { requirePageSession } from "../lib/session.mjs";

export const dynamic = "force-dynamic";
export default async function Home({ searchParams }) {
  const query = await searchParams;
  const value = query?.booking;
  const booking =
    typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value)
      ? value
      : null;
  await requirePageSession(
    booking ? "/?booking=" + encodeURIComponent(booking) : "/",
  );
  return (
    <Workspace
      passwordLogin={!getServices().cfg.wecomEnabled}
      initialBooking={booking}
      adminDenied={query?.access === "admin"}
    />
  );
}
