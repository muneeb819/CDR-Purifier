import { asc } from "drizzle-orm";
import { db } from "@/db";
import { ROLES, users, type Role } from "@/db/schema";
import { hashPassword, passwordProblem } from "@/lib/auth";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = await db
    .select({ id: users.id, email: users.email, role: users.role, disabled: users.disabled, created_at: users.createdAt, last_login_at: users.lastLoginAt })
    .from(users)
    .orderBy(asc(users.email));
  return Response.json({ users: rows });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { email?: string; password?: string; role?: string };
  const email = String(b.email ?? "").trim();
  const role = (b.role ?? "viewer") as Role;
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return Response.json({ error: "valid email required" }, { status: 400 });
  if (!ROLES.includes(role)) return Response.json({ error: `role must be one of ${ROLES.join(", ")}` }, { status: 400 });
  const problem = passwordProblem(String(b.password ?? ""));
  if (problem) return Response.json({ error: problem }, { status: 400 });
  try {
    const [u] = await db
      .insert(users)
      .values({ email, role, passwordHash: await hashPassword(String(b.password)) })
      .returning({ id: users.id, email: users.email, role: users.role });
    await audit(req, "user.created", { email, role });
    return Response.json({ user: u });
  } catch {
    return Response.json({ error: "a user with that email already exists" }, { status: 409 });
  }
}
