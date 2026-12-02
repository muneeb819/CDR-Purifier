import { json } from "@/lib/http";
import { listReports } from "@/lib/reports";

export const dynamic = "force-dynamic";

export async function GET() {
  return json({ reports: listReports() });
}
