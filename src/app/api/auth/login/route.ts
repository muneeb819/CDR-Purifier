import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { SESSION_COOKIE, SESSION_HOURS, clientIp, createSession, verifyPassword } from "@/lib/auth";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

// Spend similar time on unknown emails so response timing doesn't reveal which accounts exist.
const DUMMY = "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(86) + "==";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { email?: string; password?: string };
  const email = String(body.email ?? "").trim();
  const password = String(body.password ?? "");
  if (!email || !password) return Response.json({ error: "email and password are required" }, { status: 400 });

  const [u] = await db.select().from(users).where(eq(sql`lower(${users.email})`, email.toLowerCase())).limit(1);
  const ok = await verifyPassword(password, u?.passwordHash ?? DUMMY);
  if (!u || !ok || u.disabled) {
    await audit(req, "login.failed", { email }, email);
    return Response.json({ error: "wrong email or password" }, { status: 401 });
  }
  const { token, expiresAt } = await createSession(u.id, clientIp(req));
  await audit(req, "login", {}, u.email);
  const secure = process.env.CDR_COOKIE_SECURE ? process.env.CDR_COOKIE_SECURE === "true" : process.env.NODE_ENV === "production";
  const cookie = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_HOURS * 3600}`,
    `Expires=${expiresAt.toUTCString()}`,
    secure ? "Secure" : "",
  ].filter(Boolean).join("; ");
  return Response.json({ ok: true, user: { email: u.email, role: u.role } }, { headers: { "set-cookie": cookie } });
}
