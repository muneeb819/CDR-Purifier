import { fail, json } from "@/lib/http";
import { parseFilters, pastDays } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const f = parseFilters(sp.get("filters"), sp);
    delete f.past_days;
    return json(await pastDays(Number(sp.get("days") ?? 7), f));
  } catch (e) {
    return fail(e);
  }
}
