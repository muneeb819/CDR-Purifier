import { db } from "@/db";
import { cdrs } from "@/db/schema";
import { eq } from "drizzle-orm";
import { fail, json } from "@/lib/http";

export const dynamic = "force-dynamic";

/** DELETE /api/data[?source=sample] — wipe stored CDRs (optionally one source only). */
export async function DELETE(req: Request) {
  try {
    const source = new URL(req.url).searchParams.get("source");
    const res = source
      ? await db.delete(cdrs).where(eq(cdrs.source, source)).returning({ id: cdrs.id })
      : await db.delete(cdrs).returning({ id: cdrs.id });
    return json({ deleted: res.length });
  } catch (e) {
    return fail(e);
  }
}
