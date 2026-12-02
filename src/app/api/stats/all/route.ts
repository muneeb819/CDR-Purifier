import { fail, json } from "@/lib/http";
import { parseFilters, statsAll } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    return json(await statsAll(parseFilters(sp.get("filters"), sp)));
  } catch (e) {
    return fail(e);
  }
}
