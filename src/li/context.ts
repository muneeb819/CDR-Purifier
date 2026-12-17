import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiKeys, users } from "@/db/schema";
import { memberships, organizations, type LiRole } from "@/db/schema-li";
import { ACTOR_HEADER, PRINCIPAL_HEADER, clientIp } from "@/lib/auth";
import { ApiError, forbidden } from "./http/errors";
import { permsFor, type Perm } from "./permissions";

export type Ctx = {
  actor: string;
  actorKind: "user" | "key" | "system";
  principalId: number | null;
  orgId: string;
  orgName: string;
  role: LiRole;
  perms: Set<Perm>;
  isSuperAdmin: boolean;
  ip: string | null;
  correlationId: string;
  orgs: { id: string; name: string; role: LiRole }[];
};

const KEY_ROLE_MAP: Record<string, LiRole> = { admin: "org_admin", operator: "ops_manager", viewer: "read_only", ingest: "api_user" };

async function firstOrg() {
  const [o] = await db.select().from(organizations).orderBy(asc(organizations.createdAt)).limit(1);
  if (!o) throw new ApiError("INTERNAL_ERROR", "no organization exists yet");
  return o;
}

/** Resolve who is calling and in which organization. Identity headers are set by the proxy only. */
export async function resolveCtx(req: Request): Promise<Ctx> {
  const principal = req.headers.get(PRINCIPAL_HEADER);
  const actor = req.headers.get(ACTOR_HEADER);
  if (!principal || !actor) throw new ApiError("AUTHENTICATION_FAILED", "sign in required");
  const [kind, idStr] = principal.split(":");
  const id = Number(idStr);
  const correlationId = req.headers.get("x-correlation-id")?.slice(0, 64) || randomUUID();
  const ip = clientIp(req);
  const wanted = req.headers.get("x-org-id") || cookie(req, "mma_org");

  if (kind === "key") {
    const [k] = await db.select().from(apiKeys).where(eq(apiKeys.id, id)).limit(1);
    if (!k) throw new ApiError("AUTHENTICATION_FAILED", "invalid API key");
    const org = k.orgId ? (await db.select().from(organizations).where(eq(organizations.id, k.orgId)))[0] : await firstOrg();
    if (!org) throw new ApiError("AUTHENTICATION_FAILED", "API key organization no longer exists");
    if (org.status !== "active") throw forbidden("organization is suspended");
    const role = (k.liRole as LiRole) || KEY_ROLE_MAP[k.role] || "api_user";
    return {
      actor, actorKind: "key", principalId: id, orgId: org.id, orgName: org.name, role, perms: permsFor(role),
      isSuperAdmin: false, ip, correlationId, orgs: [{ id: org.id, name: org.name, role }],
    };
  }

  const [u] = await db.select({ role: users.role }).from(users).where(eq(users.id, id)).limit(1);
  if (!u) throw new ApiError("AUTHENTICATION_FAILED", "account not found");
  const isSuperAdmin = u.role === "admin" && process.env.MMA_SUPERADMIN_FROM_ADMIN !== "0";
  const rows = await db
    .select({ id: organizations.id, name: organizations.name, status: organizations.status, role: memberships.role })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(eq(memberships.userId, id))
    .orderBy(asc(organizations.createdAt));
  let orgs = rows.map((r) => ({ id: r.id, name: r.name, role: r.role, status: r.status }));
  if (isSuperAdmin) {
    const all = await db.select().from(organizations).orderBy(asc(organizations.createdAt));
    orgs = all.map((o) => ({ id: o.id, name: o.name, status: o.status, role: "super_admin" as LiRole }));
  }
  if (!orgs.length) throw forbidden("your account is not a member of any organization");
  const chosen = orgs.find((o) => o.id === wanted) ?? orgs[0];
  if (chosen.status !== "active" && !isSuperAdmin) throw forbidden("organization is suspended");
  return {
    actor, actorKind: "user", principalId: id, orgId: chosen.id, orgName: chosen.name, role: chosen.role,
    perms: permsFor(chosen.role), isSuperAdmin, ip, correlationId,
    orgs: orgs.map(({ id, name, role }) => ({ id, name, role })),
  };
}

export function need(ctx: Ctx, ...perms: Perm[]) {
  for (const p of perms) if (!ctx.perms.has(p)) throw forbidden(`requires permission '${p}' (your role: ${ctx.role})`);
}

export const systemCtx = (orgId: string, correlationId = randomUUID()): Ctx => ({
  actor: "system", actorKind: "system", principalId: null, orgId, orgName: "", role: "super_admin",
  perms: permsFor("super_admin"), isSuperAdmin: true, ip: null, correlationId, orgs: [],
});

function cookie(req: Request, name: string): string | null {
  const c = req.headers.get("cookie");
  if (!c) return null;
  const m = c.split(";").map((s) => s.trim()).find((s) => s.startsWith(name + "="));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
}

export async function countRows(q: ReturnType<typeof sql>) {
  const r = await db.execute(q);
  return Number((r.rows[0] as { n: number })?.n ?? 0);
}
