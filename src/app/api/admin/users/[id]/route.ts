import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ROLES, sessions, users, type Role } from "@/db/schema";
import { actorOf, hashPassword, passwordProblem } from "@/lib/auth";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/** Change role, disable/enable, or reset password. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const b = (await req.json().catch(() => ({}))) as { role?: string; disabled?: boolean; password?: string };
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!u) return Response.json({ error: "not found" }, { status: 404 });
  if (u.email.toLowerCase() === actorOf(req).toLowerCase() && (b.disabled || (b.role && b.role !== "admin")))
    return Response.json({ error: "you cannot disable or demote yourself" }, { status: 400 });

  const set: Partial<typeof users.$inferInsert> = {};
  if (b.role !== undefined) {
    if (!ROLES.includes(b.role as Role)) return Response.json({ error: "invalid role" }, { status: 400 });
    set.role = b.role as Role;
  }
  if (b.disabled !== undefined) set.disabled = !!b.disabled;
  if (b.password !== undefined) {
    const problem = passwordProblem(b.password);
    if (problem) return Response.json({ error: problem }, { status: 400 });
    set.passwordHash = await hashPassword(b.password);
  }
  if (!Object.keys(set).length) return Response.json({ error: "nothing to change" }, { status: 400 });
  await db.update(users).set(set).where(eq(users.id, id));
  if (set.disabled || set.passwordHash || set.role) await db.delete(sessions).where(eq(sessions.userId, id));
  await audit(req, "user.updated", { email: u.email, role: set.role, disabled: set.disabled, password_reset: !!set.passwordHash });
  return Response.json({ ok: true });
}
