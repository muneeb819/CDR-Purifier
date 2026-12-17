import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiKeys, sessions, users, type KeyRole, type Role } from "@/db/schema";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

export const SESSION_COOKIE = "cdr_session";
export const SESSION_HOURS = Number(process.env.CDR_SESSION_HOURS ?? 12);
export const ACTOR_HEADER = "x-cdr-actor";
export const ROLE_HEADER = "x-cdr-role";
export const PRINCIPAL_HEADER = "x-cdr-principal";

/* ------------------------------------------------------------ permissions */

export type Permission = "read" | "ingest" | "operate" | "admin" | "any";

const GRANTS: Record<Role | KeyRole, Permission[]> = {
  ingest: ["ingest"],
  viewer: ["read"],
  operator: ["read", "ingest", "operate"],
  admin: ["read", "ingest", "operate", "admin"],
};

export function can(role: Role | KeyRole, p: Permission): boolean {
  if (p === "any") return true;
  return GRANTS[role]?.includes(p) ?? false;
}

/** Which permission an API request needs. `null` = public. */
export function requiredPermission(method: string, pathname: string): Permission | null {
  const m = method.toUpperCase();
  if (pathname === "/api/health" || pathname === "/api/auth/login") return null;
  // Lead Intelligence API: any signed-in principal; each route checks its own fine-grained permission.
  if (pathname === "/api/v1/health") return null;
  if (pathname.startsWith("/api/v1/")) return "any";
  if (pathname.startsWith("/api/auth/")) return "read"; // logout, me: any signed-in principal
  if (pathname.startsWith("/api/admin/")) return "admin";
  if (pathname === "/api/data") return "admin";
  if (/^\/api\/sources\/[^/]+\/(start|stop)$/.test(pathname)) return "admin";
  if (pathname.startsWith("/api/ingest/") || pathname === "/api/scrub") return "ingest";
  if (pathname.startsWith("/api/predict") && m === "POST") return "ingest";
  if (pathname === "/api/sample" || pathname === "/api/reports/run") return "operate";
  if (pathname.startsWith("/api/lists/")) return m === "GET" ? "read" : "operate";
  if (pathname.startsWith("/api/suppression")) return m === "GET" ? "read" : m === "DELETE" ? "admin" : "operate";
  if (m === "GET" || m === "HEAD") return "read";
  return "admin"; // anything unlisted that changes state
}

/* ------------------------------------------------------------ passwords */

const N = 16384, R = 8, P = 1, LEN = 64;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const dk = await scrypt(pw, salt, LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${dk.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const dk = await scrypt(pw, Buffer.from(salt, "base64"), expected.length, { N: +n, r: +r, p: +p });
  return dk.length === expected.length && timingSafeEqual(dk, expected);
}

export function passwordProblem(pw: string): string | null {
  if (typeof pw !== "string" || pw.length < 12) return "Password must be at least 12 characters.";
  return null;
}

/* ------------------------------------------------------------ tokens */

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function createSession(userId: number, ip: string | null) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 3600_000);
  await db.insert(sessions).values({ id: sha256(token), userId, expiresAt, ip });
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
  return { token, expiresAt };
}

export async function destroySession(token: string) {
  await db.delete(sessions).where(eq(sessions.id, sha256(token)));
}

export type Principal = { kind: "user" | "key"; id: number; name: string; role: Role | KeyRole };

export async function principalFromSession(token: string): Promise<Principal | null> {
  const rows = await db
    .select({ id: users.id, email: users.email, role: users.role, disabled: users.disabled })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sha256(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const u = rows[0];
  if (!u || u.disabled) return null;
  return { kind: "user", id: u.id, name: u.email, role: u.role };
}

export function newApiKey() {
  const key = `cdr_${randomBytes(24).toString("base64url")}`;
  return { key, hash: sha256(key), prefix: key.slice(0, 10) };
}

export async function principalFromKey(key: string): Promise<Principal | null> {
  const rows = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, sha256(key)), eq(apiKeys.revoked, false)))
    .limit(1);
  const k = rows[0];
  if (!k) return null;
  // best effort; don't block the request on it
  void db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, k.id)).catch(() => {});
  return { kind: "key", id: k.id, name: `key:${k.name}`, role: k.role };
}

/** First start: create the admin from ADMIN_EMAIL / ADMIN_PASSWORD if there are no users yet. */
export async function bootstrapAdmin() {
  const email = process.env.ADMIN_EMAIL?.trim();
  const pw = process.env.ADMIN_PASSWORD;
  if (!email || !pw) return;
  const [{ n }] = (await db.execute(sql`select count(*)::int n from users`)).rows as { n: number }[];
  if (Number(n) > 0) return;
  const problem = passwordProblem(pw);
  if (problem) {
    console.error(`[auth] ADMIN_PASSWORD rejected: ${problem}`);
    return;
  }
  await db.insert(users).values({ email, passwordHash: await hashPassword(pw), role: "admin" });
  console.log(`[auth] created first admin user ${email}`);
}

/**
 * Client IP as seen by our own reverse proxy (Caddy). The proxy appends the real peer address to
 * X-Forwarded-For, so we read the right-most entry; earlier entries are client-supplied and spoofable.
 * Set CDR_PROXY_HOPS if there is more than one proxy in front (e.g. a load balancer + Caddy).
 */
export function clientIp(req: Request): string | null {
  const xf = req.headers.get("x-forwarded-for");
  if (!xf) return req.headers.get("x-real-ip");
  const parts = xf.split(",").map((s) => s.trim()).filter(Boolean);
  const hops = Math.max(1, Number(process.env.CDR_PROXY_HOPS ?? 1));
  return parts[Math.max(0, parts.length - hops)] ?? null;
}

/** Who made this request (set by the proxy after it authenticated the caller). */
export function actorOf(req: Request): string {
  return req.headers.get(ACTOR_HEADER) ?? "unknown";
}
