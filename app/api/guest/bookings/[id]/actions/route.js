import { guestMutation } from "../../../../../../lib/guest.mjs";

export async function POST(request, { params }) {
  const { id } = await params;
  return guestMutation(request, id);
}
