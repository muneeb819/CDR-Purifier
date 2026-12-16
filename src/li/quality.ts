/**
 * Spec §5 Lead Quality Intelligence. Pure and explainable: every point awarded or withheld is a check result.
 * It never makes compliance decisions; the decision engine treats it as a separate input.
 */

export type QualityWeights = {
  phone_validity: number;
  identity_completeness: number;
  address_completeness: number;
  phone_ownership_match: number;
  email_validity: number;
  record_consistency: number;
};
export type QualityThresholds = { excellent: number; good: number; fair: number; minEvaluatedWeight: number };

/** Proposed starting values from the spec (§5.2). Configurable per organization; not industry standards. */
export const DEFAULT_WEIGHTS: QualityWeights = {
  phone_validity: 30,
  identity_completeness: 20,
  address_completeness: 15,
  phone_ownership_match: 15,
  email_validity: 10,
  record_consistency: 10,
};
export const DEFAULT_THRESHOLDS: QualityThresholds = { excellent: 85, good: 70, fair: 50, minEvaluatedWeight: 50 };

export const QUALITY_CATEGORIES = ["EXCELLENT", "GOOD", "FAIR", "POOR", "INVALID", "INSUFFICIENT_DATA"] as const;
export type QualityCategory = (typeof QUALITY_CATEGORIES)[number];

export type QualityInput = {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  country: string | null;
  leadSource: string | null;
  phone: { raw: string | null; valid: boolean; e164: string | null; numberType: string | null; region: string | null; error: string | null; country: string | null } | null;
  expectedCountry: string;
  isDuplicate: boolean;
  /** from an authorized enrichment provider; undefined = not checked */
  ownershipMatch?: "match" | "partial" | "no_match" | "unknown";
  disconnected?: boolean | null;
  receivedAt?: Date | null;
  sourceDate?: Date | null;
  freshnessDays?: number;
};

export type QualityCheck = {
  id: string;
  group: "phone" | "identity" | "address" | "contact" | "record";
  label: string;
  status: "pass" | "fail" | "warn" | "not_evaluated";
  detail: string;
  attribute?: keyof QualityWeights;
};

export type QualityResult = {
  score: number;
  category: QualityCategory;
  modelVersion: number;
  checks: QualityCheck[];
  missing: string[];
  failed: string[];
  points: Record<string, { earned: number; possible: number; evaluated: boolean }>;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const SUPPORTED_TYPES = new Set(["mobile", "fixed_line", "fixed_line_or_mobile", "voip", "personal_number", "unknown"]);

export function assessQuality(
  q: QualityInput,
  weights: QualityWeights = DEFAULT_WEIGHTS,
  thresholds: QualityThresholds = DEFAULT_THRESHOLDS,
  modelVersion = 1,
): QualityResult {
  const checks: QualityCheck[] = [];
  const missing: string[] = [];
  const add = (c: QualityCheck) => checks.push(c);

  /* phone */
  const p = q.phone;
  let phoneFrac = 0;
  if (!p || !p.raw) {
    missing.push("phone");
    add({ id: "phone.present", group: "phone", label: "Phone number present", status: "fail", detail: "No phone number supplied", attribute: "phone_validity" });
  } else {
    add({ id: "phone.present", group: "phone", label: "Phone number present", status: "pass", detail: "Supplied" });
    add({
      id: "phone.format", group: "phone", label: "Valid telephone format", status: p.valid ? "pass" : "fail",
      detail: p.valid ? `Normalized to ${p.e164}` : `Rejected: ${p.error ?? "invalid"}`, attribute: "phone_validity",
    });
    if (p.valid) {
      const cOk = !p.country || p.country === q.expectedCountry || (q.expectedCountry === "US" && ["US", "CA", "PR", "GU", "VI"].includes(p.country));
      add({ id: "phone.country", group: "phone", label: "Country code matches project", status: cOk ? "pass" : "warn", detail: `Number country ${p.country ?? "unknown"}, project ${q.expectedCountry}` });
      const tOk = SUPPORTED_TYPES.has(p.numberType ?? "unknown");
      add({ id: "phone.type", group: "phone", label: "Supported number type", status: tOk ? "pass" : "fail", detail: `Numbering-plan type: ${p.numberType ?? "unknown"} (toll-free / premium / shared-cost are not supported)` });
      phoneFrac = tOk ? (cOk ? 1 : 0.7) : 0.3;
    }
    if (q.disconnected === true) {
      add({ id: "phone.disconnected", group: "phone", label: "Connected (provider-verified)", status: "fail", detail: "Authorized provider reports the number disconnected", attribute: "phone_validity" });
      phoneFrac = 0;
    } else if (q.disconnected === false) {
      add({ id: "phone.disconnected", group: "phone", label: "Connected (provider-verified)", status: "pass", detail: "Provider reports connected" });
    } else {
      add({ id: "phone.disconnected", group: "phone", label: "Connected (provider-verified)", status: "not_evaluated", detail: "No disconnect check was run" });
    }
  }
  add({
    id: "phone.duplicate", group: "phone", label: "Not a duplicate phone number", status: q.isDuplicate ? "warn" : "pass",
    detail: q.isDuplicate ? "Another lead in this project already has this number" : "Unique in project",
  });

  /* identity */
  const idParts = [q.firstName, q.lastName].filter(Boolean).length;
  if (!q.firstName) missing.push("first_name");
  if (!q.lastName) missing.push("last_name");
  add({ id: "identity.first", group: "identity", label: "First name available", status: q.firstName ? "pass" : "fail", detail: q.firstName ? "Present" : "Missing", attribute: "identity_completeness" });
  add({ id: "identity.last", group: "identity", label: "Last name available", status: q.lastName ? "pass" : "fail", detail: q.lastName ? "Present" : "Missing", attribute: "identity_completeness" });
  const nameOdd = [q.firstName, q.lastName].some((n) => n && (/\d/.test(n) || n.length < 2 || /^(test|unknown|n\/?a|none|asdf)$/i.test(n)));
  add({ id: "identity.consistency", group: "identity", label: "Name looks genuine", status: nameOdd ? "warn" : idParts ? "pass" : "not_evaluated", detail: nameOdd ? "Contains digits, placeholder text or a single letter" : idParts ? "No anomalies" : "No name to inspect" });

  /* address */
  const addrParts = { address: q.address, city: q.city, state: q.state, zip: q.zip };
  const addrHave = Object.values(addrParts).filter(Boolean).length;
  for (const [k, v] of Object.entries(addrParts)) if (!v) missing.push(k);
  add({ id: "address.complete", group: "address", label: "Address complete", status: addrHave === 4 ? "pass" : addrHave ? "warn" : "fail", detail: `${addrHave} of 4 components (street, city, state, ZIP)`, attribute: "address_completeness" });
  const zipOk = !q.zip || /^\d{5}(-\d{4})?$/.test(q.zip) || q.country !== "US";
  add({ id: "address.zip", group: "address", label: "ZIP/postal format", status: q.zip ? (zipOk ? "pass" : "fail") : "not_evaluated", detail: q.zip ? (zipOk ? "Valid format" : `Invalid: ${q.zip}`) : "No ZIP" });
  add({ id: "address.verified", group: "address", label: "Address verified", status: "not_evaluated", detail: "No address-verification provider configured" });

  /* contact */
  const emailValid = !!q.email && EMAIL_RE.test(q.email);
  if (!q.email) missing.push("email");
  add({ id: "contact.email", group: "contact", label: "Email format", status: !q.email ? "not_evaluated" : emailValid ? "pass" : "fail", detail: !q.email ? "No email supplied" : emailValid ? "Valid format" : `Invalid: ${q.email}`, attribute: "email_validity" });

  /* ownership */
  const own = q.ownershipMatch;
  add({
    id: "identity.ownership", group: "identity", label: "Identity-to-phone match", attribute: "phone_ownership_match",
    status: !own || own === "unknown" ? "not_evaluated" : own === "match" ? "pass" : own === "partial" ? "warn" : "fail",
    detail: !own ? "Not requested (needs a right-party verification provider)" : `Provider result: ${own}`,
  });

  /* record */
  const conflicts: string[] = [];
  if (p?.valid && p.region && q.state && q.state.length === 2 && p.region !== q.state) {
    conflicts.push(`area code is in ${p.region} but address state is ${q.state} (numbers port; informational)`);
  }
  if (q.zip && q.state && q.country === "US" && !zipOk) conflicts.push("ZIP is malformed");
  add({ id: "record.consistency", group: "record", label: "No conflicting information", status: conflicts.length ? "warn" : "pass", detail: conflicts.join("; ") || "Fields agree", attribute: "record_consistency" });
  add({ id: "record.source", group: "record", label: "Source information present", status: q.leadSource ? "pass" : "warn", detail: q.leadSource ? `Source: ${q.leadSource}` : "Lead source missing" });
  if (q.sourceDate && q.freshnessDays) {
    const age = Math.floor(((q.receivedAt ?? new Date()).getTime() - q.sourceDate.getTime()) / 86400_000);
    add({ id: "record.freshness", group: "record", label: "Data freshness", status: age <= q.freshnessDays ? "pass" : "warn", detail: `${age} days old (policy ${q.freshnessDays} days)` });
  } else {
    add({ id: "record.freshness", group: "record", label: "Data freshness", status: "not_evaluated", detail: "No source/opt-in date to measure age" });
  }

  /* points */
  const points: QualityResult["points"] = {};
  const set = (k: keyof QualityWeights, frac: number | null) => {
    points[k] = frac === null ? { earned: 0, possible: weights[k], evaluated: false } : { earned: Math.round(weights[k] * frac * 10) / 10, possible: weights[k], evaluated: true };
  };
  set("phone_validity", phoneFrac);
  set("identity_completeness", idParts / 2 - (nameOdd ? 0.25 : 0) < 0 ? 0 : idParts / 2 - (nameOdd ? 0.25 : 0));
  set("address_completeness", addrHave / 4 - (zipOk ? 0 : 0.25) < 0 ? 0 : addrHave / 4 - (zipOk ? 0 : 0.25));
  set("phone_ownership_match", !own || own === "unknown" ? null : own === "match" ? 1 : own === "partial" ? 0.5 : 0);
  set("email_validity", !q.email ? 0 : emailValid ? 1 : 0);
  set("record_consistency", Math.max(0, 1 - conflicts.length * 0.5));

  const evaluated = Object.values(points).filter((x) => x.evaluated);
  const possible = evaluated.reduce((a, x) => a + x.possible, 0);
  const earned = evaluated.reduce((a, x) => a + x.earned, 0);
  const score = possible ? Math.round((earned / possible) * 100) : 0;

  const failed = checks.filter((c) => c.status === "fail").map((c) => c.id);
  let category: QualityCategory;
  if (!p || !p.valid || q.disconnected === true) category = "INVALID";
  else if (idParts === 0 && addrHave === 0 && !q.email) category = "INSUFFICIENT_DATA";
  else if (possible < thresholds.minEvaluatedWeight) category = "INSUFFICIENT_DATA";
  else if (score >= thresholds.excellent) category = "EXCELLENT";
  else if (score >= thresholds.good) category = "GOOD";
  else if (score >= thresholds.fair) category = "FAIR";
  else category = "POOR";

  return { score, category, modelVersion, checks, missing, failed, points };
}

const ORDER: QualityCategory[] = ["EXCELLENT", "GOOD", "FAIR", "POOR", "INSUFFICIENT_DATA", "INVALID"];
export function qualityAtLeast(c: QualityCategory, min: QualityCategory | null | undefined) {
  if (!min) return true;
  return ORDER.indexOf(c) <= ORDER.indexOf(min);
}
