import Workspace from "../../components/Workspace";
import { isCalendarDay } from "../../lib/tickets.mjs";

export const dynamic = "force-dynamic";
export const metadata = { title: "访客预约 · 集智 AI" };

export default async function GuestPage({ searchParams }) {
  const { room, date } = await searchParams;
  return (
    <Workspace
      guest
      initialRoom={typeof room === "string" ? room : null}
      initialDate={isCalendarDay(date) ? date : null}
    />
  );
}
