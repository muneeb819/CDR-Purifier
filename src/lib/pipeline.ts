import { db } from "@/db";
import { cdrs } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { broadcast } from "./bus";
import { scrubRecords, parseText, type RawRecord, type ScrubStats } from "./scrub";
import { getStatusMap } from "./status-store";
import { lookupStatus } from "./vicidial";
import { addToList } from "./suppression";

export type IngestResult = {
  stats: ScrubStats;
  inserted: number;
  duplicates_in_db: number;
  persisted: boolean;
  dnc_added: number;
  /** Every input row is accounted for exactly once. */
  reconciliation: Record<string, number | boolean>;
};

async function existingKeys(keys: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const BATCH = 800;
  for (let i = 0; i < keys.length; i += BATCH) {
    const chunk = keys.slice(i, i + BATCH);
    const rows = await db.select({ k: cdrs.dedupeKey }).from(cdrs).where(inArray(cdrs.dedupeKey, chunk));
    for (const r of rows) found.add(r.k);
  }
  return found;
}

/** scrub -> persist -> broadcast. Every source goes through this. */
export async function ingestRecords(
  rows: RawRecord[],
  opts: { source?: string; persist?: boolean; dropInvalid?: boolean } = {},
): Promise<IngestResult> {
  const statusMap = await getStatusMap();
  const { records, stats } = scrubRecords(rows, { source: opts.source, dropInvalid: opts.dropInvalid, statusMap });
  const persist = opts.persist !== false;
  let dncAdded = 0;
  let inserted = 0;
  let duplicatesInDb = 0;
  if (persist && records.length) {
    // Pre-check duplicates: re-uploading a known file costs one SELECT per
    // chunk instead of conflict churn on every row.
    const known = await existingKeys(records.map((r) => r.dedupeKey));
    const fresh = records.filter((r) => !known.has(r.dedupeKey));
    duplicatesInDb = records.length - fresh.length;
    const BATCH = 500;
    for (let i = 0; i < fresh.length; i += BATCH) {
      const chunk = fresh.slice(i, i + BATCH);
      const res = await db.insert(cdrs).values(chunk).onConflictDoNothing().returning();
      inserted += res.length;
      for (const r of res) {
        broadcast({ type: "cdr", record: { ...r, raw: undefined, flags: r.flags ?? [] } });
      }
    }
  }
  if (persist) {
    // A "do not call" disposition puts the number on the internal DNC list.
    const dnc = records.filter((r) => r.dstNumber && lookupStatus(statusMap, r.disposition ?? null)?.dnc).map((r) => r.dstNumber!);
    if (dnc.length) dncAdded = await addToList("internal", [...new Set(dnc)], "dnc disposition", opts.source ?? null);
  }
  const reconciliation = {
    input: stats.received,
    unmapped: stats.scrubbed_out,
    invalid: stats.invalid_dropped,
    in_batch_duplicates: stats.duplicates_removed,
    kept: stats.scrubbed,
    already_stored: duplicatesInDb,
    inserted,
    balanced:
      stats.received ===
      stats.scrubbed_out + stats.invalid_dropped + stats.duplicates_removed + stats.scrubbed,
  };
  return {
    stats,
    inserted,
    duplicates_in_db: duplicatesInDb,
    persisted: persist,
    dnc_added: dncAdded,
    reconciliation,
  };
}

export async function ingestText(text: string, opts: { source?: string } = {}) {
  return ingestRecords(parseText(text), opts);
}
