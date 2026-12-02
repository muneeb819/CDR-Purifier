import { fail, json } from "@/lib/http";
import { insights } from "@/lib/insights";
import { parseFilters } from "@/lib/stats";

export const dynamic = "force-dynamic";

/** Health / anomaly view: KPIs vs previous period, tiered alerts, buckets. */
export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const floor = Math.max(1, Number(sp.get("floor") ?? 50));
    return json(await insights(parseFilters(sp.get("filters"), sp), floor));
  } catch (e) {
    return fail(e);
  }
}
