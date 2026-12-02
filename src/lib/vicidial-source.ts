import { eq } from "drizzle-orm";
import { db } from "@/db";
import { sourceState } from "@/db/schema";
import type { RawRecord } from "./scrub";

/**
 * Read-only pull of call records straight from the Vicidial MySQL database.
 *
 * Reads vicidial_log (outbound) and/or vicidial_closer_log (inbound / closer) in call_date order,
 * resuming from a saved cursor so every call is read once. Needs only a MySQL user with SELECT on
 * those two tables, e.g.:
 *
 *   CREATE USER 'cdr_reader'@'<this server ip>' IDENTIFIED BY '...';
 *   GRANT SELECT ON asterisk.vicidial_log TO 'cdr_reader'@'<this server ip>';
 *   GRANT SELECT ON asterisk.vicidial_closer_log TO 'cdr_reader'@'<this server ip>';
 */

export type Query = (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>;
export type Cursor = { call_date: string; uniqueid: string };
export type TableCursors = Partial<Record<TableKey, Cursor>>;
type TableKey = "outbound" | "inbound";

const TABLES: Record<TableKey, { table: string; id: string; extra: string; direction: string; prefix: string }> = {
  outbound: {
    table: "vicidial_log",
    id: "uniqueid",
    extra: "alt_dial",
    direction: "outbound",
    prefix: "vl",
  },
  inbound: {
    table: "vicidial_closer_log",
    id: "uniqueid",
    extra: "queue_seconds",
    direction: "inbound",
    prefix: "vcl",
  },
};

export function parseTables(v: unknown): TableKey[] {
  const want = String(v ?? "outbound").toLowerCase().split(",").map((s) => s.trim());
  const out = want.filter((t): t is TableKey => t === "outbound" || t === "inbound");
  return out.length ? out : ["outbound"];
}

/** One batch from one table, oldest first, strictly after the cursor. */
export async function pullBatch(query: Query, key: TableKey, cursor: Cursor, limit: number) {
  const t = TABLES[key];
  const rows = await query(
    `SELECT ${t.id} AS uniqueid, lead_id, list_id, campaign_id, call_date, length_in_sec, status,
            phone_code, phone_number, user, term_reason, ${t.extra}
       FROM ${t.table}
      WHERE (call_date > ?) OR (call_date = ? AND ${t.id} > ?)
      ORDER BY call_date, ${t.id}
      LIMIT ${Math.max(1, Math.min(20000, Math.floor(limit)))}`,
    [cursor.call_date, cursor.call_date, cursor.uniqueid],
  );
  const records: RawRecord[] = rows.map((r) => ({
    // outbound and closer legs of one call share a uniqueid; keep both
    callid: `${t.prefix}-${r.uniqueid}`,
    call_date: r.call_date,
    length_in_sec: r.length_in_sec,
    status: r.status,
    phone_number: r.phone_number,
    phone_code: r.phone_code,
    campaign_id: r.campaign_id,
    user: r.user,
    lead_id: r.lead_id,
    list_id: r.list_id,
    term_reason: r.term_reason,
    direction: t.direction,
    source: `vicidial:${t.table}`,
    ...(r[t.extra] !== undefined ? { [t.extra]: r[t.extra] } : {}),
  }));
  const last = rows[rows.length - 1];
  const next: Cursor = last ? { call_date: String(last.call_date), uniqueid: String(last.uniqueid) } : cursor;
  return { records, next, full: rows.length >= limit };
}

export function startCursor(config: Record<string, unknown>): Cursor {
  const from = String(config.start_from ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(from)) {
    return { call_date: from.length === 10 ? `${from} 00:00:00` : from, uniqueid: "" };
  }
  // default: the last 24 hours (server-local time, like Vicidial's own call_date)
  const d = new Date(Date.now() - 86400_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return {
    call_date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`,
    uniqueid: "",
  };
}

export async function loadCursors(name: string): Promise<TableCursors> {
  const [row] = await db.select().from(sourceState).where(eq(sourceState.name, name)).limit(1);
  return (row?.cursor as TableCursors) ?? {};
}

export async function saveCursors(name: string, cursor: TableCursors) {
  await db
    .insert(sourceState)
    .values({ name, cursor, updatedAt: new Date() })
    .onConflictDoUpdate({ target: sourceState.name, set: { cursor, updatedAt: new Date() } });
}
