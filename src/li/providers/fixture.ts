/**
 * TEST FIXTURE provider (spec §22.1: "approved fixture, or clearly identified test environment").
 * Deterministic, documented rules keyed on the last four digits so every scenario in §19.3 can be exercised
 * end-to-end without a paid account. Every result it produces is flagged isTest and labelled TEST FIXTURE;
 * decisions that rely on it carry a warning and exports refuse them unless the export is marked as a test.
 *
 *   last4 0000–0099  National DNC match       last4 0100–0149  State DNC match
 *   last4 0150–0179  litigator match          last4 0180–0189  provider timeout (retryable ERROR)
 *   last4 0190–0199  partial response         last4 0200–0249  reassigned since consent date
 *   ending 77        VoIP                     even last digit  wireless, odd  landline
 */
import type { CheckCategory, CheckResult, EnrichmentCapability } from "../compliance";
import { ProviderError, type CheckOutcome, type EnrichmentOutcome, type PhoneQuery, type ProviderAdapter, type RunCtx } from "./types";

const SRC = "TEST FIXTURE — not real data";

export function fixtureResults(q: PhoneQuery, categories: CheckCategory[]): CheckResult[] {
  const last4 = Number(q.national.slice(-4));
  const base = { dataSource: SRC, provider: "test_fixture", ruleVersion: "fixture/1", isTest: true };
  if (last4 >= 180 && last4 <= 189) throw new ProviderError("timeout", "fixture: simulated provider timeout");
  const out: CheckResult[] = [];
  for (const cat of categories) {
    if (last4 >= 190 && last4 <= 199 && cat !== "national_dnc") {
      out.push({ ...base, category: cat, status: "ERROR", reasonCode: "PARTIAL_RESPONSE", explanation: "fixture: field missing from provider response", error: "partial response", retryable: false });
      continue;
    }
    if (cat === "national_dnc") out.push(last4 < 100 ? { ...base, category: cat, status: "FAIL", resultValue: "listed", reasonCode: "NATIONAL_DNC", explanation: "National DNC match (fixture)" } : { ...base, category: cat, status: "PASS", resultValue: "not_listed", reasonCode: "NOT_LISTED", explanation: "Not on National DNC (fixture)" });
    else if (cat === "state_dnc") out.push(last4 >= 100 && last4 < 150 ? { ...base, category: cat, status: "FAIL", resultValue: "listed", reasonCode: "STATE_DNC", explanation: `State DNC match${q.state ? ` (${q.state})` : ""} (fixture)`, jurisdiction: q.state } : { ...base, category: cat, status: "PASS", resultValue: "not_listed", reasonCode: "NOT_LISTED", explanation: "Not on a state DNC list (fixture)" });
    else if (cat === "litigator") out.push(last4 >= 150 && last4 < 180 ? { ...base, category: cat, status: "FAIL", resultValue: "litigator", reasonCode: "LITIGATOR_MATCH", explanation: "Litigator match (fixture)" } : { ...base, category: cat, status: "PASS", resultValue: "clear", reasonCode: "NO_MATCH", explanation: "No litigator match (fixture)" });
    else if (cat === "reassigned") {
      if (!q.consentDate) out.push({ ...base, category: cat, status: "UNKNOWN", reasonCode: "NO_CONSENT_DATE", explanation: "No consent date to evaluate reassignment against" });
      else out.push(last4 >= 200 && last4 < 250 ? { ...base, category: cat, status: "FAIL", resultValue: "reassigned", reasonCode: "REASSIGNED", explanation: "Reassigned after consent date (fixture)", consentDateUsed: q.consentDate } : { ...base, category: cat, status: "PASS", resultValue: "not_reassigned", reasonCode: "NOT_REASSIGNED", explanation: "Not reassigned (fixture)", consentDateUsed: q.consentDate });
    } else if (cat === "line_type") {
      const v = q.national.endsWith("77") ? "voip" : Number(q.national.slice(-1)) % 2 === 0 ? "wireless" : "landline";
      out.push({ ...base, category: cat, status: "PASS", resultValue: v, reasonCode: `LINE_${v.toUpperCase()}`, explanation: `Line type: ${v} (fixture)` });
    }
  }
  return out;
}

export const fixture: ProviderAdapter = {
  key: "test_fixture",
  name: "Test fixture (not real data)",
  vendor: "MMA test harness",
  description: "Deterministic test results for QA and demos. Never use for real calling decisions.",
  isTest: true,
  credentialFields: [],
  configFields: [{ key: "latencyMs", label: "Simulated latency (ms)", type: "number", default: 40 }],
  capabilities: {
    checks: ["national_dnc", "state_dnc", "litigator", "reassigned", "line_type"],
    enrichment: ["phone_id", "res_or_business", "disconnect", "right_party"],
    countries: ["US"], methods: ["in-process"], maxBatch: 1000, ratePerMin: 6000, auth: "none", timeoutMs: 1000,
    fields: ["fixture rules by last four digits"], freshness: "n/a (test data)", costModel: "free",
    errorMap: { "0180-0189": "timeout", "0190-0199": "partial response" }, docs: [],
    verified: {}, strength: { national_dnc: 0, state_dnc: 0, litigator: 0, reassigned: 0, line_type: 0 },
  },
  async test() {
    return { ok: true, message: "Fixture provider ready (TEST DATA ONLY)" };
  },
  async check(q, categories, ctx: RunCtx): Promise<CheckOutcome> {
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, Number(ctx.config.latencyMs ?? 40)));
    try {
      const results = fixtureResults(q, categories);
      const requestId = await ctx.log({ capability: "check", ok: true, latencyMs: Date.now() - t0, units: 1 });
      return { results: results.map((r) => ({ ...r, details: { providerRequestId: requestId } })), requestId };
    } catch (e) {
      const pe = e as ProviderError;
      await ctx.log({ capability: "check", ok: false, latencyMs: Date.now() - t0, errorCategory: pe.kind, error: pe.message });
      throw e;
    }
  },
  async enrich(q, cap: EnrichmentCapability, ctx): Promise<EnrichmentOutcome> {
    const requestId = await ctx.log({ capability: cap, ok: true, latencyMs: 5, units: 1 });
    const d = Number(q.national.slice(-1));
    if (cap === "phone_id") {
      const t = q.national.endsWith("77") ? "voip" : d % 2 === 0 ? "wireless" : "landline";
      return { status: "ok", returned: { phoneType: t, carrier: "FIXTURE CARRIER", ocn: "0000" }, lineType: t, requestId };
    }
    if (cap === "res_or_business") return { status: "ok", returned: { classification: d % 3 === 0 ? "business" : "residential" }, requestId };
    if (cap === "disconnect") {
      const disc = q.national.slice(-4) >= "0900" && q.national.slice(-4) < "0950";
      return { status: "ok", returned: { status: disc ? "disconnected" : "connected" }, disconnected: disc, confidence: 0.9, requestId };
    }
    if (cap === "right_party") return { status: "ok", returned: { match: d % 4 === 0 ? "no_match" : "match" }, ownershipMatch: d % 4 === 0 ? "no_match" : "match", requestId };
    throw new ProviderError("not_supported", cap);
  },
};
