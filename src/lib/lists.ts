import fs from "node:fs";
import path from "node:path";
import Papa from "papaparse";
import { mapFields } from "./fields";
import { predictScrubbed } from "./predict";
import { scrubRecords, type RawRecord } from "./scrub";
import { getStatusMap } from "./status-store";

/**
 * Pre-dial lead list scrub: clean the phone numbers, remove anything that must not or should not be
 * dialed (invalid, duplicate, DNC / litigator, junk, low predicted answer), score the rest, and write
 * a Vicidial-ready "kept" file plus a "removed" file with the reason for every removed row.
 */

export const LIST_DIR = path.resolve(process.env.CDR_LIST_DIR ?? "data/lists");

export type ListScrubOptions = {
  /** drop leads whose predicted answer probability is below this (0-1). Default: keep all */
  minPAnswer?: number;
  /** drop numbers the quality scorer flags as undialable (test numbers, N11 service codes, premium rate). Default true */
  dropQuarantined?: boolean;
  /** stamp this list_id on every kept row (Vicidial list loader) */
  listId?: string;
  name?: string;
};

type Removed = { row: RawRecord; reason: string };

/** Number problems that make a lead undialable. CDR-only checks (missing timestamp, caller id, ...) don't apply to leads. */
const LEAD_BLOCKING_FLAGS = new Set([
  "missing_dst", "non_nanp_plan", "invalid_number", "short_code", "length_anomaly", "service_code", "premium_rate", "test_number",
]);

const SCORE_COLS = ["p_answer", "p_call_success", "p_transfer", "confidence"] as const;

export async function scrubLeadList(rows: RawRecord[], opts: ListScrubOptions = {}) {
  const dropQuarantined = opts.dropQuarantined !== false;
  const removed: Removed[] = [];
  const candidates: { row: RawRecord; idx: number }[] = [];
  const seenPhones = new Set<string>();

  // 1. scrub every row on its own (no cross-row dedupe by hash: leads have no call id)
  const statusMap = await getStatusMap();
  const scrubbed = rows.map((row) => scrubRecords([row], { source: "list", statusMap }).records[0] ?? null);

  scrubbed.forEach((rec, i) => {
    const row = rows[i];
    if (!rec || !rec.dstNumber) return removed.push({ row, reason: "no_phone_number" });
    if (!rec.valid) return removed.push({ row, reason: "invalid_number" });
    if (seenPhones.has(rec.dstNumber)) return removed.push({ row, reason: "duplicate_in_file" });
    seenPhones.add(rec.dstNumber);
    const blocking = rec.flags.filter((f) => LEAD_BLOCKING_FLAGS.has(f));
    if (dropQuarantined && blocking.length) return removed.push({ row, reason: `bad_number:${blocking.join("|")}` });
    candidates.push({ row, idx: i });
  });

  // 2. suppression + prediction for the candidates
  const recs = candidates.map((c) => scrubbed[c.idx]!);
  const { predictions, batch } = await predictScrubbed(recs);

  const kept: { row: RawRecord; phone: string; scores: Record<string, number | null> }[] = [];
  predictions.forEach((p, i) => {
    const { row } = candidates[i];
    if (p.suppressed) return removed.push({ row, reason: `suppressed:${p.suppressed.join("|")}` });
    if (opts.minPAnswer !== undefined && p.p_answer < opts.minPAnswer) {
      return removed.push({ row, reason: `p_answer_below_${opts.minPAnswer}` });
    }
    kept.push({
      row,
      phone: p.dst_number!,
      scores: { p_answer: p.p_answer, p_call_success: p.p_call_success, p_transfer: p.p_transfer, confidence: p.confidence },
    });
  });

  // 3. write files
  const phoneCol = rows.length ? mapFields(rows[0]).used.dst_number : undefined;
  const keptRows = kept.map(({ row, phone, scores }) => {
    const out: Record<string, unknown> = { phone_code: "1", phone_number: phone };
    if (opts.listId) out.list_id = opts.listId;
    for (const [k, v] of Object.entries(row)) {
      if (k === phoneCol || k in out) continue;
      out[k] = v;
    }
    for (const c of SCORE_COLS) out[c] = scores[c];
    return out;
  });
  const removedRows = removed.map(({ row, reason }) => ({ removed_reason: reason, ...row }));

  fs.mkdirSync(LIST_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const base = `list-${stamp}${opts.name ? "-" + opts.name.replace(/[^\w-]/g, "_").slice(0, 40) : ""}`;
  const files = { kept: `${base}-kept.csv`, removed: `${base}-removed.csv` };
  fs.writeFileSync(path.join(LIST_DIR, files.kept), Papa.unparse(keptRows));
  fs.writeFileSync(path.join(LIST_DIR, files.removed), Papa.unparse(removedRows));

  const byReason: Record<string, number> = {};
  for (const r of removed) {
    const key = r.reason.split(":")[0];
    byReason[key] = (byReason[key] ?? 0) + 1;
  }
  const sum = (k: "p_answer" | "p_call_success") => kept.reduce((t, x) => t + (x.scores[k] ?? 0), 0);
  return {
    total: rows.length,
    kept: kept.length,
    removed: removed.length,
    removed_by_reason: byReason,
    expected_answers_in_kept: Math.round(sum("p_answer") * 10) / 10,
    expected_contacts_in_kept: Math.round(sum("p_call_success") * 10) / 10,
    history_size: batch.history_size,
    files,
  };
}

export function listFiles() {
  if (!fs.existsSync(LIST_DIR)) return [];
  return fs
    .readdirSync(LIST_DIR)
    .filter((f) => /^list-[\w-]+-(kept|removed)\.csv$/.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(LIST_DIR, f));
      return { file: f, bytes: st.size, created_at: st.mtime.toISOString() };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function readListFile(file: string) {
  if (!/^list-[\w-]+-(kept|removed)\.csv$/.test(file)) return null;
  const p = path.join(LIST_DIR, file);
  return fs.existsSync(p) ? fs.readFileSync(p) : null;
}
