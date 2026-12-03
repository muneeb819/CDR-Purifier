import { db } from "@/db";
import { sql, type SQL } from "drizzle-orm";

export type Filters = Record<string, unknown>;

/** dimension name -> column */
export const DIMENSIONS: Record<string, string> = {
  state: "state",
  state_code: "state_code",
  area_code: "area_code",
  src_state: "src_state",
  account: "account",
  campaign: "campaign",
  agent: "agent",
  list_id: "list_id",
  status_category: "status_category",
  jurisdiction: "jurisdiction",
  number_type: "number_type",
  dst_number: "dst_number",
  src_number: "src_number",
  billed_number: "billed_number",
  hour: "hour",
  weekday: "weekday",
  day: "day",
  src_ip: "src_ip",
  source: "source",
  direction: "direction",
  disposition: "disposition",
  trunk: "trunk",
  outcome: "outcome",
  sip_code: "sip_code",
};

const EQ_COLS: Record<string, string> = { ...DIMENSIONS, callid: "callid" };
const BOOL_COLS: Record<string, string> = {
  answered: "answered",
  success: "success",
  valid: "valid",
  transferred: "transferred",
};

function asBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === "true" || v === "1" || v === 1) return true;
  if (v === "false" || v === "0" || v === 0) return false;
  return null;
}

export function parseFilters(raw: string | null | undefined, params?: URLSearchParams): Filters {
  let f: Filters = {};
  if (raw) {
    try {
      const j = JSON.parse(raw);
      if (j && typeof j === "object") f = j as Filters;
    } catch {
      /* ignore */
    }
  }
  if (params) {
    const direct = [
      ...Object.keys(EQ_COLS),
      ...Object.keys(BOOL_COLS),
      "day_from", "day_to", "since", "until", "min_duration", "max_duration", "past_days",
    ];
    for (const k of direct) {
      const v = params.get(k);
      if (v !== null && v !== "") f[k] = v;
    }
  }
  return f;
}

export function buildWhere(f: Filters): SQL {
  const parts: SQL[] = [];
  for (const [k, col] of Object.entries(EQ_COLS)) {
    const v = f[k];
    if (v === undefined || v === null || v === "") continue;
    const id = sql.identifier(col);
    if (Array.isArray(v)) {
      if (v.length) parts.push(sql`${id} in (${sql.join(v.map((x) => sql`${String(x)}`), sql`, `)})`);
    } else if (col === "hour" || col === "weekday") {
      parts.push(sql`${id} = ${Number(v)}`);
    } else {
      parts.push(sql`${id} = ${String(v)}`);
    }
  }
  for (const [k, col] of Object.entries(BOOL_COLS)) {
    const b = asBool(f[k]);
    if (b !== null) parts.push(sql`${sql.identifier(col)} = ${b}`);
  }
  if (f.day_from) parts.push(sql`day >= ${String(f.day_from)}`);
  if (f.day_to) parts.push(sql`day <= ${String(f.day_to)}`);
  if (f.since) parts.push(sql`ts >= ${new Date(String(f.since))}`);
  if (f.until) parts.push(sql`ts <= ${new Date(String(f.until))}`);
  if (f.min_duration !== undefined && f.min_duration !== "") parts.push(sql`duration >= ${Number(f.min_duration)}`);
  if (f.max_duration !== undefined && f.max_duration !== "") parts.push(sql`duration <= ${Number(f.max_duration)}`);
  if (f.min_quality !== undefined && f.min_quality !== "") parts.push(sql`quality >= ${Number(f.min_quality)}`);
  const onlyQ = asBool(f.quarantined);
  if (onlyQ === true) parts.push(sql`quarantined = true`);
  else if (onlyQ !== false && asBool(f.include_quarantined) !== true) parts.push(sql`quarantined = false`);
  if (f.past_days) {
    const n = Math.max(1, Number(f.past_days));
    const from = new Date(Date.now() - (n - 1) * 86400000).toISOString().slice(0, 10);
    parts.push(sql`day >= ${from}`);
  }
  if (!parts.length) return sql`true`;
  return sql.join(parts, sql` and `);
}

async function q<T>(query: SQL): Promise<T[]> {
  const res = await db.execute(query);
  return res.rows as T[];
}

const METRICS = sql.raw(`
  count(*)::int as calls,
  coalesce(sum(answered::int),0)::int as answered,
  coalesce(sum(success::int),0)::int as successes,
  avg(answered::int)::float8 as answer_rate,
  avg(success::int)::float8 as success_rate,
  avg(transferred::int)::float8 as transfer_rate,
  count(transferred)::int as transfer_labelled,
  coalesce(sum(duration),0)::float8 as total_duration,
  avg(duration)::float8 as avg_duration,
  (avg(duration) filter (where answered))::float8 as acd,
  coalesce(sum(cost),0)::float8 as total_cost,
  avg(cost)::float8 as avg_cost,
  (case when count(*) = 0 then null else 1.0 - (count(*) filter (where outcome = 'failed'))::float8 / count(*) end)::float8 as ner_rate,
  count(*) filter (where answered and duration < 5)::int as short_calls,
  (case when count(*) filter (where answered) = 0 then null
        else (count(*) filter (where answered and duration < 5))::float8 / count(*) filter (where answered) end)::float8 as short_call_share,
  percentile_cont(0.5) within group (order by pdd) filter (where pdd is not null)::float8 as pdd_p50,
  percentile_cont(0.9) within group (order by pdd) filter (where pdd is not null)::float8 as pdd_p90,
  avg(mos) filter (where mos is not null)::float8 as mos_avg,
  avg(jitter) filter (where jitter is not null)::float8 as jitter_avg,
  avg(latency) filter (where latency is not null)::float8 as latency_avg,
  avg(packet_loss) filter (where packet_loss is not null)::float8 as packet_loss_avg,
  count(*) filter (where outcome = 'failed')::int as network_failures,
  count(*) filter (where outcome = 'busy')::int as busy_calls,
  count(*) filter (where outcome = 'noanswer')::int as noanswer_calls,
  count(*) filter (where outcome = 'cancelled')::int as cancelled_calls,
  count(*) filter (where outcome = 'unknown')::int as unknown_calls
`);

export async function summary(f: Filters = {}) {
  const where = buildWhere(f);
  const rows = await q<Record<string, number | string | null | number[]>>(sql`
    select
      count(*)::int as total_calls,
      coalesce(sum(answered::int),0)::int as answered_calls,
      coalesce(sum(success::int),0)::int as successful_calls,
      avg(answered::int)::float8 as answered_rate,
      avg(success::int)::float8 as call_success_rate,
      avg(transferred::int)::float8 as transfer_rate,
      count(transferred)::int as transfer_labelled,
      coalesce(sum(transferred::int),0)::int as transferred_calls,
      count(distinct src_number)::int as unique_src_numbers,
      count(distinct dst_number)::int as unique_dst_numbers,
      avg(valid::int)::float8 as dst_valid_rate,
      coalesce(sum(duration),0)::float8 as total_duration,
      avg(duration)::float8 as avg_duration,
      coalesce(sum(billed_duration),0)::float8 as total_billed_duration,
      (avg(duration) filter (where answered))::float8 as acd,
      coalesce(sum(cost),0)::float8 as total_cost,
      avg(cost)::float8 as avg_cost,
      max(duration)::float8 as max_duration,
      max(cost)::float8 as max_cost,
      (percentile_cont(array[0.5,0.9,0.95,0.99]) within group (order by duration))::float8[] as dur_p,
      (percentile_cont(array[0.5,0.9,0.95,0.99]) within group (order by cost))::float8[] as cost_p,
      avg(quality)::float8 as avg_quality,
      (avg(quality) filter (where not quarantined))::float8 as avg_quality_clean,
      coalesce(sum(quarantined::int),0)::int as quarantined_calls,
      coalesce(sum((quality < 70)::int),0)::int as low_quality_calls,
      (case when count(*) = 0 then null else 1.0 - (count(*) filter (where outcome = 'failed'))::float8 / count(*) end)::float8 as ner_rate,
      count(*) filter (where answered and duration < 5)::int as short_calls,
      (case when count(*) filter (where answered) = 0 then null
            else (count(*) filter (where answered and duration < 5))::float8 / count(*) filter (where answered) end)::float8 as short_call_share,
      count(*) filter (where outcome = 'failed')::int as network_failures,
      count(*) filter (where outcome = 'busy')::int as busy_calls,
      count(*) filter (where outcome = 'noanswer')::int as noanswer_calls,
      count(*) filter (where outcome = 'cancelled')::int as cancelled_calls,
      percentile_cont(0.5) within group (order by pdd) filter (where pdd is not null)::float8 as pdd_p50,
      percentile_cont(0.9) within group (order by pdd) filter (where pdd is not null)::float8 as pdd_p90,
      avg(mos) filter (where mos is not null)::float8 as mos_avg,
      avg(jitter) filter (where jitter is not null)::float8 as jitter_avg,
      avg(latency) filter (where latency is not null)::float8 as latency_avg,
      avg(packet_loss) filter (where packet_loss is not null)::float8 as packet_loss_avg,
      min(day) as first_day,
      max(day) as last_day,
      min(ts) as first_ts,
      max(ts) as last_ts
    from cdrs where ${where}
  `);
  const r = rows[0] as Record<string, unknown>;
  const durP = (r.dur_p as number[] | null) ?? [];
  const costP = (r.cost_p as number[] | null) ?? [];
  const toMs = (v: unknown) => {
    if (!v) return null;
    if (v instanceof Date) return v.getTime();
    const str = String(v).replace(" ", "T");
    return new Date(/[zZ]|[+-]\d\d(:?\d\d)?$/.test(str) ? str : str + "Z").getTime();
  };
  const first = toMs(r.first_ts);
  const last = toMs(r.last_ts);
  const spanSec = first !== null && last !== null ? Math.max(1, (last - first) / 1000) : null;
  const total = Number(r.total_calls);
  const totalDur = Number(r.total_duration);
  const totalCost = Number(r.total_cost);
  // Quarantine stats are computed over the whole scope (including quarantined
  // rows), otherwise the "excluded" rows would be invisible by construction.
  const scopeWhere = buildWhere({ ...f, quarantined: undefined, include_quarantined: true });
  const scopeRow = (
    await q<{ quarantined: number; low: number; total: number }>(sql`
      select coalesce(sum(quarantined::int),0)::int as quarantined,
             coalesce(sum((quality < 70)::int),0)::int as low,
             count(*)::int as total
      from cdrs where ${scopeWhere}`)
  )[0];
  const out: Record<string, unknown> = {
    ...r,
    quarantined_calls: scopeRow?.quarantined ?? 0,
    low_quality_calls: scopeRow?.low ?? 0,
    scope_total_calls: scopeRow?.total ?? 0,
    transfer_rate_note:
      Number(r.transfer_labelled) === 0
        ? "No transfer-labelled CDRs ingested; transfer_rate is null (not invented)."
        : null,
    cost_per_minute: totalDur > 0 ? totalCost / (totalDur / 60) : null,
    duration_p50: durP[0] ?? null,
    duration_p90: durP[1] ?? null,
    duration_p95: durP[2] ?? null,
    duration_p99: durP[3] ?? null,
    cost_p50: costP[0] ?? null,
    cost_p90: costP[1] ?? null,
    cost_p95: costP[2] ?? null,
    cost_p99: costP[3] ?? null,
    span_hours: spanSec !== null ? spanSec / 3600 : null,
    calls_per_sec: spanSec !== null ? total / spanSec : null,
    calls_per_min: spanSec !== null ? (total / spanSec) * 60 : null,
  };
  delete out.dur_p;
  delete out.cost_p;
  return out;
}

/** Non-column dimensions (array / computed / boolean groupings). */
export const SPECIAL_DIMENSIONS: Record<string, string> = {
  flags: `unnest(coalesce(flags,'{}'::text[]))::text`,
  quality_bucket: `(case when quality >= 90 then '90-100' when quality >= 70 then '70-89' when quality >= 50 then '50-69' when quality >= 25 then '25-49' else '0-24' end)`,
  quarantined: `quarantined::text`,
  // duration distribution: averages hide bimodal failure patterns
  duration_bucket: `(case when duration = 0 then '0s (never answered)' when duration < 6 then '1-5s' when duration < 31 then '6-30s' when duration < 61 then '31-60s' else '60s+' end)`,
  pdd_bucket: `(case when pdd is null then '(no pdd)' when pdd < 1 then '<1s' when pdd < 3 then '1-3s' when pdd < 6 then '3-6s' else '6s+' end)`,
};

/** Every breakdown the report runs. */
export const ALL_BREAKDOWN_DIMS = [...Object.keys(DIMENSIONS), ...Object.keys(SPECIAL_DIMENSIONS)];

export async function breakdown(dim: string, f: Filters = {}, limit = 100) {
  const col = DIMENSIONS[dim];
  const special = SPECIAL_DIMENSIONS[dim];
  if (!col && !special) throw new Error(`Unknown dimension: ${dim}`);
  const expr = col ? sql`${sql.identifier(col)}::text` : sql.raw(special);
  const ordered = ["hour", "weekday", "day"].includes(dim);
  // Quality dimensions are only meaningful if quarantined rows are visible
  const ff = special ? { ...f, include_quarantined: true, quarantined: undefined } : f;
  const rows = await q(sql`
    select ${expr} as key, ${METRICS}
    from cdrs where ${buildWhere(ff)}
    group by 1
    order by ${ordered ? sql`key asc` : sql`calls desc`}
    limit ${limit}
  `);
  return rows;
}

export async function topN(dim: string, f: Filters = {}, n = 20) {
  return breakdown(dim, f, Math.min(1000, Math.max(1, n)));
}

export async function timeseries(bucket: string, f: Filters = {}, limit = 500) {
  const exprs: Record<string, string> = {
    day: "day",
    hour: "to_char(ts, 'YYYY-MM-DD HH24:00')",
    minute: "to_char(ts, 'YYYY-MM-DD HH24:MI')",
    weekday: "weekday::text",
  };
  const e = exprs[bucket];
  if (!e) throw new Error(`Unknown bucket: ${bucket}`);
  const expr = sql.raw(e);
  const rows = await q<Record<string, unknown>>(sql`
    select ${expr} as bucket, ${METRICS}
    from cdrs where ${buildWhere(f)} and ts is not null
    group by 1
    order by 1 ${bucket === "weekday" ? sql`asc` : sql`desc`}
    limit ${limit}
  `);
  return bucket === "weekday" ? rows : rows.reverse();
}

export async function pastDays(days: number, f: Filters = {}) {
  const ff = { ...f, past_days: Math.max(1, days) };
  const [sum, perDay] = await Promise.all([summary(ff), timeseries("day", ff, 400)]);
  return { days, summary: sum, per_day: perDay };
}

/** Shift a filter window back by one equal-length period (period-over-period baseline). */
export function previousFilters(f: Filters): Filters | null {
  const dayMs = 86400000;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  if (f.past_days) {
    const n = Math.max(1, Number(f.past_days));
    const end = Date.now() - n * dayMs;
    const { past_days: _p, ...rest } = f;
    void _p;
    return { ...rest, day_from: iso(end - (n - 1) * dayMs), day_to: iso(end) };
  }
  if (f.day_from && f.day_to) {
    const a = Date.parse(`${f.day_from}T00:00:00Z`);
    const b = Date.parse(`${f.day_to}T00:00:00Z`);
    if (!isFinite(a) || !isFinite(b) || b < a) return null;
    const span = b - a;
    return { ...f, day_from: iso(a - span - dayMs), day_to: iso(a - dayMs) };
  }
  if (f.since && f.until) {
    const a = Date.parse(String(f.since));
    const b = Date.parse(String(f.until));
    if (!isFinite(a) || !isFinite(b) || b < a) return null;
    const span = b - a;
    return { ...f, since: new Date(a - span - 3600000).toISOString(), until: new Date(a - 3600000).toISOString() };
  }
  return null;
}

export async function statsAll(f: Filters = {}) {
  const dims = ALL_BREAKDOWN_DIMS;
  const prevF = previousFilters(f);
  const [sum, baseSum, ...rest] = await Promise.all([
    summary(f),
    prevF ? summary(prevF) : Promise.resolve(null),
    ...dims.map((d) => breakdown(d, f, 50)),
    timeseries("day", f, 400),
    timeseries("hour", f, 336),
    timeseries("minute", f, 240),
    timeseries("weekday", f),
  ]);
  const breakdowns: Record<string, unknown> = {};
  dims.forEach((d, i) => (breakdowns[d] = rest[i]));
  const ts = rest.slice(dims.length);
  return {
    summary: sum,
    baseline: prevF ? { filters: prevF, summary: baseSum } : null,
    breakdowns,
    timeseries: { day: ts[0], hour: ts[1], minute: ts[2], weekday: ts[3] },
  };
}

export async function realtimeRate(windowDays = 1) {
  const since = new Date(Date.now() - windowDays * 86400000);
  const rows = await q<{ calls: number; last_minute: number; last_hour: number }>(sql`
    select count(*)::int as calls,
      (count(*) filter (where ingested_at >= now() - interval '1 minute'))::int as last_minute,
      (count(*) filter (where ingested_at >= now() - interval '1 hour'))::int as last_hour
    from cdrs where coalesce(ts, ingested_at) >= ${since}
  `);
  const r = rows[0];
  const secs = windowDays * 86400;
  return {
    window_days: windowDays,
    calls: r.calls,
    calls_per_sec: r.calls / secs,
    calls_per_min: (r.calls / secs) * 60,
    ingested_last_minute: r.last_minute,
    ingested_last_hour: r.last_hour,
  };
}
