import { fail, json } from "@/lib/http";
import { parseFilters, timeseries } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const bucket = sp.get("bucket") ?? "day";
    return json({ bucket, rows: await timeseries(bucket, parseFilters(sp.get("filters"), sp), Number(sp.get("limit") ?? 500)) });
  } catch (e) {
    return fail(e);
  }
}
