import { ACTOR_HEADER, ROLE_HEADER } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return Response.json({ name: req.headers.get(ACTOR_HEADER), role: req.headers.get(ROLE_HEADER) });
}
