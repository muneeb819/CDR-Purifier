import { desc } from "drizzle-orm";
import { db } from "@/db";
import { KEY_ROLES, apiKeys, type KeyRole } from "@/db/schema";
import { actorOf, newApiKey } from "@/lib/auth";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = await db
    .select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, role: apiKeys.role, revoked: apiKeys.revoked, created_at: apiKeys.createdAt, created_by: apiKeys.createdBy, last_used_at: apiKeys.lastUsedAt })
    .from(apiKeys)
    .orderBy(desc(apiKeys.createdAt));
  return Response.json({ keys: rows });
}

/** Create a key. The plaintext key is returned once and never stored. */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { name?: string; role?: string };
  const name = String(b.name ?? "").trim();
  const role = (b.role ?? "ingest") as KeyRole;
  if (!name) return Response.json({ error: "name required" }, { status: 400 });
  if (!KEY_ROLES.includes(role)) return Response.json({ error: `role must be one of ${KEY_ROLES.join(", ")}` }, { status: 400 });
  const k = newApiKey();
  const [row] = await db
    .insert(apiKeys)
    .values({ name, role, keyHash: k.hash, prefix: k.prefix, createdBy: actorOf(req) })
    .returning({ id: apiKeys.id });
  await audit(req, "apikey.created", { name, role, prefix: k.prefix });
  return Response.json({ id: row.id, name, role, key: k.key, note: "Copy this key now; it will not be shown again." });
}
