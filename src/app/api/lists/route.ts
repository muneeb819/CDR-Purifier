import { json } from "@/lib/http";
import { listFiles } from "@/lib/lists";

export const dynamic = "force-dynamic";

export async function GET() {
  return json({ files: listFiles() });
}
