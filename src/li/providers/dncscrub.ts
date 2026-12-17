/**
 * DNCScrub (Contact Center Compliance) adapter. Endpoint contracts verified against docs.dncscrub.com on
 * 2026-12-16: Scrub v8, Litigator v1.5, RNDBasic / EnhancedRND v1.5, IDPremium, ResOrBusiness, RealTimeDisconnect,
 * Auth/Validate. Translates provider result codes into MMA check results; nothing DNCScrub-specific leaks out.
 */
import type { CheckCategory, CheckResult, EnrichmentCapability } from "../compliance";
import { call } from "./http";
import { ProviderError, type CheckOutcome, type EnrichmentOutcome, type PhoneQuery, type ProviderAdapter, type RunCtx } from "./types";

const SCRUB = "https://www.dncscrub.com/app/main/rpc/scrub";
const DATA = "https://dataapi.dncscrub.com";

const CLEANISH: Record<string, string> = {
  C: "Clean", X: "Industry exemption", E: "Valid EBR (not on DNC)", O: "EBR override of a DNC listing",
  W: "Wireless, not on DNC", Y: "VoIP, not on DNC", G: "Valid EBR + wireless/VoIP", H: "EBR override + wireless/VoIP",
  L: "Wireless in a wireless-restricted state", F: "Valid EBR + restricted wireless", V: "EBR override + restricted wireless",
};

type ScrubRow = {
  Phone?: string | number; ResultCode?: string; Reason?: string | null; RegionAbbrev?: string | null; CarrierInfo?: string | null;
  CallingWindow?: string | null; UTCOffset?: number | null; DoNotCallToday?: boolean | null; CallingTimeRestrictions?: number | null;
  EBRType?: string | null; IsWirelessOrVoIP?: boolean | null; LineType?: string | null; IsLitigator?: boolean | null;
  IsCallAllowedNonATDS?: boolean | null; IsCallAllowedATDS?: boolean | null; IsCallAllowedAI?: boolean | null;
  TZCode?: string | null; PostalCode?: string | null; Country?: string | null;
};

const SRC = "DNCScrub (Contact Center Compliance)";

/** Pure mapping, exported for unit tests. */
export function mapScrubRow(row: ScrubRow, categories: CheckCategory[], projId?: string): CheckResult[] {
  const code = (row.ResultCode ?? "").toUpperCase();
  const reason = row.Reason ?? "";
  const base = { dataSource: SRC, provider: "dncscrub", providerRef: projId ? `proj:${projId}` : null, ruleVersion: "dncscrub/scrub-v8", details: { resultCode: code, reason, region: row.RegionAbbrev, carrierInfo: row.CarrierInfo, callingWindow: row.CallingWindow, utcOffset: row.UTCOffset, doNotCallToday: row.DoNotCallToday, callingTimeRestrictions: row.CallingTimeRestrictions, ebrType: row.EBRType, isCallAllowed: { nonAtds: row.IsCallAllowedNonATDS, atds: row.IsCallAllowedATDS, ai: row.IsCallAllowedAI } } };
  const out: CheckResult[] = [];
  const positions = reason.split(";");
  const national = positions[0]?.startsWith("National") ? positions[0] : null;
  const state = positions[1]?.startsWith("State") ? positions[1] : null;
  const unresolved = (cat: CheckCategory, why: string, status: CheckResult["status"] = "UNKNOWN"): CheckResult => ({ ...base, category: cat, status, reasonCode: `DNCSCRUB_${code || "NONE"}`, resultValue: code, explanation: why });

  if (!code) {
    return categories.map((c) => unresolved(c, "Provider returned no result code (partial response)", "ERROR"));
  }
  if (code === "M" || code === "I") {
    return categories.map((c) => unresolved(c, code === "M" ? "Provider: malformed number" : "Provider: invalid number", "FAIL"));
  }
  if (code === "B") {
    return categories
      .filter((c) => c !== "litigator")
      .map((c) => unresolved(c, "Provider blocked the check (no area-code subscription coverage, blocked state list, or no prerecorded exemption)", "MANUAL_REVIEW_REQUIRED"));
  }
  if (code === "P") {
    out.push({ ...base, category: "internal_dnc", status: "FAIL", reasonCode: "DNCSCRUB_P", resultValue: "P", explanation: "Listed on the provider project's Internal DNC (no further checks were run by the provider)" });
    return out.concat(categories.filter((c) => c !== "internal_dnc").map((c) => unresolved(c, "Not evaluated: provider stops at an Internal DNC match", "NOT_CHECKED")));
  }

  const isDnc = code === "D";
  const ebrOverride = code === "O";
  for (const cat of categories) {
    if (cat === "national_dnc") {
      if (isDnc && reason === "Litigator") out.push({ ...base, category: cat, status: "PASS", resultValue: code, reasonCode: "NOT_LISTED", explanation: "D result is from litigator screening, not the National DNC" });
      else if (isDnc && reason === "RequiresEWC") out.push({ ...base, category: cat, status: "FAIL", resultValue: code, reasonCode: "REQUIRES_EWC", explanation: "Provider: number requires express written consent for this campaign" });
      else if (isDnc && national) out.push({ ...base, category: cat, status: "FAIL", resultValue: code, reasonCode: "NATIONAL_DNC", explanation: `National DNC match: ${national}`, jurisdiction: "US" });
      else if (ebrOverride && national) out.push({ ...base, category: cat, status: "WARNING", resultValue: code, reasonCode: "EBR_OVERRIDE", explanation: `On National DNC (${national}) but provider applied an EBR override` });
      else if (isDnc) out.push({ ...base, category: cat, status: "PASS", resultValue: code, reasonCode: "NOT_LISTED", explanation: "Not on the National DNC (DNC result is from another list)" });
      else out.push({ ...base, category: cat, status: "PASS", resultValue: code, reasonCode: "NOT_LISTED", explanation: `${CLEANISH[code] ?? code}: not on the National DNC`, jurisdiction: "US" });
    } else if (cat === "state_dnc") {
      const st = state?.match(/\((\w\w)\)/)?.[1] ?? row.RegionAbbrev ?? null;
      if (isDnc && state) out.push({ ...base, category: cat, status: "FAIL", resultValue: code, reasonCode: "STATE_DNC", explanation: `State DNC match: ${state}`, jurisdiction: st });
      else if (ebrOverride && state) out.push({ ...base, category: cat, status: "WARNING", resultValue: code, reasonCode: "EBR_OVERRIDE", explanation: `On ${state} with EBR override`, jurisdiction: st });
      else out.push({ ...base, category: cat, status: "PASS", resultValue: code, reasonCode: "NOT_LISTED", explanation: "Not on an applicable state DNC list", jurisdiction: row.RegionAbbrev ?? null });
    } else if (cat === "litigator") {
      if (row.IsLitigator === true || reason === "Litigator") out.push({ ...base, category: cat, status: "FAIL", resultValue: "litigator", reasonCode: "LITIGATOR_MATCH", explanation: "Number is associated with a known TCPA litigator" });
      else if (row.IsLitigator === false) out.push({ ...base, category: cat, status: "PASS", resultValue: "clear", reasonCode: "NO_MATCH", explanation: "No litigator match" });
      else out.push(unresolved(cat, "Provider response did not include IsLitigator"));
    } else if (cat === "line_type") {
      const lt = (row.LineType ?? "").toLowerCase();
      const value = lt === "wireless" || ["W", "L", "F", "V", "G", "H"].includes(code) ? "wireless" : lt === "voip" || code === "Y" ? "voip" : lt === "allother" ? "landline" : "unknown";
      if (["L", "F", "V"].includes(code)) out.push({ ...base, category: cat, status: "FAIL", resultValue: value, reasonCode: "WIRELESS_RESTRICTED_STATE", explanation: `Wireless number in a state that restricts wireless solicitation (${row.RegionAbbrev ?? "?"})`, details: { ...base.details, carrierInfo: row.CarrierInfo } });
      else out.push({ ...base, category: cat, status: value === "unknown" ? "UNKNOWN" : "PASS", resultValue: value, reasonCode: `LINE_${value.toUpperCase()}`, explanation: value === "unknown" ? "Line type not supplied" : `Line type: ${value}${row.CarrierInfo ? ` (${row.CarrierInfo})` : ""}` });
    }
  }
  return out;
}

function nat(q: PhoneQuery) {
  if (!/^\d{10}$/.test(q.national)) throw new ProviderError("invalid_input", "DNCScrub requires a 10-digit NANP number");
  return q.national;
}

function headers(ctx: RunCtx): Record<string, string> {
  const k = ctx.credentials.apiKey;
  if (!k) throw new ProviderError("auth", "DNCScrub API key (loginId) is not configured");
  return { loginId: k, "content-type": "application/json", accept: "application/json" };
}

const yyyymmdd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");

async function logged<T>(ctx: RunCtx, capability: string, fn: () => Promise<{ status: number; body: unknown; ms: number }>, map: (b: unknown) => T): Promise<{ value: T; requestId: number | null }> {
  const t0 = Date.now();
  try {
    const r = await fn();
    const value = map(r.body);
    const requestId = await ctx.log({ capability, ok: true, latencyMs: r.ms, httpStatus: r.status, units: 1 });
    return { value, requestId };
  } catch (e) {
    const pe = e instanceof ProviderError ? e : new ProviderError("malformed", (e as Error).message);
    await ctx.log({ capability, ok: false, latencyMs: Date.now() - t0, httpStatus: pe.httpStatus, errorCategory: pe.kind, error: pe.message });
    throw pe;
  }
}

export const dncscrub: ProviderAdapter = {
  key: "dncscrub",
  name: "DNCScrub",
  vendor: "Contact Center Compliance (dnc.com)",
  description: "National/state/internal DNC, litigator, wireless & VoIP, reassigned numbers (FCC RND + carrier data), phone type, residential/business and disconnect checks.",
  isTest: false,
  credentialFields: [{ key: "apiKey", label: "API key (loginId)", secret: true }],
  configFields: [
    { key: "projId", label: "Project ID (projId)", type: "text", default: "" },
    { key: "campaignId", label: "Campaign ID", type: "text", default: "" },
    { key: "rndProduct", label: "Reassigned product (RNDBasic | EnhancedRND)", type: "text", default: "EnhancedRND" },
    { key: "useSandbox", label: "Use reassigned sandbox", type: "boolean", default: false },
    { key: "timeoutMs", label: "Timeout (ms)", type: "number", default: 15000 },
    { key: "ratePerMin", label: "Requests per minute", type: "number", default: 180 },
  ],
  capabilities: {
    checks: ["national_dnc", "state_dnc", "litigator", "line_type", "reassigned", "internal_dnc"],
    enrichment: ["phone_id", "res_or_business", "disconnect"],
    countries: ["US", "CA"],
    methods: ["REST/JSON", "SFTP batch (outside this adapter)"],
    maxBatch: 10000,
    ratePerMin: 200,
    auth: "loginId header (API key); TLS 1.2+",
    timeoutMs: 15000,
    fields: ["ResultCode", "Reason", "RegionAbbrev", "CarrierInfo", "LineType", "CallingWindow", "UTCOffset", "DoNotCallToday", "IsLitigator", "IsCallAllowedNonATDS/ATDS/AI", "IsReassigned", "HasSafeHarbor", "PhoneType", "OCN", "TelcoName", "ResOrBusiness", "Status"],
    freshness: "Real-time per request; National DNC refreshed by provider; FCC RND data complete from 2021-01-27",
    costModel: "Per number checked (contract-specific)",
    errorMap: { "400": "invalid_input (batch is atomic)", "401": "auth", "429": "rate_limit (wait 60 s)", "5xx": "unavailable (exponential backoff)" },
    docs: ["https://docs.dncscrub.com/api-reference/scrub/scrub-multiple.md", "https://docs.dncscrub.com/api-reference/scrub/output-guide.md", "https://docs.dncscrub.com/api-reference/litigator/scrub-post.md", "https://docs.dncscrub.com/api-reference/reassigned/enhanced-rnd-post.md"],
    verified: { national_dnc: true, state_dnc: true, litigator: true, line_type: true, reassigned: true, internal_dnc: true, phone_id: true, res_or_business: true, disconnect: true },
    strength: { national_dnc: 2, state_dnc: 2, litigator: 2, reassigned: 2, line_type: 2 },
  },

  async test(ctx) {
    try {
      const r = await call(`${String(ctx.config.dataUrl || DATA)}/v1.5/Auth/Validate`, { headers: headers(ctx) }, ctx.timeoutMs);
      await ctx.log({ capability: "auth.validate", ok: true, latencyMs: r.ms, httpStatus: r.status });
      return { ok: true, message: `Credentials accepted (HTTP ${r.status}, ${r.ms} ms)` };
    } catch (e) {
      const pe = e as ProviderError;
      await ctx.log({ capability: "auth.validate", ok: false, latencyMs: 0, httpStatus: pe.httpStatus, errorCategory: pe.kind, error: pe.message });
      return { ok: false, message: pe.message };
    }
  },

  async check(q, categories, ctx): Promise<CheckOutcome> {
    const results: CheckResult[] = [];
    let requestId: number | null = null;
    const projId = String(ctx.config.projId ?? "") || undefined;
    const scrubCats = categories.filter((c) => ["national_dnc", "state_dnc", "line_type", "litigator", "internal_dnc"].includes(c));
    if (scrubCats.length) {
      const body: Record<string, string> = { phoneList: `${nat(q)}|${q.leadRef.slice(0, 20)}${q.zip ? `|${q.zip.slice(0, 5)}` : ""}`, version: "8", output: "json" };
      if (projId) body.projId = projId;
      if (ctx.config.campaignId) body.campaignId = String(ctx.config.campaignId);
      const r = await logged(ctx, "scrub", () => call(String(ctx.config.scrubUrl || SCRUB), { method: "POST", headers: headers(ctx), body: JSON.stringify(body) }, ctx.timeoutMs), (b) => {
        const rows = (b as { results?: ScrubRow[] })?.results ?? (Array.isArray(b) ? (b as ScrubRow[]) : null);
        if (!rows || !rows.length) throw new ProviderError("malformed", "scrub response had no results array");
        return rows[0];
      });
      requestId = r.requestId;
      // a provider-side Internal DNC hit (P) is reported by mapScrubRow; MMA's own internal list stays authoritative
      const mapped = mapScrubRow(r.value, scrubCats.filter((c) => c !== "internal_dnc"), projId);
      results.push(...mapped.map((m) => ({ ...m, details: { ...m.details, providerRequestId: requestId } })));
    }
    if (categories.includes("reassigned")) {
      if (!q.consentDate) {
        results.push({ category: "reassigned", status: "UNKNOWN", reasonCode: "NO_CONSENT_DATE", explanation: "No consent date on file; reassignment can only be evaluated against the date consent was obtained", dataSource: SRC, provider: "dncscrub" });
      } else {
        const product = String(ctx.config.rndProduct || "EnhancedRND") === "RNDBasic" ? "RNDBasic" : "EnhancedRND";
        const body = { Data: [{ phoneNumber: nat(q), date: yyyymmdd(q.consentDate) }], useSandbox: !!ctx.config.useSandbox, ...(projId ? { ProjId: projId } : {}) };
        const r = await logged(ctx, `reassigned.${product}`, () => call(`${String(ctx.config.dataUrl || DATA)}/v1.5/Data/${product}`, { method: "POST", headers: headers(ctx), body: JSON.stringify(body) }, ctx.timeoutMs), (b) => {
          const row = Array.isArray(b) ? (b[0] as Record<string, unknown>) : null;
          if (!row) throw new ProviderError("malformed", "reassigned response was not an array");
          return row;
        });
        const v = r.value;
        const sandbox = v.IsSandBox === true;
        const base = { category: "reassigned" as const, dataSource: `${SRC} ${product}${sandbox ? " (SANDBOX)" : ""}`, provider: "dncscrub", consentDateUsed: q.consentDate, ruleVersion: `dncscrub/${product}-v1.5`, isTest: sandbox, details: { ...v, providerRequestId: r.requestId } };
        if (v.IsReassigned === true) results.push({ ...base, status: "FAIL", resultValue: "reassigned", reasonCode: "REASSIGNED", explanation: `Number reassigned after the consent date ${q.consentDate.toISOString().slice(0, 10)}${v.HasSafeHarbor ? " (provider indicates FCC safe harbor may be available)" : ""}` });
        else if (v.IsReassigned === false) results.push({ ...base, status: "PASS", resultValue: "not_reassigned", reasonCode: "NOT_REASSIGNED", explanation: `Not reassigned since ${q.consentDate.toISOString().slice(0, 10)}${v.HasSafeHarbor ? "; safe-harbor indicator present" : ""}` });
        else results.push({ ...base, status: "UNKNOWN", resultValue: "insufficient_data", reasonCode: "REASSIGNMENT_UNKNOWN", explanation: "Insufficient reassignment data for this consent date (FCC RND data is complete only after 2021-01-27)" });
        requestId = requestId ?? r.requestId;
      }
    }
    return { results, requestId };
  },

  async enrich(q, cap: EnrichmentCapability, ctx): Promise<EnrichmentOutcome> {
    const base = String(ctx.config.dataUrl || DATA);
    const n = nat(q);
    if (cap === "phone_id") {
      const r = await logged(ctx, "IDPremium", () => call(`${base}/v1.4/Data/IDPremium?phone=${n}`, { headers: headers(ctx) }, ctx.timeoutMs), (b) => b as Record<string, unknown>);
      const types: Record<string, string> = { N: "not_available", L: "landline", V: "voip", W: "wireless", O: "other" };
      const t = types[String(r.value.PhoneType ?? "N")] ?? "unknown";
      return { status: t === "not_available" ? "no_data" : "ok", returned: { phoneType: t, ocn: r.value.OCN, carrier: r.value.TelcoName, lookupDate: r.value.ODate }, lineType: t, requestId: r.requestId, units: 1 };
    }
    if (cap === "res_or_business") {
      const r = await logged(ctx, "ResOrBusiness", () => call(`${base}/v1.4/Data/ResOrBusiness?phone=${n}`, { headers: headers(ctx) }, ctx.timeoutMs), (b) => b as Record<string, unknown>);
      const m: Record<string, string> = { R: "residential", B: "business", U: "unknown" };
      const v = m[String(r.value.ResOrBusiness ?? "U")] ?? "unknown";
      return { status: v === "unknown" ? "no_data" : "ok", returned: { classification: v }, requestId: r.requestId, units: 1 };
    }
    if (cap === "disconnect") {
      const r = await logged(ctx, "RealTimeDisconnect", () => call(`${base}/v1.4/Data/RealTimeDisconnect?phoneNumber=${n}`, { headers: headers(ctx) }, ctx.timeoutMs), (b) => b as Record<string, unknown>);
      const s = String(r.value.Status ?? "");
      if (s === "ERROR" || s === "serverunavailable") throw new ProviderError("unavailable", `disconnect check: ${r.value.ErrorText || s}`);
      const disconnected = s.startsWith("disconnected") ? true : s.startsWith("connected") ? false : null;
      return { status: disconnected === null ? "no_data" : "ok", returned: { status: s }, confidence: s.endsWith("-75") ? 0.75 : s.endsWith("-70") ? 0.7 : disconnected === null ? null : 0.9, disconnected, requestId: r.requestId, units: 1 };
    }
    throw new ProviderError("not_supported", `DNCScrub adapter does not implement ${cap}`);
  },
};
