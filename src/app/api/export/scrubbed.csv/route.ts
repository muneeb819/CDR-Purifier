import Papa from "papaparse";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { fail } from "@/lib/http";
import { buildWhere, parseFilters } from "@/lib/stats";

export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;

const iso = (v: unknown) => {
  if (!v) return "";
  const d = v instanceof Date ? v : new Date(String(v).replace(" ", "T") + (/z|Z|[+-]\d\d:?\d\d$/.test(String(v)) ? "" : "Z"));
  return isNaN(d.getTime()) ? "" : d.toISOString().replace("T", " ").slice(0, 19);
};

const DIALECTS: Record<string, (r: Row) => Record<string, unknown>> = {
  // Asterisk cdr.csv shape
  asterisk: (r) => ({
    calldate: iso(r.ts),
    src: r.src_number ?? "",
    dst: r.dst_number ?? "",
    duration: r.duration ?? 0,
    billsec: r.answered ? r.duration : 0,
    disposition: r.answered ? "ANSWERED" : "NO ANSWER",
    uniqueid: r.callid ?? "",
    accountcode: r.account ?? "",
    cid_num: r.src_number ?? "",
    did: r.dst_number ?? "",
    quality: r.quality ?? "",
    flags: Array.isArray(r.flags) ? r.flags.join("|") : "",
  }),
  // Vicidial-style outbound import shape
  vicidial: (r) => ({
    call_date_time: iso(r.ts),
    phone_code: "1",
    phone_number: r.dst_number ?? "",
    src: r.src_number ?? "",
    callerid: r.src_number ?? "",
    status: r.disposition || (r.answered ? "ANSWERED" : "NO ANSWER"),
    length_in_sec: r.duration ?? 0,
    user: r.account ?? "",
    campaign_id: r.account ?? "",
    uniqueid: r.callid ?? "",
    did: r.dst_number ?? "",
    state_code: r.state_code ?? "",
    area_code: r.area_code ?? "",
    quality: r.quality ?? "",
    flags: Array.isArray(r.flags) ? r.flags.join("|") : "",
  }),
};

/** Cleaned + deduped CDRs. ?dialect=generic|asterisk|vicidial, ?include_quarantined=1 */
export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const dialect = sp.get("dialect") ?? "generic";
    const limit = Math.min(500000, Number(sp.get("limit") ?? 100000));
    const filters = parseFilters(sp.get("filters"), sp);
    if (sp.get("include_quarantined") !== "0") filters.include_quarantined = true;
    const res = await db.execute(
      sql`select * from cdrs where ${buildWhere(filters)} order by ts asc nulls last, id asc limit ${limit}`,
    );
    const rows = res.rows as Row[];

    let out: Record<string, unknown>[];
    const columns = DIALECTS[dialect];
    if (columns) {
      out = rows.map(columns);
    } else {
      const origKeys = new Set<string>();
      for (const r of rows) {
        const raw = r.raw as Record<string, unknown> | null;
        if (raw) Object.keys(raw).forEach((k) => origKeys.add(k));
      }
      out = rows.map((r) => {
        const { raw, id: _id, dedupe_key: _dk, ...derived } = r;
        void _id;
        void _dk;
        const o: Record<string, unknown> = { ...derived };
        for (const k of origKeys) {
          const v = (raw as Record<string, unknown> | null)?.[k];
          o[`orig_${k}`] = typeof v === "object" && v !== null ? JSON.stringify(v) : v;
        }
        return o;
      });
    }
    const csv = Papa.unparse(out);
    return new Response(csv, {
      headers: {
        "content-type": "text/csv",
        "content-disposition": `attachment; filename="scrubbed.${dialect}.csv"`,
      },
    });
  } catch (e) {
    return fail(e);
  }
}
