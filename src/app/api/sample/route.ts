import { fail, json } from "@/lib/http";
import { ingestRecords } from "@/lib/pipeline";
import { generateSample } from "@/lib/sample";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const u = new URL(req.url);
    const count = Math.min(20000, Math.max(10, Number(u.searchParams.get("count") ?? 1500)));
    const days = Math.min(90, Math.max(1, Number(u.searchParams.get("days") ?? 7)));
    const rows = generateSample(count, days);
    return json(await ingestRecords(rows, { source: "sample" }));
  } catch (e) {
    return fail(e);
  }
}
