/**
 * Spec §10.1 processing flow for one lead inside a job:
 * quality → internal suppression → consent → external compliance (with result cache) → enrichment →
 * aggregation → decision → audit. Persistence for one (job, lead) happens in a single transaction, once, so
 * retries never create duplicate assessments.
 */
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditEvents, checkResults, complianceAssessments, consentRecords, decisions, enrichmentResults, jobs, leadPhones,
  leads, policyVersions, qualityAssessments, scoringModels, suppressionEntries, tasks,
} from "@/db/schema-li";
import { DEFAULT_RULES, evaluateCallingTime } from "./calling-time";
import {
  decide, evaluateConsent, type CheckCategory, type CheckResult, type ConsentRec, type EnrichmentCapability, type ProfileConfig,
} from "./compliance";
import { withDefaults } from "./profiles";
import { runEnrichment, runExternalChecks } from "./providers/registry";
import { assessQuality, DEFAULT_THRESHOLDS, DEFAULT_WEIGHTS, type QualityThresholds, type QualityWeights } from "./quality";

const EXTERNAL: CheckCategory[] = ["national_dnc", "state_dnc", "litigator", "reassigned", "line_type"];

export class RetryLater extends Error {}

type Task = typeof tasks.$inferSelect;

export async function activeScoringModel(orgId: string) {
  const [m] = await db
    .select()
    .from(scoringModels)
    .where(and(or(eq(scoringModels.orgId, orgId), isNull(scoringModels.orgId)), eq(scoringModels.active, true)))
    .orderBy(desc(scoringModels.version))
    .limit(1);
  return m
    ? { version: m.version, weights: m.weights as unknown as QualityWeights, thresholds: m.thresholds as unknown as QualityThresholds }
    : { version: 1, weights: DEFAULT_WEIGHTS, thresholds: DEFAULT_THRESHOLDS };
}

/** Reuse a previous result when its freshness window has not passed and its inputs are unchanged (spec §11.4). */
async function cached(orgId: string, phone: string, cat: CheckCategory, days: number | undefined, consentDate: Date | null) {
  if (!days) return null;
  const since = new Date(Date.now() - days * 86400_000);
  const [r] = await db
    .select()
    .from(checkResults)
    .where(and(
      eq(checkResults.orgId, orgId), eq(checkResults.phone, phone), eq(checkResults.category, cat),
      gt(checkResults.checkedAt, since), inArray(checkResults.status, ["PASS", "FAIL", "WARNING"]),
      eq(checkResults.isTest, false), isNull(checkResults.cachedFrom),
    ))
    .orderBy(desc(checkResults.checkedAt))
    .limit(1);
  if (!r) return null;
  if (cat === "reassigned") {
    const used = r.consentDateUsed?.toISOString().slice(0, 10) ?? null;
    if (used !== (consentDate?.toISOString().slice(0, 10) ?? null)) return null;
  }
  if (r.expiresAt && r.expiresAt < new Date()) return null;
  return r;
}

export async function processTask(task: Task, worker: string): Promise<{ outcome: string }> {
  const [lead] = await db.select().from(leads).where(eq(leads.id, task.leadId));
  if (!lead) return { outcome: "lead_missing" };
  const [job] = await db.select().from(jobs).where(eq(jobs.id, task.jobId));
  if (!job) return { outcome: "job_missing" };

  // idempotency: a committed result for this (job, lead) means the work is already done
  const [already] = await db.select({ id: decisions.id }).from(decisions).where(and(eq(decisions.jobId, job.id), eq(decisions.leadId, lead.id), eq(decisions.kind, "engine"))).limit(1);
  if (already) return { outcome: "already_processed" };

  const [pv] = job.policyVersionId ? await db.select().from(policyVersions).where(eq(policyVersions.id, job.policyVersionId)) : [];
  if (!pv) throw new Error("job has no policy version");
  const profile: ProfileConfig = withDefaults(pv.config as Partial<ProfileConfig>);

  if (lead.duplicateOf && profile.skipDuplicates) {
    await db.transaction(async (tx) => {
      await tx.update(leads).set({ status: "DUPLICATE", lastJobId: job.id, updatedAt: new Date() }).where(eq(leads.id, lead.id));
    });
    return { outcome: "duplicate" };
  }

  const phones = await db.select().from(leadPhones).where(eq(leadPhones.leadId, lead.id));
  const phone = phones.find((p) => p.kind === "primary") ?? phones[0] ?? null;
  const now = new Date();
  const checks: CheckResult[] = [];
  let attempts: CheckResult[] = [];
  const enrich: { cap: EnrichmentCapability; out: Awaited<ReturnType<typeof runEnrichment>> }[] = [];
  let consentBest: ConsentRec | null = null;

  const isLastAttempt = task.attempts >= Math.min(task.maxAttempts, profile.retry.maxAttempts);

  if (phone?.valid && phone.e164) {
    const e164 = phone.e164;
    /* internal suppression: MMA-owned, never depends on a provider */
    if (profile.checks.internal_dnc !== "off") {
      const sup = await db
        .select()
        .from(suppressionEntries)
        .where(and(
          eq(suppressionEntries.orgId, lead.orgId), eq(suppressionEntries.phone, e164), isNull(suppressionEntries.removedAt),
          lte(suppressionEntries.effectiveFrom, now),
          or(isNull(suppressionEntries.effectiveTo), gt(suppressionEntries.effectiveTo, now)),
          or(eq(suppressionEntries.scope, "organization"), lead.projectId ? eq(suppressionEntries.projectId, lead.projectId) : sql`false`),
        ))
        .limit(1);
      checks.push(sup[0]
        ? { category: "internal_dnc", status: "FAIL", resultValue: "suppressed", reasonCode: "INTERNAL_SUPPRESSION", explanation: `${sup[0].reason} (source: ${sup[0].source}, since ${sup[0].effectiveFrom.toISOString().slice(0, 10)}, ${sup[0].scope})`, dataSource: "MMA internal suppression", provider: "mma.internal", evidenceRef: `suppression:${sup[0].id}` } as CheckResult
        : { category: "internal_dnc", status: "PASS", resultValue: "not_suppressed", reasonCode: "NOT_SUPPRESSED", explanation: "Not on organization or project suppression", dataSource: "MMA internal suppression", provider: "mma.internal" });
    }

    /* consent */
    const consents = await db.select().from(consentRecords).where(and(eq(consentRecords.orgId, lead.orgId), eq(consentRecords.phone, e164)));
    const ce = evaluateConsent(consents as ConsentRec[], profile.contactMode, now);
    consentBest = ce.best;
    if (profile.checks.consent !== "off") checks.push(ce.consent);
    if (profile.checks.ai_automated !== "off" || profile.contactMode === "ai_prerecorded") checks.push(ce.ai);
    const consentDate = ce.best?.consentAt ?? null;

    /* external compliance providers, cache first */
    const wanted = EXTERNAL.filter((c) => profile.checks[c] !== "off");
    const toRun: CheckCategory[] = [];
    for (const cat of wanted) {
      const hit = await cached(lead.orgId, e164, cat, profile.freshnessDays[cat], consentDate);
      if (hit) {
        checks.push({
          category: cat, status: hit.status as CheckResult["status"], resultValue: hit.resultValue, reasonCode: hit.reasonCode,
          explanation: `${hit.explanation} (cached result from ${hit.checkedAt.toISOString().slice(0, 10)})`, dataSource: hit.dataSource,
          provider: hit.provider, jurisdiction: hit.jurisdiction, consentDateUsed: hit.consentDateUsed, ruleVersion: hit.ruleVersion,
          details: { cachedFrom: hit.id },
        });
      } else toRun.push(cat);
    }
    if (toRun.length) {
      const q = { e164, national: phone.national ?? e164.replace(/^\+1/, ""), state: lead.state ?? phone.region, zip: lead.zip, consentDate, leadRef: lead.id.slice(0, 8) };
      const out = await runExternalChecks(q, toRun, { orgId: lead.orgId, jobId: job.id, timeoutMs: profile.timeoutMs, allowFallback: profile.allowFallback, prefs: profile.providerPrefs as Record<string, string[]> });
      checks.push(...out.final);
      attempts = out.attempts.filter((a) => !out.final.includes(a));
    }

    /* line-type policy: autodialed or AI calls to wireless need consent the profile can rely on */
    const lt = checks.find((c) => c.category === "line_type");
    if (lt && lt.status === "PASS" && profile.contactMode !== "live_agent" && ["wireless", "voip"].includes(lt.resultValue ?? "") && ce.consent.status !== "PASS") {
      lt.status = "FAIL";
      lt.reasonCode = "WIRELESS_NO_CONSENT";
      lt.explanation = `${lt.resultValue} number and the ${profile.contactMode === "atds" ? "autodialed" : "AI / prerecorded"} profile requires verified prior express consent, which is not on file`;
    }

    /* calling time */
    if (profile.checks.calling_time !== "off") {
      const ct = evaluateCallingTime([lead.state, phone.region], now, profile.callingRules ?? DEFAULT_RULES);
      checks.push({ category: "calling_time", status: ct.status, resultValue: ct.allowedNow ? "allowed_now" : "restricted_now", reasonCode: ct.reasonCode, explanation: ct.explanation, jurisdiction: ct.jurisdiction, ruleVersion: ct.ruleVersion, dataSource: "MMA calling-time rules", provider: "mma.internal", details: { zones: ct.zones, localTimes: ct.localTimes, window: ct.window } });
    }

    /* enrichment */
    for (const cap of Object.keys(profile.enrichment) as EnrichmentCapability[]) {
      if (!profile.enrichment[cap]) continue;
      const q = { e164, national: phone.national ?? "", state: lead.state, zip: lead.zip, consentDate, leadRef: lead.id.slice(0, 8) };
      enrich.push({ cap, out: await runEnrichment(q, cap, { orgId: lead.orgId, jobId: job.id, timeoutMs: profile.timeoutMs, allowFallback: profile.allowFallback }) });
    }
  }

  /* quality */
  const model = await activeScoringModel(lead.orgId);
  const disc = enrich.find((e) => e.cap === "disconnect")?.out;
  const own = enrich.find((e) => e.cap === "right_party")?.out;
  const quality = assessQuality({
    firstName: lead.firstName, lastName: lead.lastName, email: lead.email, address: lead.address, city: lead.city, state: lead.state,
    zip: lead.zip, country: lead.country, leadSource: lead.leadSource,
    phone: phone ? { raw: phone.raw, valid: phone.valid, e164: phone.e164, numberType: phone.numberType, region: phone.region, error: phone.error, country: phone.country } : null,
    expectedCountry: lead.country ?? "US", isDuplicate: !!lead.duplicateOf,
    disconnected: disc?.status === "ok" ? disc.disconnected ?? null : null,
    ownershipMatch: own?.status === "ok" ? own.ownershipMatch : undefined,
  }, model.weights, model.thresholds, model.version);

  const hasTest = checks.some((c) => c.isTest) || enrich.some((e) => e.out?.isTest);
  const retryPending = !isLastAttempt;
  const d = decide({
    phoneValid: !!phone?.valid, checks, profile, quality: { category: quality.category, score: quality.score }, retryPending,
    verifiedExpressWrittenConsent: !!consentBest && consentBest.consentType === "express_written" && consentBest.evidenceStatus === "verified",
  });
  if (hasTest) d.reasons.push("TEST DATA: one or more results came from the test fixture provider; not valid for real calling decisions");

  if (d.classification === "PENDING") {
    await db.update(leads).set({ status: "PROCESSING", decision: "PENDING", decisionReason: d.summary, decisionAt: now, lastJobId: job.id, updatedAt: now }).where(eq(leads.id, lead.id));
    throw new RetryLater(d.reasons[0]);
  }

  /* persist once, atomically */
  await db.transaction(async (tx) => {
    await tx.insert(qualityAssessments).values({ orgId: lead.orgId, leadId: lead.id, jobId: job.id, score: quality.score, category: quality.category, modelVersion: quality.modelVersion, checks: quality.checks as unknown as Record<string, unknown>[], missing: quality.missing, failed: quality.failed });
    const [assess] = await tx.insert(complianceAssessments).values({ orgId: lead.orgId, leadId: lead.id, phoneId: phone?.id ?? null, jobId: job.id, policyVersionId: pv.id }).returning();
    const rows = [...checks.map((c) => ({ c, attempt: false })), ...attempts.map((c) => ({ c, attempt: true }))];
    if (rows.length) {
      await tx.insert(checkResults).values(rows.map(({ c, attempt }) => {
        const days = profile.freshnessDays[c.category];
        const cachedFrom = (c.details?.cachedFrom as string | undefined) ?? null;
        return {
          orgId: lead.orgId, assessmentId: assess.id, leadId: lead.id, phone: phone?.e164 ?? null, category: c.category,
          status: c.status, resultValue: c.resultValue ?? null, reasonCode: c.reasonCode ?? null,
          explanation: attempt ? `[superseded attempt] ${c.explanation}` : c.explanation,
          dataSource: c.dataSource ?? null, provider: c.provider ?? null, providerRef: c.providerRef ?? null,
          providerRequestId: (c.details?.providerRequestId as number | undefined) ?? null,
          checkedAt: now, expiresAt: days && ["PASS", "FAIL", "WARNING"].includes(c.status) ? new Date(now.getTime() + days * 86400_000) : null,
          consentDateUsed: c.consentDateUsed ?? null, jurisdiction: c.jurisdiction ?? null, evidenceRef: c.evidenceRef ?? null,
          ruleVersion: c.ruleVersion ?? null, error: c.error ?? null,
          reviewRequired: c.status === "MANUAL_REVIEW_REQUIRED" || (c.status !== "PASS" && profile.checks[c.category] === "required" && c.status !== "FAIL"),
          cachedFrom, isTest: !!c.isTest, details: c.details ?? null,
        };
      }));
    }
    for (const e of enrich) {
      if (!e.out) continue;
      await tx.insert(enrichmentResults).values({
        orgId: lead.orgId, leadId: lead.id, jobId: job.id, capability: e.cap, provider: e.out.provider, providerRequestId: e.out.requestId,
        requested: { phone: "ref:lead_phone", capability: e.cap }, returned: e.out.returned, status: e.out.status, confidence: e.out.confidence ?? null,
        units: e.out.units ?? null, error: e.out.error ?? null, isTest: e.out.isTest,
        expiresAt: profile.freshnessDays[e.cap] ? new Date(now.getTime() + profile.freshnessDays[e.cap]! * 86400_000) : null,
      });
    }
    const [dec] = await tx.insert(decisions).values({ orgId: lead.orgId, leadId: lead.id, jobId: job.id, assessmentId: assess.id, classification: d.classification, reasons: d.reasons, summary: d.summary, policyVersionId: pv.id, policyVersion: pv.version, kind: "engine" }).returning();
    await tx.update(leads).set({ status: "PROCESSED", qualityScore: quality.score, qualityCategory: quality.category, decision: d.classification, decisionReason: d.summary, decisionAt: now, lastJobId: job.id, updatedAt: now }).where(eq(leads.id, lead.id));
    await tx.insert(auditEvents).values({ orgId: lead.orgId, actor: `worker:${worker}`, actorKind: "system", eventType: "lead.assessed", entityType: "lead", entityId: lead.id, correlationId: job.id, after: { decisionId: dec.id, classification: d.classification, quality: quality.category, score: quality.score, policyVersion: pv.version, checks: checks.map((c) => `${c.category}:${c.status}`) } });
  });
  return { outcome: d.classification };
}
