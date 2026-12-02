import { json } from "@/lib/http";
import { SOURCE_KINDS } from "@/lib/sources";

export const dynamic = "force-dynamic";

export async function GET() {
  return json({ kinds: SOURCE_KINDS });
}
