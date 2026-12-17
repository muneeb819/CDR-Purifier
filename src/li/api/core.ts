import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiKeys, users } from "@/db/schema";
import { integrations, LI_ROLES, memberships, organizations, policyVersions, processingProfiles, projects, type LiRole } from "@/db/schema-li";
import { hashPassword, newApiKey, passwordProblem } from "@/lib/auth";
import { record } from "../audit";
import { CATEGORY_LABELS, CHECK_CATEGORIES, ENRICHMENT_CAPABILITIES, ENRICHMENT_LABELS, type ProfileConfig } from "../compliance";
import { bad, forbidden, notFound } from "../http/errors";
import { register, str, uuidParam, type Route } from "../http/router";
import { PERMISSIONS, ROLE_LABELS, ROLE_PERMS } from "../permissions";
import { TEMPLATES, withDefaults } from "../profiles";
import { encrypt, encryptionConfigured, hint } from "../secrets";

const routes: Route[] = [
  {
    method: "GET", path: "/me", perm: null, tag: "auth", summary: "Current principal, organization, role and permissions",
    handler: async ({ ctx }) => ({
      actor: ctx.actor, kind: ctx.actorKind, org: { id: ctx.orgId, name: ctx.orgName }, role: ctx.role, roleLabel: ROLE_LABELS[ctx.role],
      permissions: [...ctx.perms], superAdmin: ctx.isSuperAdmin, orgs: ctx.orgs, encryptionConfigured: encryptionConfigured(),
    }),
  },
  {
    method: "GET", path: "/roles", perm: null, tag: "auth", summary: "Role → permission matrix",
    handler: async () => ({ roles: LI_ROLES.map((r) => ({ role: r, label: ROLE_LABELS[r], permissions: ROLE_PERMS[r] })), permissions: PERMISSIONS }),
  },

  /* organizations */
  {
    method: "GET", path: "/organizations", perm: null, tag: "organizations", summary: "Organizations visible to the caller",
    handler: async ({ ctx }) => {
      const rows = ctx.isSuperAdmin
        ? await db.select().from(organizations).orderBy(asc(organizations.createdAt))
        : await db.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      const counts = await db.execute(sql`select org_id, count(*)::int leads from leads group by org_id`);
      const m = new Map((counts.rows as { org_id: string; leads: number }[]).map((r) => [r.org_id, r.leads]));
      return rows.map((o) => ({ ...o, leads: m.get(o.id) ?? 0 }));
    },
  },
  {
    method: "POST", path: "/organizations", perm: "org.manage", tag: "organizations", summary: "Create an organization (super administrator)",
    handler: async ({ ctx, body }) => {
      if (!ctx.isSuperAdmin) throw forbidden("only a super administrator can create organizations");
      const b = await body();
      const name = str(b.name, 120);
      if (!name) throw bad("name is required");
      const [o] = await db.insert(organizations).values({ name, entitlements: b.entitlements ?? {}, retentionDays: b.retentionDays ?? null }).returning();
      await record(ctx, { type: "organization.created", entityType: "organization", entityId: o.id, after: { name } });
      return o;
    },
  },
  {
    method: "PATCH", path: "/organizations/:id", perm: "org.manage", tag: "organizations", summary: "Update organization settings, entitlements and retention",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      if (id !== ctx.orgId && !ctx.isSuperAdmin) throw forbidden();
      const b = await body();
      const [before] = await db.select().from(organizations).where(eq(organizations.id, id));
      if (!before) throw notFound("organization");
      const patch: Partial<typeof organizations.$inferInsert> = {};
      if (b.name) patch.name = str(b.name, 120)!;
      if (b.retentionDays !== undefined) patch.retentionDays = b.retentionDays === null ? null : Math.max(1, Number(b.retentionDays));
      if (b.settings) patch.settings = { ...before.settings, ...b.settings };
      if (ctx.isSuperAdmin) {
        if (b.status) patch.status = b.status === "suspended" ? "suspended" : "active";
        if (b.entitlements) patch.entitlements = b.entitlements;
      }
      const [o] = await db.update(organizations).set(patch).where(eq(organizations.id, id)).returning();
      await record(ctx, { type: "organization.updated", entityType: "organization", entityId: id, before: { name: before.name, status: before.status, retentionDays: before.retentionDays }, after: patch as Record<string, unknown> });
      return o;
    },
  },

  /* users & memberships */
  {
    method: "GET", path: "/users", perm: "users.manage", tag: "users", summary: "Members of the current organization",
    handler: async ({ ctx }) =>
      db.select({ id: users.id, email: users.email, disabled: users.disabled, lastLoginAt: users.lastLoginAt, role: memberships.role, since: memberships.createdAt })
        .from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, ctx.orgId)).orderBy(asc(users.email)),
  },
  {
    method: "POST", path: "/users", perm: "users.manage", tag: "users", summary: "Add a user to the organization (creates the account if new)",
    handler: async ({ ctx, body }) => {
      const b = await body();
      const email = str(b.email, 200)?.toLowerCase();
      const role = b.role as LiRole;
      if (!email || !/^[^@\s]+@[^@\s]+$/.test(email)) throw bad("valid email required");
      if (!LI_ROLES.includes(role)) throw bad(`role must be one of ${LI_ROLES.join(", ")}`);
      if (role === "super_admin" && !ctx.isSuperAdmin) throw forbidden("only a super administrator can grant super administrator");
      let [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`);
      if (!u) {
        const p = passwordProblem(b.password);
        if (p) throw bad(p);
        [u] = await db.insert(users).values({ email, passwordHash: await hashPassword(b.password), role: role === "super_admin" ? "admin" : role === "org_admin" || role === "ops_manager" ? "operator" : "viewer" }).returning();
      }
      await db.insert(memberships).values({ orgId: ctx.orgId, userId: u.id, role }).onConflictDoUpdate({ target: [memberships.orgId, memberships.userId], set: { role } });
      await record(ctx, { type: "user.membership_granted", entityType: "user", entityId: String(u.id), after: { email, role } });
      return { id: u.id, email, role };
    },
  },
  {
    method: "PATCH", path: "/users/:id", perm: "users.manage", tag: "users", summary: "Change a member's role or disable the account",
    handler: async ({ ctx, params, body }) => {
      const id = Number(params.id);
      const b = await body();
      const [m] = await db.select().from(memberships).where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, id)));
      if (!m) throw notFound("member");
      if (b.role) {
        if (!LI_ROLES.includes(b.role)) throw bad("invalid role");
        if (b.role === "super_admin" && !ctx.isSuperAdmin) throw forbidden();
        if (id === ctx.principalId && ctx.actorKind === "user") throw bad("you cannot change your own role");
        await db.update(memberships).set({ role: b.role }).where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, id)));
      }
      if (typeof b.disabled === "boolean") {
        if (id === ctx.principalId) throw bad("you cannot disable yourself");
        await db.update(users).set({ disabled: b.disabled }).where(eq(users.id, id));
      }
      await record(ctx, { type: "user.permissions_changed", entityType: "user", entityId: String(id), before: { role: m.role }, after: { role: b.role ?? m.role, disabled: b.disabled } });
      return { ok: true };
    },
  },
  {
    method: "DELETE", path: "/users/:id", perm: "users.manage", tag: "users", summary: "Remove a member from the organization",
    handler: async ({ ctx, params }) => {
      const id = Number(params.id);
      if (id === ctx.principalId) throw bad("you cannot remove yourself");
      await db.delete(memberships).where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, id)));
      await record(ctx, { type: "user.membership_revoked", entityType: "user", entityId: String(id) });
      return { ok: true };
    },
  },

  /* projects */
  {
    method: "GET", path: "/projects", perm: "leads.read", tag: "projects", summary: "Projects with lead counts",
    handler: async ({ ctx }) => {
      const r = await db.execute(sql`select p.*, pr.name profile_name,
        (select count(*)::int from leads l where l.project_id = p.id and l.org_id = p.org_id) leads,
        (select count(*)::int from leads l where l.project_id = p.id and l.org_id = p.org_id and l.decision in ('ELIGIBLE_UNDER_POLICY','CONDITIONALLY_ELIGIBLE')) eligible
        from projects p left join processing_profiles pr on pr.id = p.profile_id where p.org_id = ${ctx.orgId} order by p.created_at desc`);
      return r.rows;
    },
  },
  {
    method: "POST", path: "/projects", perm: "org.manage", tag: "projects", summary: "Create a project",
    handler: async ({ ctx, body }) => {
      const b = await body();
      const name = str(b.name, 120);
      if (!name) throw bad("name is required");
      const [p] = await db.insert(projects).values({ orgId: ctx.orgId, name, description: str(b.description), leadSource: str(b.leadSource, 120), campaignId: str(b.campaignId, 60), defaultCountry: str(b.defaultCountry, 2)?.toUpperCase() ?? "US", defaultRegion: str(b.defaultRegion, 10), profileId: b.profileId ? uuidParam(b.profileId, "profileId") : null, exportPermissions: b.exportPermissions ?? {}, createdBy: ctx.actor }).returning();
      await record(ctx, { type: "project.created", entityType: "project", entityId: p.id, after: { name } });
      return p;
    },
  },
  {
    method: "PATCH", path: "/projects/:id", perm: "org.manage", tag: "projects", summary: "Update a project",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      const b = await body();
      const [before] = await db.select().from(projects).where(and(eq(projects.id, id), eq(projects.orgId, ctx.orgId)));
      if (!before) throw notFound("project");
      const patch: Partial<typeof projects.$inferInsert> = { updatedAt: new Date() };
      for (const k of ["name", "description", "leadSource", "campaignId", "defaultRegion"] as const) if (b[k] !== undefined) patch[k] = str(b[k], 300) as never;
      if (b.defaultCountry) patch.defaultCountry = String(b.defaultCountry).slice(0, 2).toUpperCase();
      if (b.profileId !== undefined) patch.profileId = b.profileId ? uuidParam(b.profileId) : null;
      if (b.exportPermissions) patch.exportPermissions = b.exportPermissions;
      if (typeof b.archived === "boolean") patch.archived = b.archived;
      const [p] = await db.update(projects).set(patch).where(eq(projects.id, id)).returning();
      await record(ctx, { type: "project.updated", entityType: "project", entityId: id, before: { name: before.name, profileId: before.profileId }, after: patch as Record<string, unknown> });
      return p;
    },
  },

  /* processing profiles */
  {
    method: "GET", path: "/profiles", perm: "leads.read", tag: "profiles", summary: "Processing profiles",
    handler: async ({ ctx }) => db.select().from(processingProfiles).where(and(eq(processingProfiles.orgId, ctx.orgId), eq(processingProfiles.archived, false))).orderBy(asc(processingProfiles.name)),
  },
  {
    method: "GET", path: "/profiles/meta", perm: null, tag: "profiles", summary: "Templates, check categories and enrichment capabilities",
    handler: async () => ({
      templates: TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description })),
      checks: CHECK_CATEGORIES.map((c) => ({ key: c, label: CATEGORY_LABELS[c] })),
      enrichment: ENRICHMENT_CAPABILITIES.map((c) => ({ key: c, label: ENRICHMENT_LABELS[c] })),
    }),
  },
  {
    method: "POST", path: "/profiles", perm: "profiles.manage", tag: "profiles", summary: "Create a profile from a template or a full config",
    handler: async ({ ctx, body }) => {
      const b = await body();
      const t = TEMPLATES.find((x) => x.key === b.template);
      const config = validateProfile(b.config ?? t?.config);
      const name = str(b.name, 120) ?? t?.name;
      if (!name) throw bad("name is required");
      const [p] = await db.insert(processingProfiles).values({ orgId: ctx.orgId, name, description: str(b.description) ?? t?.description, template: t?.key ?? "custom", config: config as unknown as Record<string, unknown>, createdBy: ctx.actor }).returning();
      await record(ctx, { type: "profile.created", entityType: "profile", entityId: p.id, after: { name, template: t?.key } });
      return p;
    },
  },
  {
    method: "PUT", path: "/profiles/:id", perm: "profiles.manage", tag: "profiles", summary: "Save a new version of a profile (old versions stay referenced by past decisions)",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      const b = await body();
      const [p] = await db.select().from(processingProfiles).where(and(eq(processingProfiles.id, id), eq(processingProfiles.orgId, ctx.orgId)));
      if (!p) throw notFound("profile");
      const config = validateProfile(b.config ?? p.config);
      const [np] = await db.update(processingProfiles).set({ name: str(b.name, 120) ?? p.name, description: b.description !== undefined ? str(b.description) : p.description, config: config as unknown as Record<string, unknown>, version: p.version + 1, updatedAt: new Date(), archived: b.archived === true }).where(eq(processingProfiles.id, id)).returning();
      await record(ctx, { type: "profile.changed", entityType: "profile", entityId: id, before: { version: p.version, config: p.config }, after: { version: np.version, config: np.config }, reason: str(b.reason) });
      return np;
    },
  },
  {
    method: "GET", path: "/profiles/:id/versions", perm: "leads.read", tag: "profiles", summary: "Policy versions used by decisions",
    handler: async ({ ctx, params }) => {
      const id = uuidParam(params.id);
      const [p] = await db.select().from(processingProfiles).where(and(eq(processingProfiles.id, id), eq(processingProfiles.orgId, ctx.orgId)));
      if (!p) throw notFound("profile");
      return db.select().from(policyVersions).where(eq(policyVersions.profileId, id)).orderBy(desc(policyVersions.version));
    },
  },

  /* API credentials */
  {
    method: "GET", path: "/api-keys", perm: "api_credentials.manage", tag: "integrations", summary: "API credentials for this organization",
    handler: async ({ ctx }) =>
      db.select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, role: apiKeys.liRole, revoked: apiKeys.revoked, createdAt: apiKeys.createdAt, createdBy: apiKeys.createdBy, lastUsedAt: apiKeys.lastUsedAt })
        .from(apiKeys).where(eq(apiKeys.orgId, ctx.orgId)).orderBy(desc(apiKeys.createdAt)),
  },
  {
    method: "POST", path: "/api-keys", perm: "api_credentials.manage", tag: "integrations", summary: "Create an API key (shown once)",
    handler: async ({ ctx, body }) => {
      const b = await body();
      const role = (b.role ?? "api_user") as LiRole;
      if (!LI_ROLES.includes(role) || role === "super_admin") throw bad("invalid role for an API key");
      const name = str(b.name, 80);
      if (!name) throw bad("name is required");
      const k = newApiKey();
      const [row] = await db.insert(apiKeys).values({ name, keyHash: k.hash, prefix: k.prefix, role: role === "read_only" || role === "data_analyst" ? "viewer" : "ingest", orgId: ctx.orgId, liRole: role, createdBy: ctx.actor }).returning();
      await record(ctx, { type: "api_key.created", entityType: "api_key", entityId: String(row.id), after: { name, role, prefix: k.prefix } });
      return { id: row.id, key: k.key, prefix: k.prefix, role, note: "Store this key now; it is not shown again." };
    },
  },
  {
    method: "DELETE", path: "/api-keys/:id", perm: "api_credentials.manage", tag: "integrations", summary: "Revoke an API key",
    handler: async ({ ctx, params }) => {
      await db.update(apiKeys).set({ revoked: true }).where(and(eq(apiKeys.id, Number(params.id)), eq(apiKeys.orgId, ctx.orgId)));
      await record(ctx, { type: "api_key.revoked", entityType: "api_key", entityId: params.id });
      return { ok: true };
    },
  },

  /* integrations */
  {
    method: "GET", path: "/integrations", perm: "integrations.manage", tag: "integrations", summary: "VICIdial and webhook integrations",
    handler: async ({ ctx }) => (await db.select().from(integrations).where(eq(integrations.orgId, ctx.orgId)).orderBy(asc(integrations.createdAt))).map(({ secretEnc, ...i }) => ({ ...i, hasSecret: !!secretEnc })),
  },
  {
    method: "POST", path: "/integrations", perm: "integrations.manage", tag: "integrations", summary: "Add a VICIdial or webhook integration",
    handler: async ({ ctx, body }) => {
      const b = await body();
      if (!["vicidial", "webhook"].includes(b.kind)) throw bad("kind must be vicidial or webhook");
      const url = str(b.config?.url, 500);
      if (!url || !/^https?:\/\//.test(url)) throw bad("config.url must be an http(s) URL");
      const secret = b.kind === "vicidial" ? b.password : b.secret;
      const [i] = await db.insert(integrations).values({
        orgId: ctx.orgId, kind: b.kind, name: str(b.name, 80) ?? b.kind, config: { ...b.config, url },
        secretEnc: secret ? encrypt(b.kind === "vicidial" ? { password: String(secret) } : { secret: String(secret) }) : null,
        secretHint: secret ? hint(String(secret)) : null, createdBy: ctx.actor,
      }).returning();
      await record(ctx, { type: "integration.created", entityType: "integration", entityId: i.id, after: { kind: b.kind, name: i.name, url } });
      return { ...i, secretEnc: undefined };
    },
  },
  {
    method: "PATCH", path: "/integrations/:id", perm: "integrations.manage", tag: "integrations", summary: "Update or rotate an integration's secret",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      const b = await body();
      const [i] = await db.select().from(integrations).where(and(eq(integrations.id, id), eq(integrations.orgId, ctx.orgId)));
      if (!i) throw notFound("integration");
      const patch: Partial<typeof integrations.$inferInsert> = {};
      if (b.name) patch.name = str(b.name, 80)!;
      if (b.config) patch.config = { ...i.config, ...b.config };
      if (typeof b.enabled === "boolean") patch.enabled = b.enabled;
      const secret = i.kind === "vicidial" ? b.password : b.secret;
      if (secret) {
        patch.secretEnc = encrypt(i.kind === "vicidial" ? { password: String(secret) } : { secret: String(secret) });
        patch.secretHint = hint(String(secret));
      }
      await db.update(integrations).set(patch).where(eq(integrations.id, id));
      await record(ctx, { type: "integration.updated", entityType: "integration", entityId: id, after: { ...patch, secretEnc: patch.secretEnc ? "[rotated]" : undefined } });
      return { ok: true };
    },
  },
  {
    method: "DELETE", path: "/integrations/:id", perm: "integrations.manage", tag: "integrations", summary: "Delete an integration",
    handler: async ({ ctx, params }) => {
      await db.delete(integrations).where(and(eq(integrations.id, uuidParam(params.id)), eq(integrations.orgId, ctx.orgId)));
      await record(ctx, { type: "integration.deleted", entityType: "integration", entityId: params.id });
      return { ok: true };
    },
  },
  {
    method: "POST", path: "/integrations/:id/test", perm: "integrations.manage", tag: "integrations", summary: "Test connectivity (VICIdial version call / webhook ping)",
    handler: async ({ ctx, params }) => {
      const [i] = await db.select().from(integrations).where(and(eq(integrations.id, uuidParam(params.id)), eq(integrations.orgId, ctx.orgId)));
      if (!i) throw notFound("integration");
      let result: { ok: boolean; message: string };
      try {
        if (i.kind === "vicidial") {
          const r = await fetch(`${String(i.config.url).replace(/\/+$/, "")}/vicidial/non_agent_api.php?function=version`, { signal: AbortSignal.timeout(10_000) });
          const t = (await r.text()).trim().slice(0, 200);
          result = { ok: r.ok && /VERSION/i.test(t), message: t || `HTTP ${r.status}` };
        } else {
          const r = await fetch(String(i.config.url), { method: "POST", headers: { "content-type": "application/json", "x-mma-event": "ping" }, body: JSON.stringify({ event: "ping", at: new Date().toISOString() }), signal: AbortSignal.timeout(10_000) });
          result = { ok: r.ok, message: `HTTP ${r.status}` };
        }
      } catch (e) {
        result = { ok: false, message: (e as Error).message };
      }
      await db.update(integrations).set({ lastStatus: `test: ${result.message.slice(0, 120)}`, lastAt: new Date() }).where(eq(integrations.id, i.id));
      await record(ctx, { type: "integration.tested", entityType: "integration", entityId: i.id, after: result });
      return result;
    },
  },
];

export function validateProfile(c: unknown): ProfileConfig {
  if (!c || typeof c !== "object") throw bad("config is required");
  const cfg = withDefaults(c as Partial<ProfileConfig>);
  if (!["live_agent", "atds", "ai_prerecorded"].includes(cfg.contactMode)) throw bad("contactMode must be live_agent, atds or ai_prerecorded");
  for (const [k, v] of Object.entries(cfg.checks)) {
    if (!CHECK_CATEGORIES.includes(k as never)) throw bad(`unknown check ${k}`);
    if (!["required", "optional", "off"].includes(v)) throw bad(`check ${k} must be required, optional or off`);
  }
  if (cfg.checks.internal_dnc === "off") throw bad("internal suppression cannot be turned off (spec §7.1)");
  for (const v of Object.values(cfg.onFail)) if (!["block", "review", "warn"].includes(v)) throw bad("onFail values must be block, review or warn");
  cfg.retry.maxAttempts = Math.min(10, Math.max(1, Number(cfg.retry.maxAttempts) || 4));
  cfg.timeoutMs = Math.min(60_000, Math.max(1000, Number(cfg.timeoutMs) || 15_000));
  return cfg;
}

register(routes);
