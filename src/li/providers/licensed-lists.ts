/**
 * Licensed list files: registry data an organization is authorized to download (e.g. the FTC National DNC
 * area-code files for its SAN, state DNC lists it subscribes to, a litigator list it licenses) and imports
 * into the suppression store under lists `federal`, `state` and `litigator`. Freshness comes from the import date.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { CheckCategory, CheckResult } from "../compliance";
import type { CheckOutcome, PhoneQuery, ProviderAdapter, RunCtx } from "./types";

const LIST: Partial<Record<CheckCategory, string>> = { national_dnc: "federal", state_dnc: "state", litigator: "litigator" };
const LABEL: Partial<Record<CheckCategory, string>> = { national_dnc: "National DNC", state_dnc: "State DNC", litigator: "litigator" };

const metaCache = new Map<string, { at: number; v: { n: number; newest: Date | null; sources: string | null } }>();
async function listMeta(list: string) {
  const c = metaCache.get(list);
  if (c && Date.now() - c.at < 60_000) return c.v;
  const v = await readMeta(list);
  metaCache.set(list, { at: Date.now(), v });
  return v;
}
async function readMeta(list: string) {
  const r = await db.execute(sql`select count(*)::int n, max(added_at) newest, string_agg(distinct coalesce(source,''), ', ') sources from suppression where list = ${list}`);
  return r.rows[0] as { n: number; newest: Date | null; sources: string | null };
}

export const licensedLists: ProviderAdapter = {
  key: "licensed_lists",
  name: "Licensed list files",
  vendor: "Organization-imported registry downloads",
  description: "Screens against National DNC, state DNC and litigator lists that your organization is licensed to download and has imported (Lists & DNC → import). Fails closed when a list is missing or stale.",
  isTest: false,
  credentialFields: [],
  configFields: [{ key: "maxAgeDays", label: "Maximum list age (days)", type: "number", default: 31 }],
  capabilities: {
    checks: ["national_dnc", "state_dnc", "litigator"],
    enrichment: [],
    countries: ["US"],
    methods: ["local database lookup"],
    maxBatch: 100000,
    ratePerMin: 100000,
    auth: "none (local data)",
    timeoutMs: 2000,
    fields: ["phone", "list", "source", "added_at"],
    freshness: "As fresh as the last import; FTC requires National DNC data refreshed at least every 31 days",
    costModel: "None per check (registry subscription billed separately)",
    errorMap: { empty: "NOT_CHECKED (no list imported)", stale: "EXPIRED" },
    docs: ["https://telemarketing.donotcall.gov/"],
    verified: { national_dnc: true, state_dnc: true, litigator: true },
    strength: { national_dnc: 1, state_dnc: 1, litigator: 1 },
  },
  async test() {
    const parts: string[] = [];
    for (const [cat, list] of Object.entries(LIST)) {
      const m = await listMeta(list!);
      parts.push(`${LABEL[cat as CheckCategory]}: ${m.n.toLocaleString()} numbers${m.newest ? `, last import ${new Date(m.newest).toISOString().slice(0, 10)}` : ""}`);
    }
    return { ok: true, message: parts.join(" · ") };
  },
  async check(q: PhoneQuery, categories: CheckCategory[], ctx: RunCtx): Promise<CheckOutcome> {
    const maxAge = Number(ctx.config.maxAgeDays ?? 31);
    const t0 = Date.now();
    const results: CheckResult[] = [];
    const national = q.national;
    for (const cat of categories) {
      const list = LIST[cat];
      if (!list) continue;
      const meta = await listMeta(list);
      const base = { category: cat, provider: "licensed_lists", ruleVersion: "licensed-lists/1", dataSource: `Imported ${LABEL[cat]} list${meta.sources ? ` (${meta.sources.slice(0, 80)})` : ""}` };
      if (!meta.n) {
        results.push({ ...base, status: "NOT_CHECKED", reasonCode: "LIST_NOT_LOADED", explanation: `No ${LABEL[cat]} list has been imported` });
        continue;
      }
      const ageDays = meta.newest ? (Date.now() - new Date(meta.newest).getTime()) / 86400_000 : Infinity;
      const hit = await db.execute(sql`select reason, source, added_at from suppression where list = ${list} and phone = ${national} limit 1`);
      const row = hit.rows[0] as { reason: string | null; source: string | null; added_at: Date } | undefined;
      if (row) {
        results.push({ ...base, status: "FAIL", resultValue: "listed", reasonCode: `${list.toUpperCase()}_MATCH`, explanation: `${LABEL[cat]} match${row.reason ? `: ${row.reason}` : ""}`, evidenceRef: row.source ?? null });
      } else if (ageDays > maxAge) {
        results.push({ ...base, status: "EXPIRED", reasonCode: "LIST_STALE", explanation: `Not listed, but the ${LABEL[cat]} list is ${Math.floor(ageDays)} days old (policy ${maxAge}); refresh the import` });
      } else {
        results.push({ ...base, status: "PASS", resultValue: "not_listed", reasonCode: "NOT_LISTED", explanation: `Not on the imported ${LABEL[cat]} list (${meta.n.toLocaleString()} numbers, imported ${new Date(meta.newest!).toISOString().slice(0, 10)})` });
      }
    }
    const requestId = await ctx.log({ capability: "lookup", ok: true, latencyMs: Date.now() - t0, units: 0 });
    return { results, requestId };
  },
};
