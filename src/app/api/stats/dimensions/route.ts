import { json } from "@/lib/http";
import { DIMENSIONS } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET() {
  return json({ dimensions: Object.keys(DIMENSIONS), buckets: ["day", "hour", "minute", "weekday"] });
}
