import { mutate } from "../../../../../lib/mutation.mjs";
export async function POST(request, { params }) {
  const { id } = await params;
  return mutate(request, id);
}
