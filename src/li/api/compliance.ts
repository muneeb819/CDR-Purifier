import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { consentRecords, decisions, leads, providers, scoringModels, suppressionEntries } from "@/db/schema-li";
import { maskPhone, record } from "../audit";
import { CONSENT_TYPES, DECISIONS } from "../compliance";
import { ApiError, bad, notFound } from "../http/errors";
import { page, register, str, uuidParam, type Route } from "../http/router";
import { normalizePhone, parseDate } from "../normalize";
import { ADAPTERS, breakerState, providerStats, testProvider } from "../providers/registry";
import { DEFAULT_THRESHOLDS, DEFAULT_WEIGHTS } from "../quality";
import { encrypt, encryptionConfigured, hint } from "../secrets";
import { maskLead } from "./leads";

function e164(v: unknown): string {
  const p = normalizePhone(v);
  if (!p.valid || !p.e164) throw new ApiError("INVALID_PHONE", `invalid phone number: ${String(v ?? "").slice(0, 30)}`);
  return p.e164;
}

const routes: Route[] = [
  /* quality */
  {
    method: "GET", path: "/quality/summary", perm: "leads.read", tag: "quality", summary: "Quality distribution, average score and the most frequent failed checks",
    handler: async ({ ctx, url }) => {
      const pid = url.searchParams.get("projectId");
      const pf = pid ? sql`and project_id = ${uuidParam(pid)}` : sql``;
      const [dist, avg, failed, missing, model] = await Promise.all([
        db.execute(sql`select coalesce(quality_category, 'NOT_ASSESSED') category, count(*)::int n from leads where org_id = ${ctx.orgId} and anonymized_at is null ${pf} group by 1`),
        db.execute(sql`select round(avg(quality_score))::int avg, width_bucket(quality_score, 0, 101, 10) b, count(*)::int n from leads where org_id = ${ctx.orgId} and quality_score is not null ${pf} group by rollup(b) order by b nulls first`),
        db.execute(sql`select f check_id, count(*)::int n from (select jsonb_array_elements_text(failed) f from quality_assessments where org_id = ${ctx.orgId} and created_at > now() - interval '90 days') x group by f order by n desc limit 12`),
        db.execute(sql`select m field, count(*)::int n from (select jsonb_array_elements_text(missing) m from quality_assessments where org_id = ${ctx.orgId} and created_at > now() - interval '90 days') x group by m order by n desc limit 12`),
        db.select().from(scoringModels).where(and(eq(scoringModels.orgId, ctx.orgId), eq(scoringModels.active, true))).orderBy(desc(scoringModels.version)).limit(1),
      ]);
      const rows = avg.rows as { avg: number; b: number | null; n: number }[];
      return {
        distribution: dist.rows, average: rows.find((r) => r.b === null)?.avg ?? null,
        histogram: rows.filter((r) => r.b !== null).map((r) => ({ bucket: `${(r.b! - 1) * 10}–${r.b! * 10 - 1}`, n: r.n })),
        topFailed: failed.rows, topMissing: missing.rows, model: model[0] ?? { version: 1, weights: DEFAULT_WEIGHTS, thresholds: DEFAULT_THRESHOLDS },
      };
    },
  },
  {
    method: "GET", path: "/quality/models", perm: "leads.read", tag: "quality", summary: "Scoring model versions",
    handler: async ({ ctx }) => db.select().from(scoringModels).where(eq(scoringModels.orgId, ctx.orgId)).orderBy(desc(scoringModels.version)),
  },
  {
    method: "POST", path: "/quality/models", perm: "profiles.manage", tag: "quality", summary: "Publish a new scoring model version (weights and thresholds)",
    handler: async ({ ctx, body }) => {
      const b = await body();
      const w = { ...DEFAULT_WEIGHTS, ...(b.weights ?? {}) };
      const t = { ...DEFAULT_THRESHOLDS, ...(b.thresholds ?? {}) };
      for (const v of [...Object.values(w), ...Object.values(t)]) if (typeof v !== "number" || v < 0 || v > 1000) throw bad("weights and thresholds must be non-negative numbers");
      if (!(t.excellent > t.good && t.good > t.fair)) throw bad("thresholds must satisfy excellent > good > fair");
      const r = await db.execute(sql`select coalesce(max(version), 0)::int v from quality_scoring_models where org_id = ${ctx.orgId}`);
      const version = (r.rows[0] as { v: number }).v + 1;
      await db.update(scoringModels).set({ active: false }).where(eq(scoringModels.orgId, ctx.orgId));
      const [m] = await db.insert(scoringModels).values({ orgId: ctx.orgId, version, weights: w, thresholds: t, createdBy: ctx.actor }).returning();
      await record(ctx, { type: "quality_model.published", entityType: "scoring_model", entityId: m.id, after: { version, weights: w, thresholds: t }, reason: str(b.reason) });
      return m;
    },
  },

  /* compliance */
  {
    method: "GET", path: "/compliance/summary", perm: "compliance.view", tag: "compliance", summary: "Decision distribution and per-category check outcomes",
    handler: async ({ ctx, url }) => {
      const days = Math.min(365, Number(url.searchParams.get("days") ?? 30));
      const [dec, cats, reasons, providersUsed] = await Promise.all([
        db.execute(sql`select decision, count(*)::int n from leads where org_id = ${ctx.orgId} and anonymized_at is null group by decision`),
        db.execute(sql`select category, status, count(*)::int n from compliance_check_results where org_id = ${ctx.orgId} and checked_at > now() - (${days} || ' days')::interval and explanation not like '[superseded%' group by category, status`),
        db.execute(sql`select summary, classification, count(*)::int n from compliance_decisions where org_id = ${ctx.orgId} and created_at > now() - (${days} || ' days')::interval and classification <> 'ELIGIBLE_UNDER_POLICY' group by summary, classification order by n desc limit 15`),
        db.execute(sql`select coalesce(provider, 'none') provider, count(*)::int n, count(*) filter (where is_test)::int test from compliance_check_results where org_id = ${ctx.orgId} and checked_at > now() - (${days} || ' days')::interval group by 1 order by n desc`),
      ]);
      return { decisions: dec.rows, categories: cats.rows, topReasons: reasons.rows, providers: providersUsed.rows, days };
    },
  },
  {
    method: "GET", path: "/compliance/review", perm: "compliance.view", tag: "compliance", summary: "Human review queue: leads in REVIEW_REQUIRED (or ?decision=)",
    handler: async ({ ctx, url }) => {
      const { limit, offset } = page(url, 100);
      const decision = url.searchParams.get("decision") ?? "REVIEW_REQUIRED";
      const r = await db.execute(sql`select l.id, l.full_name, l.primary_e164, l.state, l.decision, l.decision_reason, l.decision_at, l.quality_category, l.project_id, p.name project_name,
          (select json_agg(json_build_object('category', c.category, 'status', c.status, 'explanation', c.explanation, 'provider', c.provider, 'checked_at', c.checked_at) order by c.category)
             from compliance_check_results c where c.assessment_id = (select assessment_id from compliance_decisions d where d.lead_id = l.id and d.kind = 'engine' order by created_at desc limit 1)
             and c.status <> 'PASS' and c.explanation not like '[superseded%') issues
        from leads l left join projects p on p.id = l.project_id
        where l.org_id = ${ctx.orgId} and l.decision = ${decision} and l.anonymized_at is null order by l.decision_at asc nulls last limit ${limit} offset ${offset}`);
      const n = await db.execute(sql`select count(*)::int n from leads where org_id = ${ctx.orgId} and decision = ${decision} and anonymized_at is null`);
      return { rows: (r.rows as Record<string, unknown>[]).map((x) => maskLead(ctx, x)), total: (n.rows[0] as { n: number }).n };
    },
  },
  {
    method: "POST", path: "/decisions/:leadId/override", perm: "compliance.review", tag: "compliance", summary: "Record a reviewer decision. Provider results are never altered; the override is a new decision with reviewer identity and reason",
    handler: async ({ ctx, params, body }) => {
      const leadId = uuidParam(params.leadId);
      const b = await body();
      const classification = String(b.classification ?? "");
      const reason = str(b.reason, 1000);
      if (!DECISIONS.includes(classification as never) || classification === "NOT_EVALUATED" || classification === "PENDING") throw bad("classification must be BLOCKED, REVIEW_REQUIRED, CONDITIONALLY_ELIGIBLE or ELIGIBLE_UNDER_POLICY");
      if (!reason || reason.length < 10) throw bad("a reason of at least 10 characters is required");
      const [lead] = await db.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.orgId, ctx.orgId)));
      if (!lead) throw notFound("lead");
      const [prev] = await db.select().from(decisions).where(eq(decisions.leadId, leadId)).orderBy(desc(decisions.createdAt)).limit(1);
      if (!prev) throw bad("the lead has no decision to review yet");
      // internal suppression cannot be overridden to eligible by a reviewer: remove the suppression first (audited)
      if (classification.includes("ELIGIBLE") && lead.primaryE164) {
        const sup = await db.select({ id: suppressionEntries.id }).from(suppressionEntries).where(and(eq(suppressionEntries.orgId, ctx.orgId), eq(suppressionEntries.phone, lead.primaryE164), isNull(suppressionEntries.removedAt))).limit(1);
        if (sup.length) throw new ApiError("CONFLICT", "number is on internal suppression; an authorized removal must happen before it can be made eligible");
      }
      const [d] = await db.insert(decisions).values({ orgId: ctx.orgId, leadId, jobId: prev.jobId, assessmentId: prev.assessmentId, classification, reasons: [`Manual review: ${reason}`, ...prev.reasons.map((r) => `(engine) ${r}`)], summary: `Reviewer ${ctx.actor}: ${reason.slice(0, 160)}`, policyVersionId: prev.policyVersionId, policyVersion: prev.policyVersion, kind: "override", reviewer: ctx.actor, overrideReason: reason, supersedes: prev.id }).returning();
      await db.update(leads).set({ decision: classification, decisionReason: d.summary, decisionAt: new Date(), updatedAt: new Date() }).where(eq(leads.id, leadId));
      await record(ctx, { type: "decision.override", entityType: "lead", entityId: leadId, before: { classification: prev.classification, decisionId: prev.id }, after: { classification, decisionId: d.id }, reason });
      return d;
    },
  },

  /* suppression */
  {
    method: "GET", path: "/suppression", perm: "compliance.view", tag: "suppression", summary: "Search internal suppression (?q=phone, ?includeRemoved=true)",
    handler: async ({ ctx, url }) => {
      const { limit, offset } = page(url);
      const q = url.searchParams.get("q")?.replace(/\D/g, "");
      const inc = url.searchParams.get("includeRemoved") === "true";
      const r = await db.execute(sql`select s.*, p.name project_name from suppression_entries s left join projects p on p.id = s.project_id
        where s.org_id = ${ctx.orgId} ${q ? sql`and s.phone like ${"%" + q.slice(-10) + "%"}` : sql``} ${inc ? sql`` : sql`and s.removed_at is null`}
        order by s.created_at desc limit ${limit} offset ${offset}`);
      const counts = await db.execute(sql`select count(*) filter (where removed_at is null)::int active, count(*) filter (where removed_at is not null)::int removed,
        count(*) filter (where created_at > now() - interval '7 days' and removed_at is null)::int last7 from suppression_entries where org_id = ${ctx.orgId}`);
      const pii = ctx.perms.has("pii.view");
      return { rows: (r.rows as Record<string, unknown>[]).map((x) => (pii ? x : { ...x, phone: maskPhone(String(x.phone)) })), counts: counts.rows[0] };
    },
  },
  {
    method: "POST", path: "/suppression", perm: "suppression.manage", tag: "suppression", summary: "Add one or many numbers (opt-outs, DNC requests) to organization or project suppression",
    handler: async ({ ctx, body }) => {
      const b = await body();
      const raw: unknown[] = Array.isArray(b.phones) ? b.phones : b.phone ? [b.phone] : typeof b.text === "string" ? b.text.split(/[\s,;]+/) : [];
      if (!raw.length) throw bad("phone, phones[] or text required");
      if (raw.length > 200000) throw bad("at most 200,000 numbers per request");
      const reason = str(b.reason, 300) ?? "Opt-out request";
      const source = str(b.source, 120) ?? (ctx.actorKind === "key" ? "API" : "console");
      const scope = b.scope === "project" ? "project" : "organization";
      const projectId = scope === "project" ? uuidParam(b.projectId ?? "", "projectId") : null;
      const effectiveFrom = parseDate(b.effectiveFrom) ?? new Date();
      const effectiveTo = parseDate(b.effectiveTo);
      const valid: string[] = [], invalid: string[] = [];
      for (const r of raw) {
        const s = String(r ?? "").trim();
        if (!s) continue;
        const p = normalizePhone(s);
        if (p.valid && p.e164) valid.push(p.e164);
        else invalid.push(s.slice(0, 30));
      }
      const uniq = [...new Set(valid)];
      let added = 0;
      for (let i = 0; i < uniq.length; i += 5000) {
        const chunk = uniq.slice(i, i + 5000);
        // a number already actively suppressed in the same scope is not duplicated (history stays intact)
        const r = await db.execute(sql`insert into suppression_entries (org_id, project_id, phone, scope, reason, source, effective_from, effective_to, created_by)
          select ${ctx.orgId}, ${projectId}, p, ${scope}, ${reason}, ${source}, ${effectiveFrom}, ${effectiveTo}, ${ctx.actor} from unnest(${sql.param(chunk)}::text[]) p
          where not exists (select 1 from suppression_entries s where s.org_id = ${ctx.orgId} and s.phone = p and s.removed_at is null and s.scope = ${scope} and s.project_id is not distinct from ${projectId})`);
        added += r.rowCount ?? 0;
      }
      await record(ctx, { type: "suppression.added", entityType: "suppression", after: { count: added, scope, projectId, reason, source, sample: uniq.slice(0, 3).map(maskPhone) } });
      return { received: raw.length, added, alreadySuppressed: uniq.length - added, invalid: invalid.length, invalidSamples: invalid.slice(0, 10) };
    },
  },
  {
    method: "POST", path: "/suppression/:id/remove", perm: "suppression.manage", tag: "suppression", summary: "Authorized removal / correction (the entry is kept with who, when and why)",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      const b = await body();
      const reason = str(b.reason, 500);
      if (!reason || reason.length < 10) throw bad("a removal reason of at least 10 characters is required");
      const [s] = await db.select().from(suppressionEntries).where(and(eq(suppressionEntries.id, id), eq(suppressionEntries.orgId, ctx.orgId)));
      if (!s) throw notFound("suppression entry");
      if (s.removedAt) throw new ApiError("CONFLICT", "already removed");
      await db.update(suppressionEntries).set({ removedAt: new Date(), removedBy: ctx.actor, removalReason: reason }).where(eq(suppressionEntries.id, id));
      await record(ctx, { type: "suppression.removed", entityType: "suppression", entityId: id, before: { phone: maskPhone(s.phone), reason: s.reason }, reason });
      return { ok: true };
    },
  },
  {
    method: "GET", path: "/suppression/history/:phone", perm: "compliance.view", tag: "suppression", summary: "Full suppression history of one number",
    handler: async ({ ctx, params }) => {
      const p = e164(params.phone);
      return db.select().from(suppressionEntries).where(and(eq(suppressionEntries.orgId, ctx.orgId), eq(suppressionEntries.phone, p))).orderBy(desc(suppressionEntries.createdAt));
    },
  },

  /* consent */
  {
    method: "GET", path: "/consent", perm: "compliance.view", tag: "consent", summary: "Consent records (?q=phone, ?status=active|revoked|unverified)",
    handler: async ({ ctx, url }) => {
      const { limit, offset } = page(url);
      const q = url.searchParams.get("q")?.replace(/\D/g, "");
      const st = url.searchParams.get("status");
      const r = await db.execute(sql`select c.*, p.name project_name from consent_records c left join projects p on p.id = c.project_id where c.org_id = ${ctx.orgId}
        ${q ? sql`and c.phone like ${"%" + q.slice(-10) + "%"}` : sql``}
        ${st === "revoked" ? sql`and c.revoked_at is not null` : st === "active" ? sql`and c.revoked_at is null` : st === "unverified" ? sql`and c.evidence_status = 'unverified' and c.revoked_at is null` : sql``}
        order by c.created_at desc limit ${limit} offset ${offset}`);
      const counts = await db.execute(sql`select count(*) filter (where revoked_at is null)::int active, count(*) filter (where revoked_at is not null)::int revoked,
        count(*) filter (where evidence_status = 'verified' and revoked_at is null)::int verified, count(*) filter (where evidence_status = 'unverified' and revoked_at is null)::int unverified
        from consent_records where org_id = ${ctx.orgId}`);
      const pii = ctx.perms.has("pii.view");
      return { rows: (r.rows as Record<string, unknown>[]).map((x) => (pii ? x : { ...x, phone: maskPhone(String(x.phone)) })), counts: counts.rows[0] };
    },
  },
  {
    method: "POST", path: "/consent", perm: "consent.manage", tag: "consent", summary: "Create a consent record tied to a telephone number",
    handler: async ({ ctx, body }) => {
      const b = await body();
      const phone = e164(b.phone);
      const consentAt = parseDate(b.consentAt);
      if (!consentAt) throw bad("consentAt (date/time consent was obtained) is required");
      if (consentAt > new Date(Date.now() + 86400_000)) throw bad("consentAt cannot be in the future");
      if (!CONSENT_TYPES.includes(b.consentType)) throw bad(`consentType must be one of ${CONSENT_TYPES.join(", ")}`);
      const source = str(b.source, 300);
      if (!source) throw bad("source (where consent was captured) is required");
      const [c] = await db.insert(consentRecords).values({
        orgId: ctx.orgId, projectId: b.projectId ? uuidParam(b.projectId, "projectId") : null, leadId: b.leadId ? uuidParam(b.leadId, "leadId") : null,
        phone, consentAt, consentType: b.consentType, source, purpose: str(b.purpose, 300), seller: str(b.seller, 200),
        disclosureVersion: str(b.disclosureVersion, 60), disclosureText: str(b.disclosureText, 5000), evidenceRef: str(b.evidenceRef, 1000),
        evidenceStatus: "unverified", coversAutomated: !!b.coversAutomated, coversAiVoice: !!b.coversAiVoice, expiresAt: parseDate(b.expiresAt), createdBy: ctx.actor,
      }).returning();
      await record(ctx, { type: "consent.created", entityType: "consent", entityId: c.id, after: { phone: maskPhone(phone), type: c.consentType, source, coversAutomated: c.coversAutomated, coversAiVoice: c.coversAiVoice } });
      return c;
    },
  },
  {
    method: "POST", path: "/consent/:id/revoke", perm: "consent.manage", tag: "consent", summary: "Record a revocation (opt-out). Optionally adds the number to internal suppression",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      const b = await body();
      const reason = str(b.reason, 500) ?? "Consumer revoked consent";
      const [c] = await db.select().from(consentRecords).where(and(eq(consentRecords.id, id), eq(consentRecords.orgId, ctx.orgId)));
      if (!c) throw notFound("consent record");
      if (c.revokedAt) throw new ApiError("CONFLICT", "already revoked");
      const at = parseDate(b.revokedAt) ?? new Date();
      await db.update(consentRecords).set({ revokedAt: at, revokedReason: reason }).where(eq(consentRecords.id, id));
      if (b.suppress !== false) {
        await db.insert(suppressionEntries).values({ orgId: ctx.orgId, phone: c.phone, scope: "organization", reason: `Consent revoked: ${reason}`, source: "consent revocation", createdBy: ctx.actor });
      }
      await record(ctx, { type: "consent.revoked", entityType: "consent", entityId: id, reason, after: { suppressed: b.suppress !== false } });
      return { ok: true };
    },
  },
  {
    method: "POST", path: "/consent/:id/evidence", perm: "consent.manage", tag: "consent", summary: "Set evidence verification status (verified | rejected | unverified)",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      const b = await body();
      if (!["verified", "rejected", "unverified"].includes(b.status)) throw bad("status must be verified, rejected or unverified");
      const [c] = await db.select().from(consentRecords).where(and(eq(consentRecords.id, id), eq(consentRecords.orgId, ctx.orgId)));
      if (!c) throw notFound("consent record");
      if (b.status === "verified" && !c.evidenceRef && !b.evidenceRef) throw bad("cannot verify without an evidence reference");
      await db.update(consentRecords).set({ evidenceStatus: b.status, evidenceRef: str(b.evidenceRef, 1000) ?? c.evidenceRef }).where(eq(consentRecords.id, id));
      await record(ctx, { type: "consent.evidence_reviewed", entityType: "consent", entityId: id, before: { status: c.evidenceStatus }, after: { status: b.status }, reason: str(b.note, 500) });
      return { ok: true };
    },
  },

  /* enrichment */
  {
    method: "GET", path: "/enrichment", perm: "leads.read", tag: "enrichment", summary: "Enrichment results and summary by capability",
    handler: async ({ ctx, url }) => {
      const { limit, offset } = page(url);
      const [rows, summary] = await Promise.all([
        db.execute(sql`select e.*, l.full_name, l.primary_e164 from enrichment_results e join leads l on l.id = e.lead_id where e.org_id = ${ctx.orgId}
          ${url.searchParams.get("capability") ? sql`and e.capability = ${url.searchParams.get("capability")}` : sql``} order by e.created_at desc limit ${limit} offset ${offset}`),
        db.execute(sql`select capability, provider, status, count(*)::int n, sum(coalesce(units,0))::int units from enrichment_results where org_id = ${ctx.orgId} group by 1,2,3 order by 1`),
      ]);
      return { rows: (rows.rows as Record<string, unknown>[]).map((x) => maskLead(ctx, x)), summary: summary.rows };
    },
  },

  /* providers */
  {
    method: "GET", path: "/providers", perm: "compliance.view", tag: "providers", summary: "Provider registry: capabilities, status, latency, success/error rates, usage, credential status",
    handler: async ({ ctx, url }) => {
      const hours = Math.min(720, Number(url.searchParams.get("hours") ?? 24));
      const rows = await db.select().from(providers).where(eq(providers.orgId, ctx.orgId)).orderBy(providers.priority);
      const stats = new Map((await providerStats(ctx.orgId, hours)).map((s) => [s.provider_id, s]));
      return rows.map(({ credentialsEnc, ...p }) => {
        const a = ADAPTERS[p.adapter];
        return {
          ...p, adapterInfo: a ? { name: a.name, vendor: a.vendor, description: a.description, isTest: a.isTest, capabilities: a.capabilities, credentialFields: a.credentialFields, configFields: a.configFields } : null,
          credentialStatus: a?.credentialFields.length ? (credentialsEnc ? "configured" : "missing") : "not required",
          breaker: breakerState(p.id), stats: stats.get(p.id) ?? null,
        };
      });
    },
  },
  {
    method: "PATCH", path: "/providers/:id", perm: "providers.configure", tag: "providers", summary: "Enable/disable, priority, timeouts, rate limits, retry and enabled checks",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      const b = await body();
      const [p] = await db.select().from(providers).where(and(eq(providers.id, id), eq(providers.orgId, ctx.orgId)));
      if (!p) throw notFound("provider");
      const a = ADAPTERS[p.adapter];
      const patch: Partial<typeof providers.$inferInsert> = {};
      if (typeof b.enabled === "boolean") {
        if (b.enabled && a?.credentialFields.length && !p.credentialsEnc) throw bad("configure credentials before enabling this provider");
        patch.enabled = b.enabled;
      }
      if (b.priority !== undefined) patch.priority = Math.max(1, Math.min(999, Number(b.priority)));
      if (b.name) patch.name = str(b.name, 80)!;
      if (b.config && typeof b.config === "object") {
        const cfg = { ...p.config, ...b.config };
        if (cfg.timeoutMs !== undefined) cfg.timeoutMs = Math.max(500, Math.min(60000, Number(cfg.timeoutMs)));
        if (cfg.ratePerMin !== undefined) cfg.ratePerMin = Math.max(1, Math.min(100000, Number(cfg.ratePerMin)));
        if (Array.isArray(cfg.checks)) cfg.checks = (cfg.checks as string[]).filter((c) => [...(a?.capabilities.checks ?? []), ...(a?.capabilities.enrichment ?? [])].includes(c as never));
        patch.config = cfg;
      }
      await db.update(providers).set(patch).where(eq(providers.id, id));
      await record(ctx, { type: "provider.configured", entityType: "provider", entityId: id, before: { enabled: p.enabled, priority: p.priority, config: p.config }, after: patch as Record<string, unknown> });
      return { ok: true };
    },
  },
  {
    method: "PUT", path: "/providers/:id/credentials", perm: "providers.configure", tag: "providers", summary: "Set or rotate credentials (encrypted at rest; never returned)",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      if (!encryptionConfigured()) throw new ApiError("INTERNAL_ERROR", "server is missing MMA_ENCRYPTION_KEY; credentials cannot be stored safely");
      const b = await body();
      const [p] = await db.select().from(providers).where(and(eq(providers.id, id), eq(providers.orgId, ctx.orgId)));
      if (!p) throw notFound("provider");
      const a = ADAPTERS[p.adapter];
      const creds: Record<string, string> = {};
      for (const f of a?.credentialFields ?? []) {
        const v = str(b[f.key], 500);
        if (!v) throw bad(`${f.label} is required`);
        creds[f.key] = v;
      }
      const first = Object.values(creds)[0] ?? "";
      await db.update(providers).set({ credentialsEnc: encrypt(creds), credentialHint: hint(first), credentialRotatedAt: new Date() }).where(eq(providers.id, id));
      await record(ctx, { type: p.credentialsEnc ? "provider.credentials_rotated" : "provider.credentials_set", entityType: "provider", entityId: id, after: { hint: hint(first) } });
      return { ok: true, hint: hint(first) };
    },
  },
  {
    method: "POST", path: "/providers/:id/test", perm: "providers.configure", tag: "providers", summary: "Test connectivity / credentials",
    handler: async ({ ctx, params }) => {
      const id = uuidParam(params.id);
      const [p] = await db.select().from(providers).where(and(eq(providers.id, id), eq(providers.orgId, ctx.orgId)));
      if (!p) throw notFound("provider");
      const r = await testProvider(p, ctx.orgId);
      await record(ctx, { type: "provider.tested", entityType: "provider", entityId: id, after: r });
      return r;
    },
  },
];

register(routes);
