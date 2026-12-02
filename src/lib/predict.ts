import { db } from "@/db";
import { sql } from "drizzle-orm";
import { checkNumbers } from "./suppression";
import { getStatusMap } from "./status-store";
import { scrubRecords, type RawRecord, type ScrubbedCdr } from "./scrub";

export const ALPHA = 5;

type Grp = { n: number; ans: number; suc: number; tn: number; tx: number };
type Level = "account" | "state" | "area" | "number";

async function loadGlobal(): Promise<Grp> {
  const r = await db.execute(sql`
    select count(*)::int n, coalesce(sum(answered::int),0)::int ans, coalesce(sum(success::int),0)::int suc,
      count(transferred)::int tn, coalesce(sum(transferred::int),0)::int tx from cdrs where not quarantined`);
  const x = r.rows[0] as Grp;
  return { n: Number(x.n), ans: Number(x.ans), suc: Number(x.suc), tn: Number(x.tn), tx: Number(x.tx) };
}

const GROUP_CHUNK = 10_000;

async function loadGroups(col: string, keys: string[]): Promise<Map<string, Grp>> {
  const m = new Map<string, Grp>();
  const id = sql.identifier(col);
  // one array parameter per chunk: large lead lists would otherwise exceed PostgreSQL's 65,535-parameter limit
  for (let i = 0; i < keys.length; i += GROUP_CHUNK) {
    const chunk = keys.slice(i, i + GROUP_CHUNK);
    const r = await db.execute(sql`
      select ${id}::text k, count(*)::int n, coalesce(sum(answered::int),0)::int ans, coalesce(sum(success::int),0)::int suc,
        count(transferred)::int tn, coalesce(sum(transferred::int),0)::int tx
      from cdrs where ${id} = any(${sql.param(chunk)}::text[]) and not quarantined
      group by ${id}`);
    for (const row of r.rows as (Grp & { k: string })[]) {
      m.set(row.k, { n: Number(row.n), ans: Number(row.ans), suc: Number(row.suc), tn: Number(row.tn), tx: Number(row.tx) });
    }
  }
  return m;
}

function shrink(g: Grp | undefined, parent: number, field: "ans" | "suc" | "tx"): number {
  if (!g) return parent;
  const n = field === "tx" ? g.tn : g.n;
  if (n === 0) return parent;
  return (g[field] + ALPHA * parent) / (n + ALPHA);
}

export type Prediction = {
  index: number;
  dst_number: string | null;
  api_submittable: boolean;
  p_call_success: number;
  p_answer: number;
  p_transfer: number | null;
  transfer_reason: string | null;
  confidence: number;
  based_on_history_n: number;
  area_code: string | null;
  state: string | null;
  state_code: string | null;
  number_type: string | null;
  account: string | null;
  level_used: Level | "global";
  /** suppression lists (DNC, litigator, ...) the number is on; it must not be dialed */
  suppressed: string[] | null;
};

const r4 = (x: number) => Math.round(x * 10000) / 10000;

export async function predictRecords(rows: RawRecord[]) {
  const { records, stats } = scrubRecords(rows, { source: "predict", statusMap: await getStatusMap() });
  return predictScrubbed(records, stats);
}

export async function predictScrubbed(records: ScrubbedCdr[], scrubStats?: unknown) {
  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  const glob = await loadGlobal();
  const [accounts, states, areas, numbers] = await Promise.all([
    loadGroups("account", uniq(records.map((r) => r.account))),
    loadGroups("state_code", uniq(records.map((r) => r.stateCode))),
    loadGroups("area_code", uniq(records.map((r) => r.areaCode))),
    loadGroups("dst_number", uniq(records.map((r) => r.dstNumber))),
  ]);

  const suppressedBy = await checkNumbers(records.map((r) => r.dstNumber ?? "").filter(Boolean));

  const gAns = glob.n ? glob.ans / glob.n : 0.5;
  const gSuc = glob.n ? glob.suc / glob.n : 0.4;
  const transferEnabled = glob.tn > 0;
  const gTx = transferEnabled ? glob.tx / glob.tn : null;
  const reason = transferEnabled
    ? null
    : "No transfer-labelled CDRs in history (transferred/transfer/transfer_status/...). Ingest transfer-labelled CDRs to enable p_transfer.";

  const preds: Prediction[] = records.map((r, i) => {
    const a = r.account ? accounts.get(r.account) : undefined;
    const s = r.stateCode ? states.get(r.stateCode) : undefined;
    const ar = r.areaCode ? areas.get(r.areaCode) : undefined;
    const nu = r.dstNumber ? numbers.get(r.dstNumber) : undefined;

    const chain = [a, s, ar, nu];
    const walk = (field: "ans" | "suc" | "tx", root: number) => {
      let p = root;
      for (const g of chain) p = shrink(g, p, field);
      return p;
    };
    let pAns = walk("ans", gAns);
    let pSuc = walk("suc", gSuc);
    const suppressed = r.dstNumber ? (suppressedBy.get(r.dstNumber) ?? null) : null;
    const submittable = !!r.valid && !!r.dstNumber && !suppressed;
    if (!submittable) {
      pSuc = 0;
      pAns = pAns * 0; // an invalid number can't be dialed -> no answer
    }
    pSuc = Math.min(pSuc, pAns || pSuc);
    const pTx = transferEnabled && gTx !== null ? walk("tx", gTx) : null;

    const nNum = nu?.n ?? 0;
    const nAr = ar?.n ?? 0;
    const nSt = s?.n ?? 0;
    const eff = nNum + 0.25 * nAr + 0.05 * nSt;
    const confidence = glob.n === 0 ? 0 : Math.min(0.99, eff / (eff + 25) + (glob.n > 0 ? 0.02 : 0));
    const level: Prediction["level_used"] = nu ? "number" : ar ? "area" : s ? "state" : a ? "account" : "global";
    return {
      index: i,
      dst_number: r.dstNumber ?? null,
      api_submittable: submittable,
      p_call_success: r4(pSuc),
      p_answer: r4(pAns),
      p_transfer: pTx === null ? null : r4(submittable ? pTx : 0),
      transfer_reason: reason,
      confidence: r4(confidence),
      based_on_history_n: nNum,
      area_code: r.areaCode ?? null,
      state: r.state ?? null,
      state_code: r.stateCode ?? null,
      number_type: r.numberType ?? null,
      account: r.account ?? null,
      level_used: level,
      suppressed,
    };
  });

  const n = preds.length;
  const sum = (f: (p: Prediction) => number) => preds.reduce((t, p) => t + f(p), 0);
  const submittableN = preds.filter((p) => p.api_submittable).length;
  const ansCount = sum((p) => p.p_answer);
  const sucCount = sum((p) => p.p_call_success);
  const txCount = transferEnabled ? sum((p) => p.p_transfer ?? 0) : null;
  const batch = {
    total: n,
    predicted_answer_count: r4(ansCount),
    predicted_success_count: r4(sucCount),
    predicted_transfer_count: txCount === null ? null : r4(txCount),
    predicted_answer_rate: n ? r4(ansCount / n) : null,
    predicted_call_success_rate: n ? r4(sucCount / n) : null,
    predicted_transfer_rate: txCount === null ? null : n ? r4(txCount / n) : null,
    transfer_reason: reason,
    api_submittable_count: submittableN,
    suppressed_count: preds.filter((p) => p.suppressed).length,
    api_submittable_rate: n ? r4(submittableN / n) : null,
    mean_confidence: n ? r4(sum((p) => p.confidence) / n) : null,
    history_size: glob.n,
  };
  return { scrub: scrubStats ?? null, batch, predictions: preds };
}

export async function modelInfo() {
  const glob = await loadGlobal();
  const known = await db.execute(sql`
    select (select count(distinct dst_number) from cdrs)::int numbers,
           (select count(distinct area_code) from cdrs)::int area_codes,
           (select count(distinct state_code) from cdrs)::int states,
           (select count(distinct account) from cdrs)::int accounts`);
  return {
    type: "hierarchical empirical-Bayes (shrinkage)",
    hierarchy: ["global", "account", "state", "area_code", "dst_number"],
    alpha: ALPHA,
    formula: "p_level = (successes_level + alpha * p_parent) / (n_level + alpha)",
    features: "pre-call only (number, area code, state, account)",
    training_size: glob.n,
    priors: {
      p_answer: glob.n ? glob.ans / glob.n : null,
      p_call_success: glob.n ? glob.suc / glob.n : null,
      p_transfer: glob.tn ? glob.tx / glob.tn : null,
    },
    transfer_labelled: glob.tn,
    transfer_enabled: glob.tn > 0,
    transfer_note:
      glob.tn > 0 ? null : "p_transfer is null until transfer-labelled CDRs are ingested.",
    known_groups: known.rows[0],
  };
}
