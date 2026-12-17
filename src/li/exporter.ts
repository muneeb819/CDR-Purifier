/**
 * Spec §14.4 export engine. Each record is re-verified at export time (decision, freshness, suppression,
 * consent revocation, test data) and duplicate exports to the same destination are prevented.
 * VICIdial stays the telephony authority: we only hand it leads (CSV for list loading, or non_agent_api add_lead).
 */
import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { checkResults, consentRecords, decisions, exportJobs, exportRecords, integrations, leads, suppressionEntries } from "@/db/schema-li";
import { maskPhone, record } from "./audit";
import type { Ctx } from "./context";
import { ApiError, bad, notFound } from "./http/errors";
import { notify } from "./notify";
import { decrypt } from "./secrets";
import * as store from "./storage";

export type ExportOpts = {
  projectId?: string | null;
  jobId?: string | null;
  leadIds?: string[];
  destination: "csv" | "vicidial";
  integrationId?: string | null;
  includeConditional?: boolean;
  allowReexport?: boolean;
  testMode?: boolean;
  listId?: string;
};

export async function createExport(ctx: Ctx, o: ExportOpts) {
  if (!["csv", "vicidial"].includes(o.destination)) throw bad("destination must be csv or vicidial");
  if (o.destination === "vicidial") {
    if (!o.integrationId) throw bad("choose a VICIdial integration");
    const [i] = await db.select().from(integrations).where(and(eq(integrations.id, o.integrationId), eq(integrations.orgId, ctx.orgId), eq(integrations.kind, "vicidial")));
    if (!i) throw notFound("VICIdial integration");
    if (!(o.listId || i.config.listId)) throw bad("VICIdial list_id is required");
  }
  const [ex] = await db.insert(exportJobs).values({ orgId: ctx.orgId, projectId: o.projectId ?? null, jobId: o.jobId ?? null, destination: o.destination, integrationId: o.integrationId ?? null, options: o as unknown as Record<string, unknown>, status: "PENDING_APPROVAL", requestedBy: ctx.actor }).returning();
  await record(ctx, { type: "export.requested", entityType: "export", entityId: ex.id, after: { destination: o.destination, projectId: o.projectId, jobId: o.jobId, includeConditional: !!o.includeConditional } });
  return ex;
}

export async function approveExport(ctx: Ctx, id: string) {
  const [ex] = await db.select().from(exportJobs).where(and(eq(exportJobs.id, id), eq(exportJobs.orgId, ctx.orgId)));
  if (!ex) throw notFound("export");
  if (ex.status !== "PENDING_APPROVAL") throw new ApiError("CONFLICT", `export is ${ex.status}`);
  await db.update(exportJobs).set({ status: "RUNNING", approvedBy: ctx.actor, approvedAt: new Date() }).where(eq(exportJobs.id, id));
  await record(ctx, { type: "export.approved", entityType: "export", entityId: id });
  void runExport(ctx, id, false).catch(async (e) => {
    await db.update(exportJobs).set({ status: "FAILED", error: (e as Error).message.slice(0, 500), completedAt: new Date() }).where(eq(exportJobs.id, id));
  });
  return { id, status: "RUNNING" };
}

export async function retryExport(ctx: Ctx, id: string) {
  const [ex] = await db.select().from(exportJobs).where(and(eq(exportJobs.id, id), eq(exportJobs.orgId, ctx.orgId)));
  if (!ex) throw notFound("export");
  if (!["COMPLETED", "COMPLETED_WITH_ERRORS", "FAILED"].includes(ex.status)) throw new ApiError("CONFLICT", `export is ${ex.status}`);
  await db.update(exportJobs).set({ status: "RUNNING", error: null }).where(eq(exportJobs.id, id));
  await record(ctx, { type: "export.retry", entityType: "export", entityId: id });
  void runExport(ctx, id, true);
  return { id, status: "RUNNING" };
}

type LeadRow = typeof leads.$inferSelect;

/** Re-verify one lead right now. Returns null when it may be exported, else the reason. */
export async function exportBlocker(lead: LeadRow, o: ExportOpts, destKey: string): Promise<string | null> {
  const ok = ["ELIGIBLE_UNDER_POLICY", ...(o.includeConditional ? ["CONDITIONALLY_ELIGIBLE"] : [])];
  const [dec] = await db.select().from(decisions).where(eq(decisions.leadId, lead.id)).orderBy(desc(decisions.createdAt)).limit(1);
  if (!dec) return "no decision on record";
  if (!ok.includes(dec.classification)) return `current decision is ${dec.classification}`;
  const now = new Date();
  if (dec.assessmentId) {
    const res = await db.select().from(checkResults).where(and(eq(checkResults.assessmentId, dec.assessmentId), sql`explanation not like '[superseded attempt]%'`));
    if (!o.testMode && res.some((r) => r.isTest)) return "decision relied on TEST FIXTURE data";
    const stale = res.find((r) => r.expiresAt && r.expiresAt < now);
    if (stale) return `${stale.category} result expired on ${stale.expiresAt!.toISOString().slice(0, 10)}; reprocess the lead`;
  }
  if (lead.primaryE164) {
    const sup = await db.select({ id: suppressionEntries.id }).from(suppressionEntries).where(and(
      eq(suppressionEntries.orgId, lead.orgId), eq(suppressionEntries.phone, lead.primaryE164), isNull(suppressionEntries.removedAt),
      lte(suppressionEntries.effectiveFrom, now), or(isNull(suppressionEntries.effectiveTo), gt(suppressionEntries.effectiveTo, now)),
      or(eq(suppressionEntries.scope, "organization"), lead.projectId ? eq(suppressionEntries.projectId, lead.projectId) : sql`false`),
    )).limit(1);
    if (sup.length) return "number was suppressed after the decision";
    const rev = await db.select({ id: consentRecords.id }).from(consentRecords).where(and(eq(consentRecords.orgId, lead.orgId), eq(consentRecords.phone, lead.primaryE164), gt(consentRecords.revokedAt, dec.createdAt))).limit(1);
    if (rev.length) return "consent was revoked after the decision";
  }
  if (!o.allowReexport) {
    const prev = await db.select({ id: exportRecords.id }).from(exportRecords).where(and(eq(exportRecords.orgId, lead.orgId), eq(exportRecords.destinationKey, destKey), eq(exportRecords.leadId, lead.id), eq(exportRecords.status, "exported"))).limit(1);
    if (prev.length) return "already exported to this destination";
  }
  return null;
}

const CSV_COLS = ["vendor_lead_code", "source_id", "phone_number", "phone_code", "first_name", "last_name", "address1", "city", "state", "postal_code", "email", "comments"];
const esc = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : "") + s.replace(/"/g, '""')}"` : s;
};

async function runExport(ctx: Ctx, id: string, retryOnly: boolean) {
  const [ex] = await db.select().from(exportJobs).where(eq(exportJobs.id, id));
  const o = ex.options as unknown as ExportOpts;
  let integ: typeof integrations.$inferSelect | undefined;
  if (ex.destination === "vicidial") [integ] = await db.select().from(integrations).where(eq(integrations.id, ex.integrationId!));
  const listId = String(o.listId ?? integ?.config.listId ?? "");
  const destKey = ex.destination === "csv" ? `csv:${ex.projectId ?? "all"}` : `vicidial:${integ?.id}:${listId}`;
  const key = `exports/${ex.orgId}/${id}.csv`;
  const out = ex.destination === "csv" && !retryOnly ? store.writer(key) : null;
  out?.write(CSV_COLS.join(",") + "\n");

  const counts = { total: 0, exported: 0, skipped: 0, failed: 0 };
  let cursor = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const where = [eq(leads.orgId, ex.orgId), gt(leads.id, cursor), isNull(leads.anonymizedAt)];
    if (retryOnly) where.push(sql`id in (select lead_id from export_records where export_id = ${id} and status = 'failed')`);
    else {
      where.push(sql`decision in ('ELIGIBLE_UNDER_POLICY', 'CONDITIONALLY_ELIGIBLE')`);
      if (ex.projectId) where.push(eq(leads.projectId, ex.projectId));
      if (ex.jobId) where.push(eq(leads.lastJobId, ex.jobId));
      if (o.leadIds?.length) where.push(sql`id = any(${sql.param(o.leadIds)}::uuid[])`);
    }
    const page = await db.select().from(leads).where(and(...where)).orderBy(leads.id).limit(500);
    if (!page.length) break;
    cursor = page[page.length - 1].id;
    for (const lead of page) {
      counts.total++;
      const why = await exportBlocker(lead, o, destKey);
      if (why) {
        counts.skipped++;
        await upsertRec(id, lead, destKey, "skipped", why, null, null);
        continue;
      }
      if (ex.destination === "csv") {
        out!.write([lead.id, lead.sourceId, lead.primaryE164?.replace(/^\+1/, ""), "1", lead.firstName, lead.lastName, lead.address, lead.city, lead.state, lead.zip, lead.email, `MMA ${lead.decision} ${lead.decisionAt?.toISOString().slice(0, 10) ?? ""}`].map(esc).join(",") + "\n");
        counts.exported++;
        await upsertRec(id, lead, destKey, "exported", null, null, null);
      } else {
        const r = await vicidialAddLead(integ!, listId, lead);
        if (r.ok) counts.exported++;
        else counts.failed++;
        await upsertRec(id, lead, destKey, r.ok ? "exported" : "failed", r.ok ? null : r.message, r.response, r.leadId);
      }
    }
  }
  if (out) await new Promise((r) => out.end(r));
  const agg = await db.execute(sql`select count(*) filter (where status='exported')::int exported, count(*) filter (where status='skipped')::int skipped, count(*) filter (where status='failed')::int failed, count(*)::int total from export_records where export_id = ${id}`);
  const a = agg.rows[0] as typeof counts;
  const status = a.failed ? "COMPLETED_WITH_ERRORS" : "COMPLETED";
  await db.update(exportJobs).set({ ...a, status, storageKey: out ? key : ex.storageKey, completedAt: new Date() }).where(eq(exportJobs.id, id));
  await record(ctx, { type: "export.completed", entityType: "export", entityId: id, after: { ...a, destination: ex.destination } });
  void notify(ex.orgId, "export.completed", { exportId: id, ...a, destination: ex.destination });
}

async function upsertRec(exportId: string, lead: LeadRow, destKey: string, status: string, reason: string | null, response: Record<string, unknown> | null, externalId: string | null) {
  await db.execute(sql`insert into export_records (export_id, lead_id, org_id, destination_key, status, reason, attempts, response, external_id)
    values (${exportId}, ${lead.id}, ${lead.orgId}, ${destKey}, ${status}, ${reason}, 1, ${response ? JSON.stringify(response) : null}::jsonb, ${externalId})
    on conflict (export_id, lead_id) do update set status = excluded.status, reason = excluded.reason, attempts = export_records.attempts + 1,
      response = excluded.response, external_id = excluded.external_id, at = now()`);
}

/** VICIdial non_agent_api.php function=add_lead (validate against the installed VICIdial version). */
export async function vicidialAddLead(integ: typeof integrations.$inferSelect, listId: string, lead: LeadRow) {
  let creds: Record<string, string> = {};
  try {
    creds = decrypt(integ.secretEnc);
  } catch {
    return { ok: false, message: "integration credentials cannot be decrypted", response: null, leadId: null };
  }
  const base = String(integ.config.url ?? "").replace(/\/+$/, "");
  const p = new URLSearchParams({
    source: "mma", user: String(integ.config.user ?? ""), pass: creds.password ?? "", function: "add_lead",
    phone_number: lead.primaryE164?.replace(/^\+1/, "") ?? "", phone_code: "1", list_id: listId,
    first_name: lead.firstName ?? "", last_name: lead.lastName ?? "", address1: lead.address ?? "", city: lead.city ?? "",
    state: lead.state ?? "", postal_code: lead.zip ?? "", email: lead.email ?? "", vendor_lead_code: lead.id,
    source_id: (lead.sourceId ?? "").slice(0, 50), comments: `MMA ${lead.decision}`,
  });
  if (integ.config.duplicateCheck) p.set("duplicate_check", String(integ.config.duplicateCheck));
  let last = "";
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`${base}/vicidial/non_agent_api.php?${p}`, { signal: AbortSignal.timeout(15_000) });
      const text = (await r.text()).trim().slice(0, 500);
      if (text.startsWith("SUCCESS")) {
        const leadId = text.split(" - ")[1]?.split("|")[2] ?? null;
        return { ok: true, message: "added", response: { text: text.replace(/\d{10}/, (m) => maskPhone(m) ?? m) }, leadId };
      }
      last = text || `HTTP ${r.status}`;
      if (text.startsWith("ERROR")) break; // permanent: duplicate, bad list, auth
    } catch (e) {
      last = (e as Error).message;
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  return { ok: false, message: last, response: { text: last }, leadId: null };
}
