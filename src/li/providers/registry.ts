/**
 * Provider capability registry + runtime (spec §9): selection by capability and priority, per-provider rate
 * limits, circuit breakers, request logging and policy-controlled fallback that never substitutes a weaker check.
 */
import { asc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { providerRequests, providers } from "@/db/schema-li";
import type { CheckCategory, CheckResult, EnrichmentCapability } from "../compliance";
import { decrypt } from "../secrets";
import { dncscrub } from "./dncscrub";
import { fixture } from "./fixture";
import { licensedLists } from "./licensed-lists";
import { ProviderError, type EnrichmentOutcome, type PhoneQuery, type ProviderAdapter, type RunCtx } from "./types";

export const ADAPTERS: Record<string, ProviderAdapter> = {
  [dncscrub.key]: dncscrub,
  [licensedLists.key]: licensedLists,
  [fixture.key]: fixture,
};

export type ProviderRow = typeof providers.$inferSelect;

/* ------------------------------------------------------------ rate limit + circuit breaker (per process) */

const buckets = new Map<string, { tokens: number; at: number }>();
async function takeToken(id: string, perMin: number) {
  for (;;) {
    const now = Date.now();
    const b = buckets.get(id) ?? { tokens: perMin, at: now };
    b.tokens = Math.min(perMin, b.tokens + ((now - b.at) / 60_000) * perMin);
    b.at = now;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      buckets.set(id, b);
      return;
    }
    buckets.set(id, b);
    await new Promise((r) => setTimeout(r, Math.ceil(((1 - b.tokens) / perMin) * 60_000)));
  }
}

type Breaker = { failures: number; openUntil: number };
const breakers = new Map<string, Breaker>();
const BREAK_AFTER = 5, COOL_MS = 60_000;
export function breakerState(id: string) {
  const b = breakers.get(id);
  if (!b) return "closed";
  return b.openUntil > Date.now() ? "open" : b.failures >= BREAK_AFTER ? "half-open" : "closed";
}
function breakerOk(id: string) {
  breakers.delete(id);
}
function breakerFail(id: string, kind: string) {
  if (kind === "invalid_input" || kind === "not_supported") return;
  const b = breakers.get(id) ?? { failures: 0, openUntil: 0 };
  b.failures++;
  if (b.failures >= BREAK_AFTER) b.openUntil = Date.now() + (kind === "rate_limit" ? 60_000 : COOL_MS);
  breakers.set(id, b);
}

/* ------------------------------------------------------------ selection */

export async function orgProviders(orgId: string): Promise<ProviderRow[]> {
  return db.select().from(providers).where(or(eq(providers.orgId, orgId), isNull(providers.orgId))).orderBy(asc(providers.priority));
}

export function supports(row: ProviderRow, cap: CheckCategory | EnrichmentCapability, kind: "check" | "enrichment"): boolean {
  const a = ADAPTERS[row.adapter];
  if (!a) return false;
  const list = kind === "check" ? (a.capabilities.checks as string[]) : (a.capabilities.enrichment as string[]);
  if (!list.includes(cap)) return false;
  const enabledChecks = row.config?.checks as string[] | undefined;
  return !enabledChecks || enabledChecks.includes(cap);
}

function runCtx(row: ProviderRow, orgId: string, jobId: string | null, timeoutMs: number): RunCtx {
  const a = ADAPTERS[row.adapter];
  let credentials: Record<string, string> = {};
  try {
    credentials = decrypt(row.credentialsEnc);
  } catch {
    credentials = {};
  }
  return {
    config: row.config ?? {},
    credentials,
    timeoutMs: Number(row.config?.timeoutMs ?? timeoutMs ?? a.capabilities.timeoutMs),
    orgId,
    log: async (e) => {
      const [r] = await db
        .insert(providerRequests)
        .values({ providerId: row.id, adapter: row.adapter, orgId, jobId, capability: e.capability, latencyMs: e.latencyMs, ok: e.ok, httpStatus: e.httpStatus, errorCategory: e.errorCategory, error: e.error?.slice(0, 500), units: e.units ?? 0, responseRef: e.responseRef })
        .returning({ id: providerRequests.id });
      await db
        .update(providers)
        .set(e.ok ? { lastSuccessAt: new Date() } : { lastErrorAt: new Date(), lastError: e.error?.slice(0, 300) ?? e.errorCategory })
        .where(eq(providers.id, row.id));
      return r?.id ?? null;
    },
  };
}

export async function testProvider(row: ProviderRow, orgId: string) {
  const a = ADAPTERS[row.adapter];
  if (!a) return { ok: false, message: `unknown adapter ${row.adapter}` };
  const res = await a.test(runCtx(row, orgId, null, 10_000));
  await db.update(providers).set({ lastTestAt: new Date(), lastTestOk: res.ok }).where(eq(providers.id, row.id));
  return res;
}

/* ------------------------------------------------------------ checks */

export type RunChecksOpts = {
  orgId: string;
  jobId: string | null;
  timeoutMs: number;
  allowFallback: boolean;
  prefs?: Partial<Record<string, string[]>>;
};

/**
 * Run external checks. Every category gets a result: from the chosen provider, a permitted fallback, or
 * ERROR / NOT_CHECKED. Failed attempts are kept as results too (spec §9.5: preserve both provider attempts).
 */
export async function runExternalChecks(q: PhoneQuery, categories: CheckCategory[], opts: RunChecksOpts): Promise<{ final: CheckResult[]; attempts: CheckResult[] }> {
  const rows = (await orgProviders(opts.orgId)).filter((r) => r.enabled);
  const final = new Map<CheckCategory, CheckResult>();
  const attempts: CheckResult[] = [];

  const candidates = (cat: CheckCategory) => {
    const list = rows.filter((r) => supports(r, cat, "check"));
    const pref = opts.prefs?.[cat];
    if (pref?.length) list.sort((a, b) => (pref.indexOf(a.id) + 1 || 99) - (pref.indexOf(b.id) + 1 || 99));
    return list;
  };

  let pendingCats = [...categories];
  const tried = new Map<CheckCategory, ProviderRow[]>();
  for (let round = 0; round < 4 && pendingCats.length; round++) {
    // group remaining categories by the next untried provider
    const groups = new Map<string, { row: ProviderRow; cats: CheckCategory[] }>();
    const nextPending: CheckCategory[] = [];
    for (const cat of pendingCats) {
      const done = tried.get(cat) ?? [];
      const first = done[0];
      const cands = candidates(cat).filter((r) => !done.includes(r));
      let next: ProviderRow | undefined;
      if (!first) next = cands[0];
      else if (opts.allowFallback) {
        // fallback only to an adapter of equal or greater strength for this category
        const s0 = ADAPTERS[first.adapter].capabilities.strength[cat] ?? 0;
        next = cands.find((r) => (ADAPTERS[r.adapter].capabilities.strength[cat] ?? 0) >= s0 && breakerState(r.id) !== "open");
      }
      if (!next) {
        if (!first) final.set(cat, { category: cat, status: "NOT_CHECKED", reasonCode: "NO_PROVIDER", explanation: "No enabled provider supports this check for the organization", dataSource: null, provider: null });
        continue;
      }
      const g = groups.get(next.id) ?? { row: next, cats: [] };
      g.cats.push(cat);
      groups.set(next.id, g);
    }
    for (const { row, cats } of groups.values()) {
      for (const c of cats) tried.set(c, [...(tried.get(c) ?? []), row]);
      const a = ADAPTERS[row.adapter];
      if (breakerState(row.id) === "open") {
        for (const c of cats) {
          const r: CheckResult = { category: c, status: "ERROR", reasonCode: "CIRCUIT_OPEN", explanation: `${row.name} temporarily disabled after repeated failures`, provider: row.adapter, error: "circuit open", retryable: true };
          attempts.push(r);
          final.set(c, r);
          nextPending.push(c);
        }
        continue;
      }
      try {
        await takeToken(row.id, Number(row.config?.ratePerMin ?? a.capabilities.ratePerMin));
        const out = await a.check(q, cats, runCtx(row, opts.orgId, opts.jobId, opts.timeoutMs));
        breakerOk(row.id);
        for (const res of out.results) {
          const r = { ...res, isTest: res.isTest || a.isTest };
          if (cats.includes(r.category) || r.category === "internal_dnc") {
            // a provider-side internal DNC hit is extra evidence, kept alongside MMA's own list result
            if (r.category === "internal_dnc" && !cats.includes("internal_dnc")) attempts.push(r);
            else final.set(r.category, r);
          }
        }
        for (const c of cats) {
          const got = final.get(c);
          if (!got || got.provider !== row.adapter) {
            final.set(c, { category: c, status: "ERROR", reasonCode: "PARTIAL_RESPONSE", explanation: `${row.name} returned no result for this check`, provider: row.adapter, error: "partial response", retryable: false });
          }
          const fr = final.get(c)!;
          if (fr.status === "ERROR" && fr.retryable !== false) nextPending.push(c);
        }
      } catch (e) {
        const pe = e instanceof ProviderError ? e : new ProviderError("malformed", (e as Error).message);
        breakerFail(row.id, pe.kind);
        for (const c of cats) {
          const r: CheckResult = { category: c, status: "ERROR", reasonCode: `PROVIDER_${pe.kind.toUpperCase()}`, explanation: `${row.name}: ${pe.message}`, provider: row.adapter, dataSource: a.name, error: pe.message, retryable: pe.retryable, isTest: a.isTest };
          attempts.push(r);
          final.set(c, r);
          if (pe.retryable || pe.kind === "auth") nextPending.push(c);
        }
      }
    }
    pendingCats = nextPending;
  }
  return { final: [...final.values()], attempts };
}

/* ------------------------------------------------------------ enrichment */

export async function runEnrichment(q: PhoneQuery, cap: EnrichmentCapability, opts: RunChecksOpts): Promise<(EnrichmentOutcome & { provider: string; isTest: boolean }) | null> {
  const rows = (await orgProviders(opts.orgId)).filter((r) => r.enabled && supports(r, cap, "enrichment"));
  let lastErr: string | null = null;
  for (const row of rows) {
    const a = ADAPTERS[row.adapter];
    if (!a.enrich || breakerState(row.id) === "open") continue;
    try {
      await takeToken(row.id, Number(row.config?.ratePerMin ?? a.capabilities.ratePerMin));
      const r = await a.enrich(q, cap, runCtx(row, opts.orgId, opts.jobId, opts.timeoutMs));
      breakerOk(row.id);
      return { ...r, provider: row.adapter, isTest: a.isTest };
    } catch (e) {
      const pe = e instanceof ProviderError ? e : new ProviderError("malformed", (e as Error).message);
      breakerFail(row.id, pe.kind);
      lastErr = `${row.name}: ${pe.message}`;
      if (!opts.allowFallback) break;
    }
  }
  if (lastErr) return { status: "error", returned: {}, error: lastErr, requestId: null, provider: "none", isTest: false };
  return null;
}

/** Stats for the provider console and provider performance report (last N hours). */
export async function providerStats(orgId: string, hours = 24) {
  const r = await db.execute(sql`
    select provider_id, count(*)::int requests, count(*) filter (where ok)::int ok,
      count(*) filter (where not ok)::int failed, count(*) filter (where error_category = 'rate_limit')::int rate_limited,
      round(avg(latency_ms))::int avg_ms, percentile_disc(0.95) within group (order by latency_ms) p95_ms,
      sum(units)::int units, max(at) filter (where ok) last_ok
    from provider_request_logs where (org_id = ${orgId} or org_id is null) and at > now() - (${hours} || ' hours')::interval
    group by provider_id`);
  return r.rows as { provider_id: string; requests: number; ok: number; failed: number; rate_limited: number; avg_ms: number; p95_ms: number; units: number; last_ok: string }[];
}

