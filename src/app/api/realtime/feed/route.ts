import { busCounters, recentEvents } from "@/lib/bus";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

/** In-memory live feed buffer (events since process start). */
export async function GET(req: Request) {
  const n = Math.min(1000, Number(new URL(req.url).searchParams.get("n") ?? 100));
  return json({ counters: busCounters(), events: recentEvents(n) });
}
