import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { actorOf, hashPassword, passwordProblem, verifyPassword } from "@/lib/auth";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/** Change your own password. */
export async function POST(req: Request) {
  const { current, next } = (await req.json().catch(() => ({}))) as { current?: string; next?: string };
  const email = actorOf(req);
  const [u] = await db.select().from(users).where(eq(sql`lower(${users.email})`, email.toLowerCase())).limit(1);
  if (!u) return Response.json({ error: "only signed-in users can change a password" }, { status: 403 });
  if (!(await verifyPassword(String(current ?? ""), u.passwordHash)))
    return Response.json({ error: "current password is wrong" }, { status: 400 });
  const problem = passwordProblem(String(next ?? ""));
  if (problem) return Response.json({ error: problem }, { status: 400 });
  await db.update(users).set({ passwordHash: await hashPassword(String(next)) }).where(eq(users.id, u.id));
  await audit(req, "password.changed");
  return Response.json({ ok: true });
}
