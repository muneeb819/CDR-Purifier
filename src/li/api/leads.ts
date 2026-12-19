import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  auditEvents, checkResults, complianceAssessments, consentRecords, decisions, enrichmentResults, exportRecords, importErrors,
  imports, jobs, leadPhones, leads, processingProfiles, providerRequests, providers, qualityAssessments, suppressionEntries, tasks,
} from "@/db/schema-li";
import { maskPhone, record } from "../audit";
import type { Ctx } from "../context";
import { ApiError, bad, notFound } from "../http/errors";
import { csvResponse, page, register, str, uuidParam, type Route } from "../http/router";
import { commitImport, createJob, createLeadsDirect, defaultScrubProfileId, enqueue, MAX_IMPORT_MB, scrubImport, stageUpload } from "../importer";
import { assessScrubReadiness } from "../scrub-readiness";
import { listCounts } from "@/lib/suppression";
import { setJobState } from "../worker";

/** Whether DNC, state DNC and litigator checks have a working source for this organization right now. */
export async function scrubReadiness(ctx: Ctx) {
  const rows = await db.select().from(providers).where(eq(providers.orgId, ctx.orgId));
  const lists = (await listCounts()).filter((l) => ["federal", "state", "litigator"].includes(l.list));
  return assessScrubReadiness(
    rows.map((p) => ({ adapter: p.adapter, enabled: p.enabled, hasCredentials: !!p.credentialsEnc, maxAgeDays: Number((p.config as Record<string, unknown> | null)?.maxAgeDays ?? 31) })),
    lists,
  );
}

const SORTABLE: Record<string, string> = { created: "l.created_at", score: "l.quality_score", decision: "l.decision", name: "l.last_name", state: "l.state", updated: "l.updated_at" };

/** Mask PII for principals without pii.view (spec §13.4). */
export function maskLead<T extends Record<string, unknown>>(ctx: Ctx, l: T): T {
  if (ctx.perms.has("pii.view")) return l;
  const m: Record<string, unknown> = { ...l };
  for (const k of ["primary_e164", "primaryE164", "e164", "raw", "national", "phone"]) if (m[k]) m[k] = maskPhone(String(m[k]));
  for (const k of ["email"]) if (m[k]) m[k] = String(m[k]).replace(/^(.).*(@.*)$/, "$1•••$2");
  for (const k of ["last_name", "lastName", "address", "dob"]) if (m[k]) m[k] = String(m[k]).slice(0, 1) + "•••";
  for (const k of ["full_name", "fullName"]) if (m[k]) m[k] = String(m[k]).split(" ")[0] + " •••";
  if (m.original) m.original = "[hidden: requires pii.view]";
  return m as T;
}

const PHONE_RE = /(?<![\w-])\+?\d[\d\s().-]{8,}\d(?![\w-])/g;
const EMAIL_RE = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const PII_KEYS = new Set(["primary_e164", "primaryE164", "e164", "raw", "national", "phone", "email", "address", "dob", "last_name", "lastName", "full_name", "fullName"]);

/** Recursively mask phone numbers and emails in nested data (check rows, quality details, provider payloads) for callers without pii.view. */
export function redactDeep(v: unknown): unknown {
  if (typeof v === "string") return v.replace(PHONE_RE, (m) => (m.replace(/\D/g, "").length >= 10 ? (maskPhone(m) ?? "•••") : m)).replace(EMAIL_RE, "$1•••$2");
  if (Array.isArray(v)) return v.map(redactDeep);
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = /(^id$|Id$|_id$|Ref$|_ref$)/.test(k) ? x : PII_KEYS.has(k) && x != null && typeof x !== "object" ? (k.toLowerCase().includes("phone") || k.includes("164") || k === "raw" || k === "national" ? (maskPhone(String(x)) ?? "•••") : "•••") : redactDeep(x);
    return o;
  }
  return v;
}

function leadFilters(ctx: Ctx, q: URLSearchParams): SQL {
  const parts: SQL[] = [sql`l.org_id = ${ctx.orgId}`, sql`l.anonymized_at is null`];
  const eqf = (param: string, col: string) => {
    const v = q.get(param);
    if (v) parts.push(sql`${sql.raw(col)} = ${v}`);
  };
  eqf("projectId", "l.project_id");
  eqf("importId", "l.import_id");
  eqf("jobId", "l.last_job_id");
  // decision=A,B selects several (the upload page's "Keep" download covers eligible and conditionally eligible)
  const decs = (q.get("decision") ?? "").split(",").map((d) => d.trim()).filter(Boolean);
  if (decs.length === 1) parts.push(sql`l.decision = ${decs[0]}`);
  else if (decs.length > 1) parts.push(sql`l.decision = any(${sql.param(decs)}::text[])`);
  eqf("quality", "l.quality_category");
  eqf("status", "l.status");
  eqf("state", "l.state");
  eqf("country", "l.country");
  eqf("source", "l.lead_source");
  eqf("campaign", "l.campaign_id");
  if (q.get("duplicate") === "true") parts.push(sql`l.duplicate_of is not null`);
  if (q.get("duplicate") === "false") parts.push(sql`l.duplicate_of is null`);
  if (q.get("from")) parts.push(sql`l.created_at >= ${q.get("from")}::timestamptz`);
  if (q.get("to")) parts.push(sql`l.created_at < (${q.get("to")}::date + 1)`);
  if (q.get("provider")) parts.push(sql`exists (select 1 from compliance_check_results c where c.lead_id = l.id and c.provider = ${q.get("provider")})`);
  const s = q.get("q")?.trim();
  if (s) {
    const digits = s.replace(/\D/g, "");
    if (digits.length >= 4) parts.push(sql`l.primary_e164 like ${"%" + digits.slice(-10) + "%"}`);
    else parts.push(sql`(l.full_name ilike ${"%" + s + "%"} or l.email ilike ${"%" + s + "%"} or l.source_id = ${s})`);
  }
  return sql.join(parts, sql` and `);
}

async function leadDetail(ctx: Ctx, id: string) {
  const [lead] = await db.select().from(leads).where(and(eq(leads.id, id), eq(leads.orgId, ctx.orgId)));
  if (!lead) throw notFound("lead");
  const pii = ctx.perms.has("pii.view");
  const [phones, quality, assessments, checks, decs, consent, enrich, sup, timeline, exports, taskRows] = await Promise.all([
    db.select().from(leadPhones).where(eq(leadPhones.leadId, id)),
    db.select().from(qualityAssessments).where(eq(qualityAssessments.leadId, id)).orderBy(desc(qualityAssessments.createdAt)),
    db.select().from(complianceAssessments).where(eq(complianceAssessments.leadId, id)).orderBy(desc(complianceAssessments.createdAt)),
    ctx.perms.has("compliance.view") ? db.select().from(checkResults).where(eq(checkResults.leadId, id)).orderBy(desc(checkResults.checkedAt)) : Promise.resolve([]),
    db.select().from(decisions).where(eq(decisions.leadId, id)).orderBy(desc(decisions.createdAt)),
    lead.primaryE164 ? db.select().from(consentRecords).where(and(eq(consentRecords.orgId, ctx.orgId), eq(consentRecords.phone, lead.primaryE164))).orderBy(desc(consentRecords.consentAt)) : Promise.resolve([]),
    db.select().from(enrichmentResults).where(eq(enrichmentResults.leadId, id)).orderBy(desc(enrichmentResults.createdAt)),
    lead.primaryE164 ? db.select().from(suppressionEntries).where(and(eq(suppressionEntries.orgId, ctx.orgId), eq(suppressionEntries.phone, lead.primaryE164))).orderBy(desc(suppressionEntries.createdAt)) : Promise.resolve([]),
    db.select().from(auditEvents).where(and(eq(auditEvents.entityType, "lead"), eq(auditEvents.entityId, id))).orderBy(desc(auditEvents.at)).limit(200),
    db.select().from(exportRecords).where(eq(exportRecords.leadId, id)).orderBy(desc(exportRecords.at)),
    db.select().from(tasks).where(eq(tasks.leadId, id)).orderBy(desc(tasks.createdAt)),
  ]);
  const reqIds = checks.map((c) => c.providerRequestId).filter((x): x is number => !!x);
  const reqs = reqIds.length ? await db.select().from(providerRequests).where(sql`id = any(${sql.param(reqIds)}::bigint[])`) : [];
  const [imp] = lead.importId ? await db.select({ id: imports.id, filename: imports.filename, createdAt: imports.createdAt }).from(imports).where(eq(imports.id, lead.importId)) : [];

  // unified activity timeline (spec §13.4)
  const tl: { at: Date; kind: string; text: string; ref?: string }[] = [];
  tl.push({ at: lead.createdAt, kind: "import", text: imp ? `Imported from ${imp.filename} (row ${lead.sourceRow})` : "Created", ref: lead.importId ?? undefined });
  for (const q of quality) tl.push({ at: q.createdAt, kind: "quality", text: `Quality ${q.category} (${q.score}/100, model v${q.modelVersion})` });
  for (const r of reqs) tl.push({ at: r.at, kind: "provider", text: `${r.adapter} ${r.capability}: ${r.ok ? "ok" : `failed (${r.errorCategory})`} ${r.latencyMs ?? ""} ms` });
  for (const d of decs) tl.push({ at: d.createdAt, kind: d.kind === "override" ? "override" : "decision", text: `${d.kind === "override" ? `Override by ${d.reviewer}: ` : ""}${d.classification} — ${d.summary ?? ""} (policy v${d.policyVersion ?? "?"})` });
  for (const e of exports) tl.push({ at: e.at, kind: "export", text: `Export ${e.status}${e.reason ? `: ${e.reason}` : ""} → ${e.destinationKey}` });
  for (const s of sup) tl.push({ at: s.createdAt, kind: "suppression", text: `Suppressed: ${s.reason} (${s.source})${s.removedAt ? `, removed ${s.removedAt.toISOString().slice(0, 10)}` : ""}` });
  for (const a of timeline.filter((a) => !["lead.assessed"].includes(a.eventType))) tl.push({ at: a.at, kind: "audit", text: `${a.eventType} by ${a.actor}${a.reason ? ` — ${a.reason}` : ""}` });
  tl.sort((a, b) => b.at.getTime() - a.at.getTime());

  const out = {
    lead: maskLead(ctx, lead as unknown as Record<string, unknown>),
    phones: phones.map((p) => maskLead(ctx, p as unknown as Record<string, unknown>)),
    import: imp ?? null,
    quality, assessments, checks, decisions: decs,
    consent, enrichment: enrich, suppression: sup,
    exports, tasks: taskRows, providerRequests: reqs, timeline: tl.slice(0, 300),
  };
  if (pii) return out;
  // no pii.view: hide free-form source data and mask every nested phone / email (spec §9.3)
  out.lead = { ...out.lead, normalization: "[hidden: requires pii.view]", custom: "[hidden: requires pii.view]" };
  return redactDeep(out) as typeof out;
}

const routes: Route[] = [
  {
    method: "GET", path: "/leads", perm: "leads.read", tag: "leads", summary: "Search, filter, sort and page leads",
    handler: async ({ ctx, url }) => {
      const { limit, offset } = page(url);
      const where = leadFilters(ctx, url.searchParams);
      const sortCol = SORTABLE[url.searchParams.get("sort") ?? "created"] ?? "l.created_at";
      const dir = url.searchParams.get("dir") === "asc" ? "asc" : "desc";
      const [rows, total] = await Promise.all([
        db.execute(sql`select l.id, l.first_name, l.last_name, l.full_name, l.primary_e164, l.email, l.city, l.state, l.zip, l.country, l.lead_source, l.campaign_id,
          l.project_id, p.name project_name, l.status, l.quality_score, l.quality_category, l.decision, l.decision_reason, l.decision_at, l.duplicate_of, l.created_at, l.import_id, l.last_job_id
          from leads l left join projects p on p.id = l.project_id where ${where}
          order by ${sql.raw(sortCol)} ${sql.raw(dir)} nulls last, l.id limit ${limit} offset ${offset}`),
        db.execute(sql`select count(*)::int n from leads l where ${where}`),
      ]);
      return { rows: (rows.rows as Record<string, unknown>[]).map((r) => maskLead(ctx, r)), total: (total.rows[0] as { n: number }).n, limit, offset };
    },
  },
  {
    method: "GET", path: "/leads/export.csv", perm: ["leads.read", "exports.approve"], tag: "leads", summary: "Download the filtered lead table (masked unless pii.view)", raw: true,
    handler: async ({ ctx, url }) => {
      const where = leadFilters(ctx, url.searchParams);
      const r = await db.execute(sql`select l.id, l.first_name, l.last_name, l.primary_e164 phone, l.email, l.city, l.state, l.zip, l.lead_source, l.status, l.quality_score, l.quality_category, l.decision, l.decision_reason, l.decision_at, l.created_at from leads l where ${where} order by l.created_at desc limit 100000`);
      await record(ctx, { type: "leads.downloaded", entityType: "leads", after: { rows: r.rows.length, filters: Object.fromEntries(url.searchParams) } });
      return csvResponse("leads.csv", (r.rows as Record<string, unknown>[]).map((x) => maskLead(ctx, x)));
    },
  },
  {
    method: "GET", path: "/leads/:id", perm: "leads.read", tag: "leads", summary: "Lead profile: original + normalized data, quality, compliance, consent, enrichment, decisions, timeline",
    handler: async ({ ctx, params }) => leadDetail(ctx, uuidParam(params.id)),
  },
  {
    method: "POST", path: "/leads", perm: "leads.create", tag: "leads", summary: "Manual entry or REST submission of one or many leads; returns an import id and, with profileId, a job id",
    handler: async ({ ctx, body }) => {
      const b = await body();
      const list: Record<string, unknown>[] = Array.isArray(b.leads) ? b.leads : b.lead ? [b.lead] : Array.isArray(b) ? b : [];
      if (!list.length) throw bad("send { lead: {...} } or { leads: [...] }");
      if (list.length > 10000) throw bad("at most 10,000 leads per request; upload a file for more");
      const projectId = b.projectId ? uuidParam(b.projectId, "projectId") : null;
      const staged = await createLeadsDirect(ctx, list, { projectId, source: b.source ?? (list.length === 1 ? "manual entry" : "REST API") });
      const res = await commitImport(ctx, staged.id, { mapping: b.mapping ?? staged.mapping, projectId, profileId: b.profileId ?? null, startJob: !!b.profileId || b.process === true, jobName: b.jobName });
      return { ...res, mapping: staged.mapping };
    },
  },
  {
    method: "POST", path: "/leads/reprocess", perm: "jobs.create", tag: "leads", summary: "Create a job that re-evaluates selected leads (new assessments; history kept)",
    handler: async ({ ctx, body }) => {
      const b = await body();
      const ids: string[] = (b.leadIds ?? []).map((x: string) => uuidParam(x, "leadId"));
      if (!ids.length) throw bad("leadIds required");
      if (ids.length > 50000) throw bad("at most 50,000 leads per reprocess job");
      if (!b.profileId) throw bad("profileId required");
      const job = await createJob(ctx, { projectId: b.projectId ?? null, profileId: uuidParam(b.profileId, "profileId"), name: str(b.name, 200) ?? `Reprocess ${ids.length} lead(s)`, source: "reprocess" });
      const n = await enqueue(job.id, { leadIds: ids });
      return { jobId: job.id, queued: n };
    },
  },
  {
    method: "POST", path: "/leads/:id/anonymize", perm: "leads.delete", tag: "leads", summary: "Anonymize a lead's personal data (assessment history and decisions are kept)",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      const b = await body();
      const reason = str(b.reason, 300);
      if (!reason) throw bad("a reason is required");
      const [l] = await db.select().from(leads).where(and(eq(leads.id, id), eq(leads.orgId, ctx.orgId)));
      if (!l) throw notFound("lead");
      await db.transaction(async (tx) => {
        await tx.update(leads).set({ firstName: null, lastName: null, fullName: null, email: null, address: null, dob: null, primaryE164: null, original: { anonymized: true }, custom: {}, normalization: {}, anonymizedAt: new Date(), updatedAt: new Date() }).where(eq(leads.id, id));
        await tx.update(leadPhones).set({ raw: null, e164: null, national: null }).where(eq(leadPhones.leadId, id));
      });
      await record(ctx, { type: "lead.anonymized", entityType: "lead", entityId: id, reason });
      return { ok: true };
    },
  },

  /* imports */
  {
    method: "POST", path: "/imports", perm: "lists.upload", tag: "imports", summary: `Upload a CSV / XLSX / JSON / JSONL file as the raw request body (?filename=&projectId=), max ${MAX_IMPORT_MB} MB. Returns headers, preview and suggested mapping`,
    handler: async ({ ctx, req, url }) => {
      if (!req.body) throw bad("request body is empty");
      const len = Number(req.headers.get("content-length") ?? 0);
      if (len > MAX_IMPORT_MB * 1048576) throw new ApiError("LIMIT_EXCEEDED", `file exceeds ${MAX_IMPORT_MB} MB`);
      const pid = url.searchParams.get("projectId");
      return stageUpload(ctx, { filename: url.searchParams.get("filename") ?? "upload.csv", projectId: pid ? uuidParam(pid, "projectId") : null, body: req.body });
    },
  },
  {
    method: "GET", path: "/imports", perm: "leads.read", tag: "imports", summary: "Import history",
    handler: async ({ ctx, url }) => {
      const { limit, offset } = page(url);
      const r = await db.execute(sql`select i.*, p.name project_name from imports i left join projects p on p.id = i.project_id where i.org_id = ${ctx.orgId} order by i.created_at desc limit ${limit} offset ${offset}`);
      return r.rows;
    },
  },
  {
    method: "GET", path: "/imports/:id", perm: "leads.read", tag: "imports", summary: "Import status and counts",
    handler: async ({ ctx, params }) => {
      const [i] = await db.select().from(imports).where(and(eq(imports.id, uuidParam(params.id)), eq(imports.orgId, ctx.orgId)));
      if (!i) throw notFound("import");
      const [errs, dec, reasons, readiness] = await Promise.all([
        db.execute(sql`select severity, count(*)::int n from import_errors where import_id = ${i.id} group by severity`),
        db.execute(sql`select decision, count(*)::int n from leads where import_id = ${i.id} and org_id = ${ctx.orgId} group by decision`),
        db.execute(sql`select decision, decision_reason reason, count(*)::int n from leads where import_id = ${i.id} and org_id = ${ctx.orgId} and decision in ('BLOCKED', 'REVIEW_REQUIRED') and decision_reason is not null group by 1, 2 order by 3 desc limit 8`),
        scrubReadiness(ctx),
      ]);
      // Plain result for the upload page: how many to keep, remove, check by hand, and how many are still waiting.
      const by = Object.fromEntries((dec.rows as { decision: string; n: number }[]).map((r) => [r.decision, r.n]));
      const result = {
        keep: (by.ELIGIBLE_UNDER_POLICY ?? 0) + (by.CONDITIONALLY_ELIGIBLE ?? 0),
        remove: by.BLOCKED ?? 0,
        review: by.REVIEW_REQUIRED ?? 0,
        waiting: (by.PENDING ?? 0) + (by.NOT_EVALUATED ?? 0),
        topReasons: reasons.rows,
      };
      return { ...i, errorCounts: errs.rows, result, readiness };
    },
  },
  {
    method: "POST", path: "/imports/:id/commit", perm: ["lists.upload", "jobs.create"], tag: "imports", summary: "Apply the column mapping, validate and normalize in the background, then queue a processing job",
    handler: async ({ ctx, params, body }) => {
      const b = await body();
      if (!b.mapping || typeof b.mapping !== "object") throw bad("mapping { header: field } required");
      return commitImport(ctx, uuidParam(params.id), { mapping: b.mapping, projectId: b.projectId ?? null, profileId: b.profileId ?? null, startJob: b.startJob !== false, jobName: str(b.jobName, 200) ?? undefined, priority: b.priority });
    },
  },
  {
    method: "POST", path: "/imports/:id/scrub", perm: ["lists.upload", "jobs.create"], tag: "imports", summary: "Scrub the leads of a file that was only checked: queues a job with the chosen or default scrub profile",
    handler: async ({ ctx, params, body }) => {
      const b = await body().catch(() => ({}) as Record<string, unknown>);
      return scrubImport(ctx, uuidParam(params.id), { profileId: b?.profileId ? uuidParam(String(b.profileId), "profileId") : null });
    },
  },
  {
    method: "GET", path: "/scrub-readiness", perm: "leads.read", tag: "imports", summary: "Whether National DNC, state DNC and litigator checks have a working source, in plain words, plus the default scrub profile",
    handler: async ({ ctx, url }) => {
      const projectId = url.searchParams.get("projectId");
      return { ...(await scrubReadiness(ctx)), defaultProfileId: await defaultScrubProfileId(ctx, projectId ? uuidParam(projectId, "projectId") : null) };
    },
  },
  {
    method: "GET", path: "/imports/:id/errors.csv", perm: "leads.read", tag: "imports", summary: "Import error report: row number, field, rejected value, reason", raw: true,
    handler: async ({ ctx, params }) => {
      const [i] = await db.select().from(imports).where(and(eq(imports.id, uuidParam(params.id)), eq(imports.orgId, ctx.orgId)));
      if (!i) throw notFound("import");
      const rows = await db.select({ row: importErrors.rowNumber, field: importErrors.field, value: importErrors.value, reason: importErrors.reason, severity: importErrors.severity }).from(importErrors).where(eq(importErrors.importId, i.id)).orderBy(importErrors.rowNumber).limit(500000);
      return csvResponse(`import-${i.id.slice(0, 8)}-errors.csv`, ctx.perms.has("pii.view") ? rows : rows.map((r) => ({ ...r, value: r.field === "phone" ? maskPhone(r.value) : r.value })), ["row", "field", "value", "reason", "severity"]);
    },
  },

  /* jobs */
  {
    method: "GET", path: "/jobs", perm: "leads.read", tag: "jobs", summary: "Processing jobs",
    handler: async ({ ctx, url }) => {
      const { limit, offset } = page(url);
      const r = await db.execute(sql`select j.*, p.name project_name, pr.name profile_name,
        (select count(*)::int from processing_tasks t where t.job_id = j.id and t.status = 'queued') queued,
        (select count(*)::int from processing_tasks t where t.job_id = j.id and t.status = 'running') running
        from processing_jobs j left join projects p on p.id = j.project_id left join processing_profiles pr on pr.id = j.profile_id
        where j.org_id = ${ctx.orgId} ${url.searchParams.get("status") ? sql`and j.status = ${url.searchParams.get("status")}` : sql``}
        order by j.created_at desc limit ${limit} offset ${offset}`);
      return r.rows;
    },
  },
  {
    method: "GET", path: "/jobs/:id", perm: "leads.read", tag: "jobs", summary: "Job detail with measured throughput and an ETA from actual progress",
    handler: async ({ ctx, params }) => {
      const id = uuidParam(params.id);
      const [j] = await db.select().from(jobs).where(and(eq(jobs.id, id), eq(jobs.orgId, ctx.orgId)));
      if (!j) throw notFound("job");
      const [[prof], st, rate, dist, imp] = await Promise.all([
        db.select({ name: processingProfiles.name }).from(processingProfiles).where(eq(processingProfiles.id, j.profileId!)),
        db.execute(sql`select status, count(*)::int n from processing_tasks where job_id = ${id} group by status`),
        db.execute(sql`select count(*)::int n, extract(epoch from (max(finished_at) - min(finished_at)))::float span from processing_tasks where job_id = ${id} and status = 'done' and finished_at > now() - interval '5 minutes'`),
        db.execute(sql`select outcome, count(*)::int n from processing_tasks where job_id = ${id} and status = 'done' group by outcome`),
        j.importId ? db.select().from(imports).where(eq(imports.id, j.importId)) : Promise.resolve([]),
      ]);
      const byStatus = Object.fromEntries((st.rows as { status: string; n: number }[]).map((r) => [r.status, r.n]));
      const rr = rate.rows[0] as { n: number; span: number | null };
      const perSec = rr.n > 1 && rr.span ? rr.n / rr.span : null;
      const remaining = (byStatus.queued ?? 0) + (byStatus.running ?? 0);
      const elapsed = j.startedAt ? ((j.completedAt ?? new Date()).getTime() - j.startedAt.getTime()) / 1000 : null;
      return {
        ...j, profileName: prof?.name, tasks: byStatus, remaining, outcomes: dist.rows,
        throughputPerSec: perSec ? Math.round(perSec * 100) / 100 : null,
        etaSeconds: perSec && remaining && ["PROCESSING", "QUEUED"].includes(j.status) ? Math.round(remaining / perSec) : null,
        elapsedSeconds: elapsed, avgPerSec: elapsed && j.completed ? Math.round((j.completed / elapsed) * 100) / 100 : null,
        import: imp[0] ?? null,
      };
    },
  },
  ...(["pause", "resume", "cancel", "retry"] as const).map((action): Route => ({
    method: "POST", path: `/jobs/:id/${action}`, perm: "jobs.create", tag: "jobs",
    summary: action === "retry" ? "Re-queue dead-lettered / failed tasks" : `${action[0].toUpperCase()}${action.slice(1)} the job`,
    handler: async ({ ctx, params }) => {
      const id = uuidParam(params.id);
      const [j] = await db.select().from(jobs).where(and(eq(jobs.id, id), eq(jobs.orgId, ctx.orgId)));
      if (!j) throw notFound("job");
      const r = await setJobState(id, action);
      await record(ctx, { type: `job.${action}`, entityType: "job", entityId: id, before: { status: j.status } });
      return action === "retry" ? { requeued: r } : r;
    },
  })),
  {
    method: "GET", path: "/jobs/:id/tasks", perm: "leads.read", tag: "jobs", summary: "Job tasks (filter ?status=dead for errors)",
    handler: async ({ ctx, params, url }) => {
      const id = uuidParam(params.id);
      const { limit, offset } = page(url);
      const status = url.searchParams.get("status");
      const r = await db.execute(sql`select t.id, t.lead_id, t.status, t.attempts, t.max_attempts, t.last_error, t.outcome, t.run_after, t.finished_at, l.primary_e164, l.full_name
        from processing_tasks t join leads l on l.id = t.lead_id where t.job_id = ${id} and t.org_id = ${ctx.orgId} ${status ? sql`and t.status = ${status}` : sql``}
        order by t.id limit ${limit} offset ${offset}`);
      return (r.rows as Record<string, unknown>[]).map((x) => maskLead(ctx, x));
    },
  },
  {
    method: "GET", path: "/jobs/:id/results.csv", perm: "leads.read", tag: "jobs", summary: "Download per-lead results for a job", raw: true,
    handler: async ({ ctx, params }) => {
      const id = uuidParam(params.id);
      const r = await db.execute(sql`select l.id lead_id, l.source_id, l.first_name, l.last_name, l.primary_e164 phone, l.state, l.quality_score, l.quality_category,
          d.classification decision, d.summary decision_reason, d.policy_version, d.created_at decided_at, t.status task_status, t.last_error,
          (select string_agg(c.category || ':' || c.status, '; ' order by c.category) from compliance_check_results c where c.assessment_id = d.assessment_id and c.explanation not like '[superseded%') checks
        from processing_tasks t join leads l on l.id = t.lead_id
        left join compliance_decisions d on d.job_id = t.job_id and d.lead_id = t.lead_id and d.kind = 'engine'
        where t.job_id = ${id} and t.org_id = ${ctx.orgId} order by t.id`);
      await record(ctx, { type: "job.results_downloaded", entityType: "job", entityId: id, after: { rows: r.rows.length } });
      return csvResponse(`job-${id.slice(0, 8)}-results.csv`, (r.rows as Record<string, unknown>[]).map((x) => maskLead(ctx, x)));
    },
  },
  {
    method: "GET", path: "/jobs/:id/history", perm: "leads.read", tag: "jobs", summary: "Job event history",
    handler: async ({ ctx, params }) =>
      db.select().from(auditEvents).where(and(eq(auditEvents.orgId, ctx.orgId), eq(auditEvents.entityType, "job"), eq(auditEvents.entityId, uuidParam(params.id)))).orderBy(desc(auditEvents.at)).limit(200),
  },
];

register(routes);
