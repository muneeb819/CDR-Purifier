import { eq } from "drizzle-orm";
import { db } from "@/db";
import { apiKeys } from "@/db/schema";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/** Revoke a key (kept for the audit trail). */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const res = await db.update(apiKeys).set({ revoked: true }).where(eq(apiKeys.id, id)).returning({ name: apiKeys.name });
  if (!res.length) return Response.json({ error: "not found" }, { status: 404 });
  await audit(req, "apikey.revoked", { id, name: res[0].name });
  return Response.json({ ok: true });
}
