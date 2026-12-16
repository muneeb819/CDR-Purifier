// Spec §19.3 compliance scenarios. Expected outcomes follow the default policy in src/li/profiles.ts and must be
// approved by the compliance policy owner before production use.
import { describe, expect, it } from "vitest";
import { evaluateCallingTime } from "@/li/calling-time";
import { decide, evaluateConsent, type CheckResult, type ConsentRec, type ProfileConfig } from "@/li/compliance";
import { TEMPLATES, withDefaults } from "@/li/profiles";
import { mapScrubRow } from "@/li/providers/dncscrub";
import { fixtureResults } from "@/li/providers/fixture";

const full = TEMPLATES.find((t) => t.key === "full_intelligence")!.config;
const dncOnly = TEMPLATES.find((t) => t.key === "dnc_litigator")!.config;
const pass = (category: CheckResult["category"], extra: Partial<CheckResult> = {}): CheckResult => ({ category, status: "PASS", explanation: "ok", ...extra });
const allPass = (p: ProfileConfig) => (Object.keys(p.checks) as CheckResult["category"][]).filter((c) => p.checks[c] !== "off").map((c) => pass(c));
const run = (checks: CheckResult[], p: ProfileConfig = dncOnly, extra: Partial<Parameters<typeof decide>[0]> = {}) =>
  decide({ phoneValid: true, checks, profile: p, quality: { category: "GOOD", score: 80 }, retryPending: false, verifiedExpressWrittenConsent: false, ...extra });
const replace = (p: ProfileConfig, r: CheckResult) => allPass(p).map((c) => (c.category === r.category ? r : c));

describe("decision engine scenarios (§19.3)", () => {
  it("all mandatory checks pass → ELIGIBLE_UNDER_POLICY", () => {
    const d = run(allPass(dncOnly));
    expect(d.classification).toBe("ELIGIBLE_UNDER_POLICY");
    expect(d.reasons).toEqual(["Mandatory checks completed successfully"]);
  });
  it("national DNC match → BLOCKED", () => {
    expect(run(replace(dncOnly, { category: "national_dnc", status: "FAIL", explanation: "listed" })).classification).toBe("BLOCKED");
  });
  it("state DNC match → BLOCKED", () => {
    expect(run(replace(dncOnly, { category: "state_dnc", status: "FAIL", explanation: "listed" })).classification).toBe("BLOCKED");
  });
  it("internal DNC match → BLOCKED with internal suppression reason, even when optional checks warn", () => {
    const d = run(replace(dncOnly, { category: "internal_dnc", status: "FAIL", explanation: "opt-out" }));
    expect(d.classification).toBe("BLOCKED");
    expect(d.summary).toMatch(/internal suppression/i);
  });
  it("litigator match → BLOCKED (never silently ignored)", () => {
    expect(run(replace(dncOnly, { category: "litigator", status: "FAIL", explanation: "match" })).classification).toBe("BLOCKED");
  });
  it("reassigned number → BLOCKED", () => {
    expect(run(replace(full, { category: "reassigned", status: "FAIL", explanation: "reassigned" }), full).classification).toBe("BLOCKED");
  });
  it("no reassignment information → REVIEW_REQUIRED (unknown is not safe)", () => {
    expect(run(replace(full, { category: "reassigned", status: "UNKNOWN", explanation: "insufficient data" }), full).classification).toBe("REVIEW_REQUIRED");
  });
  it("missing consent under an ATDS profile → REVIEW_REQUIRED", () => {
    expect(run(replace(full, { category: "consent", status: "FAIL", reasonCode: "CONSENT_MISSING", explanation: "none" }), full).classification).toBe("REVIEW_REQUIRED");
  });
  it("revoked consent → BLOCKED", () => {
    expect(run(replace(full, { category: "consent", status: "FAIL", reasonCode: "CONSENT_REVOKED", explanation: "revoked" }), full).classification).toBe("BLOCKED");
  });
  it("unknown line type when required → REVIEW_REQUIRED", () => {
    expect(run(replace(full, { category: "line_type", status: "UNKNOWN", explanation: "?" }), full).classification).toBe("REVIEW_REQUIRED");
  });
  it("restricted calling time → CONDITIONALLY_ELIGIBLE (dial-time condition)", () => {
    const d = run(replace(full, { category: "calling_time", status: "WARNING", explanation: "outside window" }), full);
    expect(d.classification).toBe("CONDITIONALLY_ELIGIBLE");
  });
  it("provider timeout with retries left → PENDING; after retries → REVIEW_REQUIRED", () => {
    const c = replace(dncOnly, { category: "national_dnc", status: "ERROR", explanation: "timeout", retryable: true, error: "timeout" });
    expect(run(c, dncOnly, { retryPending: true }).classification).toBe("PENDING");
    expect(run(c, dncOnly, { retryPending: false }).classification).toBe("REVIEW_REQUIRED");
  });
  it("provider outage (NOT_CHECKED) on a mandatory check → REVIEW_REQUIRED", () => {
    expect(run(replace(dncOnly, { category: "litigator", status: "NOT_CHECKED", explanation: "no provider" })).classification).toBe("REVIEW_REQUIRED");
  });
  it("mandatory category with no result at all is never PASS", () => {
    const d = run(allPass(dncOnly).filter((c) => c.category !== "national_dnc"));
    expect(d.classification).toBe("REVIEW_REQUIRED");
    expect(d.reasons.join(" ")).toMatch(/required but not checked/);
  });
  it("partial response → REVIEW_REQUIRED", () => {
    expect(run(replace(dncOnly, { category: "state_dnc", status: "ERROR", explanation: "partial", retryable: false })).classification).toBe("REVIEW_REQUIRED");
  });
  it("stale cached result (EXPIRED) → REVIEW_REQUIRED", () => {
    expect(run(replace(dncOnly, { category: "national_dnc", status: "EXPIRED", explanation: "list 40 days old" })).classification).toBe("REVIEW_REQUIRED");
  });
  it("conflicting provider result requiring review → REVIEW_REQUIRED", () => {
    expect(run(replace(dncOnly, { category: "national_dnc", status: "MANUAL_REVIEW_REQUIRED", explanation: "conflict" })).classification).toBe("REVIEW_REQUIRED");
  });
  it("invalid phone → BLOCKED", () => {
    expect(run([], dncOnly, { phoneValid: false }).classification).toBe("BLOCKED");
  });
  it("high quality never overrides a compliance block; low quality sends to review", () => {
    expect(run(replace(dncOnly, { category: "national_dnc", status: "FAIL", explanation: "x" }), dncOnly, { quality: { category: "EXCELLENT", score: 100 } }).classification).toBe("BLOCKED");
    const p = withDefaults({ ...dncOnly, minQuality: "GOOD" });
    expect(run(allPass(p), p, { quality: { category: "POOR", score: 30 } }).classification).toBe("REVIEW_REQUIRED");
  });
  it("DNC exemption by verified written consent only when the policy enables it", () => {
    const c = replace(dncOnly, { category: "national_dnc", status: "FAIL", explanation: "listed" });
    expect(run(c, dncOnly, { verifiedExpressWrittenConsent: true }).classification).toBe("BLOCKED");
    const p = withDefaults({ ...dncOnly, consentOverridesDnc: true });
    expect(run(c, p, { verifiedExpressWrittenConsent: true }).classification).toBe("CONDITIONALLY_ELIGIBLE");
  });
});

const rec = (o: Partial<ConsentRec>): ConsentRec => ({ id: "c1", consentAt: new Date("2026-06-01"), consentType: "express_written", evidenceStatus: "verified", evidenceRef: "https://cert/1", coversAutomated: true, coversAiVoice: false, expiresAt: null, revokedAt: null, seller: null, ...o });

describe("consent evaluation", () => {
  it("missing consent is not consent", () => {
    expect(evaluateConsent([], "atds").consent.reasonCode).toBe("CONSENT_MISSING");
  });
  it("revocation after consent wins; a newer consent after revocation restores it", () => {
    expect(evaluateConsent([rec({ revokedAt: new Date("2026-07-01") })], "atds").consent.reasonCode).toBe("CONSENT_REVOKED");
    const again = evaluateConsent([rec({ revokedAt: new Date("2026-07-01") }), rec({ id: "c2", consentAt: new Date("2026-08-01") })], "atds");
    expect(again.consent.status).toBe("PASS");
  });
  it("EBR inquiries expire after 3 months", () => {
    expect(evaluateConsent([rec({ consentType: "ebr_inquiry", consentAt: new Date("2025-01-01") })], "live_agent", new Date("2026-12-01")).consent.reasonCode).toBe("CONSENT_EXPIRED");
  });
  it("unverified evidence is a WARNING", () => {
    expect(evaluateConsent([rec({ evidenceStatus: "unverified" })], "atds").consent.status).toBe("WARNING");
  });
  it("AI calling needs AI-specific consent", () => {
    expect(evaluateConsent([rec({})], "ai_prerecorded").ai.status).toBe("FAIL");
    expect(evaluateConsent([rec({ coversAiVoice: true })], "ai_prerecorded").ai.status).toBe("PASS");
  });
  it("live-agent consent does not cover autodialing", () => {
    expect(evaluateConsent([rec({ coversAutomated: false })], "atds").consent.reasonCode).toBe("CONSENT_SCOPE");
  });
});

describe("calling time", () => {
  it("uses the lead's zone, not the server's", () => {
    // 2026-12-16 14:00 UTC = 06:00 in Los Angeles (too early) and 09:00 in New York (allowed)
    const at = new Date("2026-12-16T14:00:00Z");
    expect(evaluateCallingTime(["CA"], at).allowedNow).toBe(false);
    expect(evaluateCallingTime(["NY"], at).allowedNow).toBe(true);
  });
  it("applies stricter state windows (FL 8pm)", () => {
    const at = new Date("2026-12-16T01:30:00Z"); // 20:30 in Miami
    expect(evaluateCallingTime(["FL"], at).allowedNow).toBe(false);
  });
  it("multi-zone states require every zone to be inside the window", () => {
    const at = new Date("2026-12-16T13:30:00Z"); // 08:30 ET but 07:30 CT (FL panhandle)
    expect(evaluateCallingTime(["FL"], at).allowedNow).toBe(false);
  });
  it("unknown jurisdiction → UNKNOWN, not allowed", () => {
    const r = evaluateCallingTime([null]);
    expect(r.status).toBe("UNKNOWN");
    expect(r.allowedNow).toBe(false);
  });
  it("honors configured holidays", () => {
    const at = new Date("2026-12-25T17:00:00Z");
    const r = evaluateCallingTime(["NY"], at, { federal: { 0: { start: 480, end: 1260 }, 1: { start: 480, end: 1260 }, 2: { start: 480, end: 1260 }, 3: { start: 480, end: 1260 }, 4: { start: 480, end: 1260 }, 5: { start: 480, end: 1260 }, 6: { start: 480, end: 1260 } }, states: {}, holidays: [{ date: "2026-12-25", states: ["*"], name: "Christmas" }], emergencies: [] });
    expect(r.allowedNow).toBe(false);
    expect(r.explanation).toMatch(/Christmas/);
  });
});

describe("DNCScrub response normalization", () => {
  const cats = ["national_dnc", "state_dnc", "litigator", "line_type"] as const;
  it("maps D with National reason to a National DNC FAIL only", () => {
    const r = mapScrubRow({ ResultCode: "D", Reason: "National (USA) 2003-06-01;;;", IsLitigator: false, LineType: "AllOther" }, [...cats]);
    expect(r.find((x) => x.category === "national_dnc")?.status).toBe("FAIL");
    expect(r.find((x) => x.category === "state_dnc")?.status).toBe("PASS");
    expect(r.find((x) => x.category === "litigator")?.status).toBe("PASS");
    expect(r.find((x) => x.category === "line_type")?.resultValue).toBe("landline");
  });
  it("maps a State registry listing", () => {
    const r = mapScrubRow({ ResultCode: "D", Reason: ";State (TX) 2019-02-01;;", IsLitigator: false }, ["state_dnc"]);
    expect(r[0].status).toBe("FAIL");
    expect(r[0].jurisdiction).toBe("TX");
  });
  it("maps litigator D results without inventing a National DNC match", () => {
    const r = mapScrubRow({ ResultCode: "D", Reason: "Litigator", IsLitigator: true }, [...cats]);
    expect(r.find((x) => x.category === "litigator")?.status).toBe("FAIL");
    expect(r.find((x) => x.category === "national_dnc")?.status).toBe("PASS");
  });
  it("treats restricted-state wireless (L) as a line-type FAIL", () => {
    const r = mapScrubRow({ ResultCode: "L", Reason: "", LineType: "Wireless", IsLitigator: false, RegionAbbrev: "TX" }, ["line_type"]);
    expect(r[0].status).toBe("FAIL");
  });
  it("B (blocked/no coverage) is never mapped to PASS", () => {
    const r = mapScrubRow({ ResultCode: "B" }, ["national_dnc", "state_dnc"]);
    expect(r.every((x) => x.status === "MANUAL_REVIEW_REQUIRED")).toBe(true);
  });
  it("missing result code is a partial response ERROR", () => {
    expect(mapScrubRow({}, ["national_dnc"])[0].status).toBe("ERROR");
  });
  it("missing IsLitigator is UNKNOWN, not clear", () => {
    expect(mapScrubRow({ ResultCode: "C" }, ["litigator"])[0].status).toBe("UNKNOWN");
  });
});

describe("test fixture provider", () => {
  const q = (n: string) => ({ e164: "+1" + n, national: n, state: "TX", zip: null, consentDate: new Date("2026-01-01"), leadRef: "t" });
  it("is labelled test data", () => {
    expect(fixtureResults(q("5125550500"), ["national_dnc"])[0].isTest).toBe(true);
  });
  it("produces the documented scenarios", () => {
    expect(fixtureResults(q("5125550042"), ["national_dnc"])[0].status).toBe("FAIL");
    expect(fixtureResults(q("5125550120"), ["state_dnc"])[0].status).toBe("FAIL");
    expect(fixtureResults(q("5125550160"), ["litigator"])[0].status).toBe("FAIL");
    expect(fixtureResults(q("5125550210"), ["reassigned"])[0].status).toBe("FAIL");
    expect(() => fixtureResults(q("5125550185"), ["national_dnc"])).toThrow(/timeout/);
  });
});
