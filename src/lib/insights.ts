import { breakdown, previousFilters, summary, type Filters } from "./stats";

/* Thresholds from carrier practice: two tiers (warning / critical) per metric,
   plus a minimum sample floor before any number is trusted enough to act on. */
export const THRESHOLDS = {
  asr: { warn: 0.45, crit: 0.35, dir: "below" },
  acd_s: { warn: 60, crit: 30, dir: "below" },
  short_call_share: { warn: 0.4, crit: 0.6, dir: "above" },
  ner: { warn: 0.95, crit: 0.9, dir: "below" },
  asr_drop_pp: { warn: 10, crit: 15, dir: "above" },
  mos: { warn: 4.0, crit: 3.5, dir: "below" },
  jitter_ms: { warn: 20, crit: 50, dir: "above" },
  latency_ms: { warn: 100, crit: 150, dir: "above" },
  packet_loss_pct: { warn: 0.5, crit: 1.0, dir: "above" },
} as const;

type Level = "critical" | "warning";
type Row = Record<string, number | string | null>;

export type Alert = {
  level: Level;
  dimension: string;
  key: string;
  metric: string;
  value: number;
  baseline: number | null;
  delta: number | null;
  attempts: number;
  message: string;
};

const r2 = (x: number) => Math.round(x * 100) / 100;
const p1 = (x: number) => `${(x * 100).toFixed(1)}%`;

function judge(dimension: string, r: Row, p: Row | undefined, floor: number, out: Alert[]) {
  const key = String(r.key ?? "(none)");
  const n = Number(r.calls ?? 0);
  const asr = r.answer_rate as number | null;
  const acd = r.acd as number | null;
  const answered = Number(r.answered ?? 0);
  const short = r.short_call_share as number | null;
  const ner = r.ner_rate as number | null;
  const push = (level: Level, metric: string, value: number, baseline: number | null, delta: number | null, message: string) =>
    out.push({ level, dimension, key, metric, value: r2(value), baseline: baseline === null ? null : r2(baseline), delta: delta === null ? null : r2(delta), attempts: n, message });

  // ASR/ACD/NER by disposition is tautological — the disposition *is* the answer.
  const behaviourDim = dimension !== "disposition";
  // Media quality is a property of the path: judge it per route/account/source,
  // not once per state and area code (that is how alert lists become noise).
  const mediaDim = dimension === "overall" || ["trunk", "account", "source"].includes(dimension);

  if (n >= floor && behaviourDim) {
    if (asr !== null && asr < THRESHOLDS.asr.crit) push("critical", "ASR", asr, null, null, `ASR ${p1(asr)} — below the 35% critical floor`);
    else if (asr !== null && asr < THRESHOLDS.asr.warn) push("warning", "ASR", asr, null, null, `ASR ${p1(asr)} — below the 45% warning floor`);

    const pAsr = p ? (p.answer_rate as number | null) : null;
    if (p && pAsr !== null && asr !== null && Number(p.calls ?? 0) >= floor) {
      const drop = (pAsr - asr) * 100;
      if (drop >= THRESHOLDS.asr_drop_pp.crit) push("critical", "ASR drop", asr, pAsr, drop, `ASR fell ${drop.toFixed(1)}pp vs previous period (${p1(pAsr)} → ${p1(asr)})`);
      else if (drop >= THRESHOLDS.asr_drop_pp.warn) push("warning", "ASR drop", asr, pAsr, drop, `ASR fell ${drop.toFixed(1)}pp vs previous period (${p1(pAsr)} → ${p1(asr)})`);
    }

    if (ner !== null && ner < THRESHOLDS.ner.crit) push("critical", "NER", ner, null, null, `NER ${p1(ner)} — network is failing before the far end sees the call`);
    else if (ner !== null && ner < THRESHOLDS.ner.warn) push("warning", "NER", ner, null, null, `NER ${p1(ner)} — elevated network failure share`);

    if (acd !== null && answered >= 10) {
      if (acd < THRESHOLDS.acd_s.crit) push("critical", "ACD", acd, null, null, `ACD ${acd.toFixed(0)}s — answered calls are ending almost immediately`);
      else if (acd < THRESHOLDS.acd_s.warn) push("warning", "ACD", acd, null, null, `ACD ${acd.toFixed(0)}s — below the 60s floor`);
    }

    if (short !== null && answered >= 10) {
      const fas = asr !== null && asr >= 0.6 && short >= 0.6 && (acd ?? 999) < 45;
      if (fas) push("critical", "FAS pattern", short, null, null, `High ASR + ${p1(short)} sub-5s calls + ACD ${(acd ?? 0).toFixed(0)}s — matches false answer supervision, not a quality win`);
      else if (short >= THRESHOLDS.short_call_share.crit) push("critical", "short-call share", short, null, null, `${p1(short)} of answered calls last under 5s`);
      else if (short >= THRESHOLDS.short_call_share.warn) push("warning", "short-call share", short, null, null, `${p1(short)} of answered calls last under 5s`);
    }
  }

  const media: [string, number | null, "mos" | "jitter_ms" | "latency_ms" | "packet_loss_pct", string][] = [
    ["MOS", r.mos_avg as number | null, "mos", "MOS"],
    ["Jitter", r.jitter_avg as number | null, "jitter_ms", "ms"],
    ["Latency", r.latency_avg as number | null, "latency_ms", "ms"],
    ["Packet loss", r.packet_loss_avg as number | null, "packet_loss_pct", "%"],
  ];
  if (!mediaDim) return;
  for (const [label, v, tk, unit] of media) {
    if (v === null || v === undefined) continue;
    const t = THRESHOLDS[tk];
    const bad = t.dir === "below" ? v < t.crit : v > t.crit;
    const warn = t.dir === "below" ? v < t.warn : v > t.warn;
    if (bad) push("critical", label, v, null, null, `${label} ${r2(v)}${unit} breaches critical (${t.crit}${unit})`);
    else if (warn) push("warning", label, v, null, null, `${label} ${r2(v)}${unit} breaches warning (${t.warn}${unit})`);
  }
}

export async function insights(f: Filters, floor = 50) {
  const dims = ["trunk", "source", "account", "state_code", "area_code", "direction", "disposition"];
  const prevF = previousFilters(f);
  const jobs: Promise<unknown>[] = [
    summary(f),
    prevF ? summary(prevF) : Promise.resolve(null),
    breakdown("duration_bucket", f, 10),
    breakdown("pdd_bucket", f, 10),
    breakdown("outcome", f, 10),
    breakdown("sip_code", f, 15),
  ];
  for (const d of dims) {
    jobs.push(breakdown(d, f, 40));
    jobs.push(prevF ? breakdown(d, prevF, 40) : Promise.resolve([]));
  }
  const res = (await Promise.all(jobs)) as [Row, Row | null, Row[], Row[], Row[], Row[], ...Row[][]];
  const [sum, base, durBuckets, pddBuckets, outcomes, sipCodes, ...rest] = res;

  // summary() calls it answered_rate, breakdowns call it answer_rate — normalise
  // so overall alerts and deltas read the same field as per-dimension alerts.
  const norm = (r: Row | null | undefined): Row | null =>
    r ? ({ ...r, answer_rate: (r.answer_rate ?? r.answered_rate ?? null) as number | string | null } as Row) : null;
  const sumN = norm(sum);
  const baseN = norm(base);

  const alerts: Alert[] = [];
  if (sumN) judge("overall", { key: "all traffic", ...sumN }, baseN ?? undefined, floor, alerts);
  dims.forEach((d, i) => {
    const cur = (rest[i * 2] ?? []) as Row[];
    const prev = (rest[i * 2 + 1] ?? []) as Row[];
    const pm = new Map(prev.map((r) => [String(r.key), r]));
    for (const r of cur) judge(d, r, pm.get(String(r.key)), floor, alerts);
  });
  const rank = (l: Level) => (l === "critical" ? 0 : 1);
  alerts.sort((a, b) => rank(a.level) - rank(b.level) || b.attempts - a.attempts);
  // drop exact duplicates (same subject, metric and value reported twice)
  const seen = new Set<string>();
  const deduped = alerts.filter((a) => {
    const k = `${a.level}|${a.dimension}|${a.key}|${a.metric}|${a.value}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  alerts.length = 0;
  alerts.push(...deduped);

  const delta = (cur: number | null | undefined, b: number | null | undefined) =>
    cur === null || cur === undefined || b === null || b === undefined ? null : r2((cur - b) * 100);

  return {
    generated_at: new Date().toISOString(),
    filters: f,
    baseline_filters: prevF,
    sample_floor: floor,
    thresholds: THRESHOLDS,
    kpis: {
      current: sumN,
      baseline: baseN,
      deltas: {
        calls: Number(sumN?.calls ?? 0) - Number(baseN?.calls ?? 0),
        asr_pp: delta(sumN?.answer_rate as number, baseN?.answer_rate as number),
        acd_s: sumN?.acd != null && baseN?.acd != null ? r2(Number(sumN.acd) - Number(baseN.acd)) : null,
        ner_pp: delta(sumN?.ner_rate as number, baseN?.ner_rate as number),
      },
    },
    duration_buckets: durBuckets,
    pdd_buckets: pddBuckets,
    outcomes,
    sip_codes: sipCodes,
    alerts,
  };
}
