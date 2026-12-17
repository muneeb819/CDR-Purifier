/** Spec §10.2 reusable processing profiles. Templates are starting points; organizations copy and edit them. */
import type { CheckCategory, CheckMode, ContactMode, OnFail, ProfileConfig } from "./compliance";

const OFF: Record<CheckCategory, CheckMode> = {
  internal_dnc: "off", national_dnc: "off", state_dnc: "off", litigator: "off", reassigned: "off", line_type: "off",
  calling_time: "off", consent: "off", ai_automated: "off",
};

export const DEFAULT_ON_FAIL: Record<CheckCategory, OnFail> = {
  internal_dnc: "block",
  national_dnc: "block",
  state_dnc: "block",
  litigator: "block",
  reassigned: "block",
  line_type: "review",
  calling_time: "warn", // time-of-day is a dial-time condition, not a list-level block
  consent: "review",
  ai_automated: "block",
};

export const DEFAULT_FRESHNESS: ProfileConfig["freshnessDays"] = {
  national_dnc: 31, // FTC: registry data must be refreshed at least every 31 days
  state_dnc: 31,
  litigator: 30,
  reassigned: 30,
  line_type: 90,
  phone_id: 90,
  disconnect: 30,
  res_or_business: 180,
  right_party: 90,
};

function base(contactMode: ContactMode, checks: Partial<Record<CheckCategory, CheckMode>>, extra: Partial<ProfileConfig> = {}): ProfileConfig {
  return {
    contactMode,
    checks: { ...OFF, internal_dnc: "required", ...checks },
    onFail: { ...DEFAULT_ON_FAIL },
    enrichment: {},
    freshnessDays: { ...DEFAULT_FRESHNESS },
    allowFallback: true,
    retry: { maxAttempts: 4, baseDelayMs: 2000 },
    timeoutMs: 15000,
    minQuality: null,
    skipDuplicates: true,
    consentOverridesDnc: false,
    export: { allowConditional: false, requireFreshChecks: true },
    ...extra,
  };
}

export const TEMPLATES: { key: string; name: string; description: string; config: ProfileConfig }[] = [
  {
    key: "basic_validation", name: "Basic Lead Validation",
    description: "Normalization, quality scoring, duplicates and internal suppression. No external providers.",
    config: base("live_agent", { calling_time: "optional" }, { minQuality: "FAIR" }),
  },
  {
    key: "dnc_litigator", name: "DNC and Litigator Screening",
    description: "Internal, national and state DNC plus litigator screening for live-agent outbound.",
    config: base("live_agent", { national_dnc: "required", state_dnc: "required", litigator: "required", calling_time: "optional" }),
  },
  {
    key: "compliance_only", name: "Compliance-Only Screening",
    description: "All compliance categories for live-agent calling; no enrichment.",
    config: base("live_agent", { national_dnc: "required", state_dnc: "required", litigator: "required", reassigned: "optional", line_type: "optional", calling_time: "required", consent: "optional" }),
  },
  {
    key: "reassigned", name: "Reassigned Number Screening",
    description: "Reassigned-number check against the consent date, plus internal suppression.",
    config: base("live_agent", { reassigned: "required", consent: "optional" }),
  },
  {
    key: "phone_carrier", name: "Phone and Carrier Verification",
    description: "Line type, carrier and disconnect status through an authorized provider.",
    config: base("live_agent", { line_type: "required" }, { enrichment: { phone_id: true, disconnect: true } }),
  },
  {
    key: "full_intelligence", name: "Full Lead Intelligence",
    description: "Quality, every compliance category and enrichment for autodialed (ATDS) campaigns.",
    config: base("atds", {
      national_dnc: "required", state_dnc: "required", litigator: "required", reassigned: "required", line_type: "required",
      calling_time: "required", consent: "required",
    }, { minQuality: "FAIR", enrichment: { phone_id: true, res_or_business: true, disconnect: true } }),
  },
  {
    key: "ai_voice", name: "AI / Prerecorded Voice Campaign",
    description: "Strictest profile: AI-voice consent must be on file and verified, plus all DNC checks.",
    config: base("ai_prerecorded", {
      national_dnc: "required", state_dnc: "required", litigator: "required", reassigned: "required", line_type: "optional",
      calling_time: "required", consent: "required", ai_automated: "required",
    }, { minQuality: "GOOD" }),
  },
];

/** Fill any keys missing from a stored config (older versions) with defaults so evaluation is total. */
export function withDefaults(c: Partial<ProfileConfig>): ProfileConfig {
  const b = base(c.contactMode ?? "live_agent", {});
  const checks = { ...b.checks, ...(c.checks ?? {}) };
  // AI / prerecorded voice always needs the AI-consent check, whatever the saved toggle says.
  if ((c.contactMode ?? b.contactMode) === "ai_prerecorded" && checks.ai_automated === "off") checks.ai_automated = "required";
  return {
    ...b, ...c,
    checks,
    onFail: { ...b.onFail, ...(c.onFail ?? {}) },
    freshnessDays: { ...b.freshnessDays, ...(c.freshnessDays ?? {}) },
    retry: { ...b.retry, ...(c.retry ?? {}) },
    export: { ...b.export, ...(c.export ?? {}) },
    enrichment: { ...(c.enrichment ?? {}) },
  };
}
