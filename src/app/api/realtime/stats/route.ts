import { busCounters } from "@/lib/bus";
import { fail, json } from "@/lib/http";
import { realtimeRate, summary } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [last_hour, rate] = await Promise.all([
      summary({ since: new Date(Date.now() - 3600_000).toISOString() }),
      realtimeRate(1),
    ]);
    return json({ bus: busCounters(), last_hour, rate });
  } catch (e) {
    return fail(e);
  }
}
