import Monthly from "../../components/Monthly";
import { requirePageSession } from "../../lib/session.mjs";

export const dynamic = "force-dynamic";
export default async function CalendarPage() {
  await requirePageSession("/calendar");
  return <Monthly />;
}
