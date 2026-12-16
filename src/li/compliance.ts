/**
 * Spec §6 Compliance Intelligence: standardized check results, consent evaluation and the fail-closed decision
 * engine. Everything here is pure so it can be unit-tested against the §19.3 scenarios.
 */
import type { CallingRules } from "./calling-time";
import { qualityAtLeast, type QualityCategory } from "./quality";

export const CHECK_CATEGORIES = [
  "internal_dnc", "national_dnc", "state_dnc", "litigator", "reassigned", "line_type", "calling_time", "consent",
  "ai_automated",
] as const;
export type CheckCategory = (typeof CHECK_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<CheckCategory, string> = {
  internal_dnc: "Internal Do-Not-Call",
  national_dnc: "National Do-Not-Call",
  state_dnc: "State Do-Not-Call",
  litigator: "Litigator screening",
  reassigned: "Reassigned number",
  line_type: "Wireless / VoIP / line type",
  calling_time: "Calling time restrictions",
  consent: "Consent & permission",
  ai_automated: "AI / automated calling",
};

export const ENRICHMENT_CAPABILITIES = ["phone_id", "res_or_business", "right_party", "reverse_append", "disconnect"] as const;
export type EnrichmentCapability = (typeof ENRICHMENT_CAPABILITIES)[number];
export const ENRICHMENT_LABELS: Record<EnrichmentCapability, string> = {
  phone_id: "Phone type & carrier",
  res_or_business: "Residential / business",
  right_party: "Right-party verification",
  reverse_append: "Reverse phone append",
  disconnect: "Real-time disconnect",
};

export const CHECK_STATUSES = [
  "PASS", "FAIL", "WARNING", "UNKNOWN", "NOT_CHECKED", "ERROR", "EXPIRED", "MANUAL_REVIEW_REQUIRED",
] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export const DECISIONS = [
  "BLOCKED", "REVIEW_REQUIRED", "PENDING", "CONDITIONALLY_ELIGIBLE", "ELIGIBLE_UNDER_POLICY", "NOT_EVALUATED",
] as const;
export type Decision = (typeof DECISIONS)[number];

export const DECISION_LABELS: Record<Decision, string> = {
  BLOCKED: "Blocked",
  REVIEW_REQUIRED: "Review required",
  PENDING: "Pending",
  CONDITIONALLY_ELIGIBLE: "Conditionally eligible",
  ELIGIBLE_UNDER_POLICY: "Eligible under configured policy",
  NOT_EVALUATED: "Not evaluated",
};

export type CheckResult = {
  category: CheckCategory;
  status: CheckStatus;
  resultValue?: string | null;
  reasonCode?: string | null;
  explanation: string;
  dataSource?: string | null;
  provider?: string | null;
  providerRef?: string | null;
  jurisdiction?: string | null;
  evidenceRef?: string | null;
  consentDateUsed?: Date | null;
  expiresAt?: Date | null;
  ruleVersion?: string | null;
  error?: string | null;
  /** true when the failure is transient (timeout, 5xx, rate limit) and a retry may resolve it */
  retryable?: boolean;
  isTest?: boolean;
  details?: Record<string, unknown>;
};

export type CheckMode = "required" | "optional" | "off";
export type OnFail = "block" | "review" | "warn";
export type ContactMode = "live_agent" | "atds" | "ai_prerecorded";

export type ProfileConfig = {
  contactMode: ContactMode;
  checks: Record<CheckCategory, CheckMode>;
  onFail: Record<CheckCategory, OnFail>;
  enrichment: Partial<Record<EnrichmentCapability, boolean>>;
  freshnessDays: Partial<Record<CheckCategory | EnrichmentCapability, number>>;
  allowFallback: boolean;
  retry: { maxAttempts: number; baseDelayMs: number };
  timeoutMs: number;
  minQuality: QualityCategory | null;
  skipDuplicates: boolean;
  consentOverridesDnc: boolean;
  export: { allowConditional: boolean; requireFreshChecks: boolean };
  providerPrefs?: Partial<Record<CheckCategory | EnrichmentCapability, string[]>>;
  callingRules?: CallingRules;
};

/* ------------------------------------------------------------ consent */

export type ConsentRec = {
  id: string;
  consentAt: Date;
  consentType: string;
  evidenceStatus: string;
  evidenceRef: string | null;
  coversAutomated: boolean;
  coversAiVoice: boolean;
  expiresAt: Date | null;
  revokedAt: Date | null;
  seller: string | null;
};

export const CONSENT_TYPES = ["express_written", "express", "ebr_purchase", "ebr_inquiry", "verbal", "other"] as const;

/** EBR durations from the TSR/TCPA rules referenced in the research (sale 18 months, inquiry 3 months). */
function effectiveExpiry(c: ConsentRec): Date | null {
  if (c.expiresAt) return c.expiresAt;
  const d = new Date(c.consentAt);
  if (c.consentType === "ebr_purchase") return new Date(d.setUTCMonth(d.getUTCMonth() + 18));
  if (c.consentType === "ebr_inquiry") return new Date(d.setUTCMonth(d.getUTCMonth() + 3));
  return null;
}

export type ConsentEval = { consent: CheckResult; ai: CheckResult; best: ConsentRec | null; revoked: boolean };

export function evaluateConsent(records: ConsentRec[], mode: ContactMode, now = new Date()): ConsentEval {
  const sorted = [...records].sort((a, b) => b.consentAt.getTime() - a.consentAt.getTime());
  const latestRevocation = sorted.filter((r) => r.revokedAt).map((r) => r.revokedAt!.getTime()).sort((a, b) => b - a)[0];
  const live = sorted.filter((r) => !r.revokedAt && (!latestRevocation || r.consentAt.getTime() > latestRevocation));
  const unexpired = live.filter((r) => {
    const e = effectiveExpiry(r);
    return !e || e > now;
  });
  const base = { dataSource: "MMA consent records", provider: "mma.internal", ruleVersion: "consent/1" };

  let consent: CheckResult;
  let best: ConsentRec | null = null;
  if (!records.length) {
    consent = { ...base, category: "consent", status: "FAIL", reasonCode: "CONSENT_MISSING", explanation: "No consent record on file for this number (absence of a record is not consent)" };
  } else if (latestRevocation && !live.length) {
    consent = { ...base, category: "consent", status: "FAIL", reasonCode: "CONSENT_REVOKED", explanation: `Consent revoked on ${new Date(latestRevocation).toISOString().slice(0, 10)}` };
  } else if (!unexpired.length) {
    consent = { ...base, category: "consent", status: "FAIL", reasonCode: "CONSENT_EXPIRED", explanation: "All consent / EBR records for this number have expired" };
  } else {
    const needAuto = mode !== "live_agent";
    const fitting = unexpired.filter((r) => !needAuto || r.coversAutomated || r.coversAiVoice);
    best = (fitting.find((r) => r.evidenceStatus === "verified") ?? fitting[0]) || null;
    if (!best) {
      best = unexpired[0];
      consent = { ...base, category: "consent", status: "FAIL", reasonCode: "CONSENT_SCOPE", explanation: `Consent on file (${best.consentType}) does not cover automated dialing required by the ${mode} profile` };
    } else if (best.evidenceStatus === "rejected") {
      consent = { ...base, category: "consent", status: "FAIL", reasonCode: "EVIDENCE_REJECTED", explanation: "Consent evidence was reviewed and rejected" };
    } else if (best.evidenceStatus !== "verified") {
      consent = { ...base, category: "consent", status: "WARNING", reasonCode: "EVIDENCE_UNVERIFIED", explanation: `${best.consentType} consent from ${best.consentAt.toISOString().slice(0, 10)} on file; evidence not yet verified` };
    } else {
      consent = { ...base, category: "consent", status: "PASS", reasonCode: "CONSENT_VALID", explanation: `Verified ${best.consentType} consent from ${best.consentAt.toISOString().slice(0, 10)}` };
    }
    consent.evidenceRef = best.evidenceRef;
  }
  if (best) consent.details = { consentRecordId: best.id };

  // AI / prerecorded voice needs its own permission (spec §6.1-I): one kind of consent does not imply another.
  const aiRec = unexpired.find((r) => r.coversAiVoice && r.evidenceStatus === "verified") ?? unexpired.find((r) => r.coversAiVoice);
  const ai: CheckResult = !aiRec
    ? { ...base, category: "ai_automated", status: "FAIL", reasonCode: "AI_NOT_AUTHORIZED", explanation: "No consent on file that covers AI / artificial or prerecorded voice calls" }
    : aiRec.evidenceStatus === "verified"
      ? { ...base, category: "ai_automated", status: "PASS", reasonCode: "AI_AUTHORIZED", explanation: "Verified consent covers AI / prerecorded voice", evidenceRef: aiRec.evidenceRef }
      : { ...base, category: "ai_automated", status: "WARNING", reasonCode: "AI_EVIDENCE_UNVERIFIED", explanation: "AI-voice consent recorded but evidence is unverified", evidenceRef: aiRec.evidenceRef };

  return { consent, ai, best, revoked: !!latestRevocation && !live.length };
}

/* ------------------------------------------------------------ decision engine */

export type DecisionInput = {
  phoneValid: boolean;
  checks: CheckResult[];
  profile: ProfileConfig;
  quality: { category: QualityCategory; score: number } | null;
  /** attempts remain for transient errors on required checks */
  retryPending: boolean;
  verifiedExpressWrittenConsent: boolean;
};

export type DecisionOutput = { classification: Decision; reasons: string[]; summary: string };

const UNRESOLVED: CheckStatus[] = ["ERROR", "UNKNOWN", "NOT_CHECKED", "EXPIRED"];

/**
 * Fail-closed (spec §6.4): a timeout, outage, missing, null, partial, expired or unknown result on a mandatory
 * check never yields eligibility. Internal suppression and revoked consent always block.
 */
export function decide(input: DecisionInput): DecisionOutput {
  const { profile } = input;
  const block: string[] = [], review: string[] = [], warn: string[] = [], pending: string[] = [];

  if (!input.phoneValid) {
    return { classification: "BLOCKED", reasons: ["Invalid telephone number: it cannot be screened or dialed"], summary: "Invalid telephone number" };
  }

  for (const c of input.checks) {
    const mode = profile.checks[c.category] ?? "off";
    if (mode === "off") continue;
    const label = CATEGORY_LABELS[c.category];
    if (c.status === "FAIL") {
      if (c.category === "internal_dnc") { block.push(`Blocked by internal suppression: ${c.explanation}`); continue; }
      if (c.category === "consent" && c.reasonCode === "CONSENT_REVOKED") { block.push(`Consent revoked: ${c.explanation}`); continue; }
      if ((c.category === "national_dnc" || c.category === "state_dnc") && profile.consentOverridesDnc && input.verifiedExpressWrittenConsent) {
        warn.push(`${label} match exempted by verified express written consent (policy setting)`);
        continue;
      }
      const action = mode === "required" ? profile.onFail[c.category] ?? "block" : profile.onFail[c.category] === "block" ? "review" : profile.onFail[c.category] ?? "warn";
      (action === "block" ? block : action === "review" ? review : warn).push(`${label}: ${c.explanation}`);
    } else if (c.status === "MANUAL_REVIEW_REQUIRED") {
      review.push(`${label}: ${c.explanation}`);
    } else if (UNRESOLVED.includes(c.status)) {
      if (mode === "required") {
        if (c.status === "ERROR" && c.retryable && input.retryPending) pending.push(`${label}: provider unavailable, retry scheduled (${c.error ?? c.explanation})`);
        else review.push(`${label} unresolved (${c.status}): ${c.explanation}`);
      } else {
        warn.push(`Optional check ${label} not resolved (${c.status})`);
      }
    } else if (c.status === "WARNING") {
      warn.push(`${label}: ${c.explanation}`);
    }
  }

  // a required category with no result at all is NOT_CHECKED, never PASS
  for (const cat of Object.keys(profile.checks) as CheckCategory[]) {
    if (profile.checks[cat] === "required" && !input.checks.some((c) => c.category === cat)) {
      review.push(`${CATEGORY_LABELS[cat]} was required but not checked`);
    }
  }

  if (input.quality && profile.minQuality && !qualityAtLeast(input.quality.category, profile.minQuality)) {
    review.push(`Lead quality ${input.quality.category} is below the profile minimum ${profile.minQuality}`);
  }

  if (block.length) return { classification: "BLOCKED", reasons: [...block, ...review, ...warn], summary: block[0] };
  if (pending.length) return { classification: "PENDING", reasons: [...pending, ...review, ...warn], summary: "Mandatory checks have not completed" };
  if (review.length) return { classification: "REVIEW_REQUIRED", reasons: [...review, ...warn], summary: review[0] };
  if (warn.length) return { classification: "CONDITIONALLY_ELIGIBLE", reasons: warn, summary: warn[0] };
  return { classification: "ELIGIBLE_UNDER_POLICY", reasons: ["Mandatory checks completed successfully"], summary: "Mandatory checks completed successfully" };
}
