import { db } from "@/db";
import { cdrs } from "@/db/schema";
import { eq } from "drizzle-orm";
import { fail, json } from "@/lib/http";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/** DELETE /api/data?confirm=DELETE[&source=sample] — wipe stored CDRs (admin only; optionally one source). */
export async function DELETE(req: Request) {
  try {
    const u = new URL(req.url);
    if (u.searchParams.get("confirm") !== "DELETE") {
      return json({ error: "add ?confirm=DELETE to wipe stored CDRs" }, 400);
    }
    const source = u.searchParams.get("source");
    const res = source
      ? await db.delete(cdrs).where(eq(cdrs.source, source)).returning({ id: cdrs.id })
      : await db.delete(cdrs).returning({ id: cdrs.id });
    await audit(req, "data.deleted", { source: source ?? "(all)", deleted: res.length });
    return json({ deleted: res.length });
  } catch (e) {
    return fail(e);
  }
}
