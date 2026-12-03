import { desc } from "drizzle-orm";
import { db } from "@/db";
import { auditLog } from "@/db/schema";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const limit = Math.min(1000, Math.max(1, Number(new URL(req.url).searchParams.get("limit") ?? 200)));
  const rows = await db.select().from(auditLog).orderBy(desc(auditLog.at)).limit(limit);
  return Response.json({ events: rows });
}
