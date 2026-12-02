import { fail, json } from "@/lib/http";
import { realtimeRate } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const d = Number(new URL(req.url).searchParams.get("window_days") ?? 1);
    return json(await realtimeRate(d > 0 ? d : 1));
  } catch (e) {
    return fail(e);
  }
}
