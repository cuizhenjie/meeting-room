import { requirePageSession } from "../../../lib/session.mjs";
import { isCalendarDay } from "../../../lib/tickets.mjs";
import Workspace from "../../../components/Workspace";

export const dynamic = "force-dynamic";
export default async function RoomPage({ params, searchParams }) {
  const { id } = await params;
  const { date } = await searchParams;
  const day = isCalendarDay(date) ? date : null;
  await requirePageSession(
    "/rooms/" + encodeURIComponent(id) + (day ? "?date=" + day : ""),
  );
  return <Workspace initialRoom={id} initialDate={day} />;
}
