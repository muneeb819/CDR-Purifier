import { db } from "@/db";
import { cdrs } from "@/db/schema";
import { desc } from "drizzle-orm";
import { fail, json } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Most recent CDRs from storage (works across restarts). */
export async function GET(req: Request) {
  try {
    const n = Math.min(1000, Number(new URL(req.url).searchParams.get("n") ?? 50));
    const rows = await db.select().from(cdrs).orderBy(desc(cdrs.id)).limit(n);
    return json({ count: rows.length, records: rows.map((r) => ({ ...r, raw: undefined })) });
  } catch (e) {
    return fail(e);
  }
}
