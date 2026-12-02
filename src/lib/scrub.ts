import { DEFAULT_STATUS_MAP, SYSTEM_USERS, lookupStatus, type StatusCategory, type StatusMap } from "./vicidial";
import { createHash } from "node:crypto";
import Papa from "papaparse";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { lookupAreaCode } from "./areacodes";
import { isEmpty, mapFields } from "./fields";
import { applyRepeatDial, scoreCdr, type Quality } from "./quality";
import type { CdrInsert } from "@/db/schema";

export type RawRecord = Record<string, unknown>;

export type PhoneInfo = {
  input: string | null;
  number: string | null; // 10-digit NANP (or best-effort digits when invalid)
  valid: boolean;
  areaCode: string | null;
  state: string | null;
  stateCode: string | null;
  numberType: string | null;
  country: string | null;
};

/* ------------------------------------------------------------------ phone */

export function normalizePhone(input: unknown): PhoneInfo {
  const empty: PhoneInfo = {
    input: null,
    number: null,
    valid: false,
    areaCode: null,
    state: null,
    stateCode: null,
    numberType: null,
    country: null,
  };
  if (isEmpty(input)) return empty;
  let s = String(input).trim();
  const out: PhoneInfo = { ...empty, input: s };
  // floats from spreadsheets: 8005551212.0 / 1.8005551212e10
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, "");
  if (/^\d(\.\d+)?e\+?\d+$/i.test(s)) s = String(Math.round(Number(s)));
  // strip SIP URIs & extensions
  s = s.replace(/^sip:/i, "").replace(/@.*$/, "");
  s = s.replace(/\s*(x|ext\.?|extension)\s*\d+\s*$/i, "");
  let digits = s.replace(/\D+/g, "");
  if (!digits) return out;
  const intl = /^\s*(\+(?!1)|00|011)/.test(s);
  if (intl) {
    out.number = digits;
    return out;
  }
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  out.number = digits;
  if (digits.length !== 10) return out;

  const area = digits.slice(0, 3);
  const exch = digits.slice(3, 6);
  out.areaCode = area;
  const nanp = /^[2-9]\d{2}[2-9]\d{6}$/.test(digits) && area[1] + area[2] !== "11" && exch.slice(1) !== "11";
  const info = lookupAreaCode(area);
  if (info) {
    out.state = info.name;
    out.stateCode = info.stateCode;
    out.country = info.country === "TF" ? "US" : info.country;
  }
  let lpValid = false;
  let type: string | null = null;
  try {
    const p = parsePhoneNumberFromString(digits, "US");
    if (p) {
      lpValid = p.isValid();
      const t = p.getType();
      if (t) type = t.toLowerCase();
    }
  } catch {
    /* ignore */
  }
  if (info?.country === "TF") type = "toll_free";
  out.valid = nanp && lpValid;
  if (out.valid) out.numberType = type === "fixed_line_or_mobile" ? "fixed_line_or_mobile" : (type ?? "unknown");
  return out;
}

/* ----------------------------------------------------------------- parsing */

/** Wall-clock offset of your CDR files vs UTC, in minutes (CDR_TZ_OFFSET_MINUTES). */
export const TZ_OFFSET_MIN = (() => {
  const n = Number(process.env.CDR_TZ_OFFSET_MINUTES);
  return isFinite(n) ? n : 0;
})();

export function parseDate(v: unknown): Date | null {
  if (isEmpty(v)) return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === "number" || /^\d+(\.\d+)?$/.test(String(v).trim())) {
    const n = Number(v);
    if (!isFinite(n)) return null;
    // epoch seconds vs ms
    const d = new Date(n < 1e11 ? n * 1000 : n);
    return isNaN(d.getTime()) ? null : d;
  }
  let s = String(v).trim();
  let naive = false;
  let d: Date | null = null;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) {
    s = s.replace(" ", "T") + "Z";
    naive = true;
    d = new Date(s);
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    d = new Date(s + "T00:00:00Z");
    naive = true;
  } else if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(s)) {
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
    if (m) {
      let h = Number(m[4] ?? 0);
      if (m[7]?.toUpperCase() === "PM" && h < 12) h += 12;
      if (m[7]?.toUpperCase() === "AM" && h === 12) h = 0;
      d = new Date(Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]), h, Number(m[5] ?? 0), Number(m[6] ?? 0)));
      naive = true;
    }
  }
  if (!d) d = new Date(s);
  if (isNaN(d.getTime())) return null;
  // Naive wall-clock times are shifted into UTC using the configured offset so
  // hour / weekday buckets reflect your local time, not the file's ambiguity.
  if (naive && TZ_OFFSET_MIN) return new Date(d.getTime() - TZ_OFFSET_MIN * 60000);
  return d;
}

export function parseDuration(v: unknown): number | null {
  if (isEmpty(v)) return null;
  if (typeof v === "number") return isFinite(v) ? Math.max(0, Math.round(v)) : null;
  const s = String(v).trim();
  if (/^\d+:\d{1,2}(:\d{1,2})?$/.test(s)) {
    const p = s.split(":").map(Number);
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  }
  const n = Number(s.replace(/[^\d.\-]/g, ""));
  return isFinite(n) ? Math.max(0, Math.round(n)) : null;
}

export function parseNum(v: unknown): number | null {
  if (isEmpty(v)) return null;
  if (typeof v === "number") return isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[^\d.\-eE+]/g, ""));
  return isFinite(n) ? n : null;
}

export function parseBool(v: unknown): boolean | null {
  if (isEmpty(v)) return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = String(v).trim().toLowerCase();
  if (["1", "true", "t", "yes", "y", "xfer", "transferred", "blind", "attended", "completed", "success"].includes(s)) return true;
  if (["0", "false", "f", "no", "n", "none", "not_transferred", "null", "-", "failed"].includes(s)) return false;
  if (/^(blind|attended)/.test(s)) return true;
  if (/not.?transfer|no.?transfer/.test(s)) return false;
  if (/transfer/.test(s)) return true;
  return null;
}

const ANSWER_RE = /^(answer(ed)?|connected|completed?|up|ok|success(ful)?|200|normal_clearing|normal clearing|human|sale|xfer|transfer(red)?)$/i;
const NOANSWER_RE = /(no.?answer|busy|fail|congest|cancel|reject|unalloc|unavail|unreach|invalid|error|timeout|noanswer|declin|forbidden|not.?found|temporary|voicemail|machine|dnc|disconnected|\b4\d\d\b|\b5\d\d\b|\b6\d\d\b)/i;
const FAILED_RE = /(fail|congest|error|invalid|unalloc|unreach|forbidden|not.?found|reject|disconnected|\b5\d\d\b)/i;

export function deriveAnswered(
  duration: number,
  explicit: unknown,
  disposition: string | null,
): boolean {
  const e = parseBool(explicit);
  if (e !== null) return e;
  if (disposition) {
    const d = disposition.trim();
    if (/normal.?clearing/i.test(d)) return duration >= 1;
    if (ANSWER_RE.test(d)) return true;
    if (NOANSWER_RE.test(d)) return false;
  }
  return duration >= 1;
}

export function isFailedDisposition(d: string | null): boolean {
  return !!d && FAILED_RE.test(d);
}

/** SIP / Q.850 cause code if the CDR carries one (explicit field or in the disposition text). */
export function extractSipCode(disp: string | null, explicit: unknown): number | null {
  const e = parseNum(explicit);
  if (e !== null && e >= 100 && e <= 699) return Math.round(e);
  if (!disp) return null;
  const m = disp.match(/\b([1-6]\d{2})\b/);
  return m ? Number(m[1]) : null;
}

/**
 * Outcome classes follow the NER convention: busy / no-answer / cancelled are
 * *user* outcomes (the network delivered the call), only real failures are
 * network failures.
 */
export function classifyOutcome(answered: boolean, disp: string | null): string {
  if (answered) return "answered";
  const d = (disp ?? "").trim().toUpperCase();
  if (!d) return "unknown";
  if (/BUSY|\b486\b/.test(d)) return "busy";
  if (/CANCEL|\b487\b/.test(d)) return "cancelled";
  if (/NO.?ANSWER|\b480\b|\b486\b|NOT.?ANSWERED/.test(d)) return "noanswer";
  if (
    /FAIL|CONGEST|UNALLOC|UNREACH|FORBIDDEN|INVALID|ERROR|TIMEOUT|REJECT|GONE|TEMPORARY|\b40[348]\b|\b48[45]\b|\b5\d\d\b/.test(d)
  )
    return "failed";
  if (/ANSWER|CONNECT|\bUP\b|COMPLETED|SUCCESS/.test(d)) return "answered";
  return "unknown";
}

function vicidialOutcome(category: StatusCategory, code: string): string {
  switch (category) {
    case "human": return "answered";
    case "noanswer": return code === "B" || code === "AB" ? "busy" : "noanswer";
    case "bad": return "failed";
    default: return category; // machine, dropped, notdialed
  }
}

/* ------------------------------------------------------------ text parsing */

function unwrap(j: unknown): RawRecord[] {
  if (Array.isArray(j)) return j.filter((x) => x && typeof x === "object") as RawRecord[];
  if (j && typeof j === "object") {
    const o = j as RawRecord;
    for (const k of ["records", "data", "cdrs", "cdr", "results", "rows", "items", "calls"]) {
      if (Array.isArray(o[k])) return unwrap(o[k]);
    }
    return [o];
  }
  return [];
}

/** Parse CSV / JSON / JSONL text into raw records. */
export function parseText(text: string): RawRecord[] {
  const t = text.replace(/^\uFEFF/, "").trim();
  if (!t) return [];
  if (t[0] === "[" || t[0] === "{") {
    try {
      return unwrap(JSON.parse(t));
    } catch {
      const rows: RawRecord[] = [];
      let ok = true;
      for (const line of t.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          rows.push(...unwrap(JSON.parse(line)));
        } catch {
          ok = false;
          break;
        }
      }
      if (ok && rows.length) return rows;
    }
  }
  const res = Papa.parse<RawRecord>(t, {
    header: true,
    skipEmptyLines: "greedy",
    dynamicTyping: false,
    delimitersToGuess: [",", "\t", "|", ";"],
  });
  return res.data.filter((r) => r && Object.keys(r).length > 0);
}

/* ------------------------------------------------------------------ scrub */

export type ScrubOptions = {
  source?: string;
  dropInvalid?: boolean;
  /** Vicidial status table; defaults to the built-in one */
  statusMap?: StatusMap;
};

export type ScrubStats = {
  received: number;
  scrubbed: number;
  duplicates_removed: number;
  invalid_dropped: number;
  scrubbed_out: number;
  quarantined: number;
};

export type ScrubbedCdr = Omit<CdrInsert, "id" | "ingestedAt" | "quality" | "flags" | "quarantined"> & {
  quality: number;
  flags: string[];
  quarantined: boolean;
};

export function hashRow(row: RawRecord): string {
  const keys = Object.keys(row).sort();
  const norm = keys.map((k) => `${k}=${String(row[k] ?? "").trim()}`).join("|");
  return createHash("sha1").update(norm).digest("hex");
}

export function scrubOne(row: RawRecord, opts: ScrubOptions = {}): ScrubbedCdr | null {
  const { values: f } = mapFields(row);
  if (Object.keys(f).length === 0) return null;

  const dst = normalizePhone(f.dst_number);
  const src = normalizePhone(f.src_number);
  const billed = normalizePhone(f.billed_number);
  const ts = parseDate(f.ts);
  const duration = parseDuration(f.duration) ?? 0;
  const billedDuration = parseDuration(f.billed_duration);
  const disp = isEmpty(f.disposition) ? null : String(f.disposition).trim();
  const rule = lookupStatus(opts.statusMap ?? DEFAULT_STATUS_MAP, disp);
  const explicitAnswered = parseBool(f.answered);
  const answered = rule
    ? (explicitAnswered ?? (rule.category === "human" || rule.category === "dropped"))
    : deriveAnswered(duration, f.answered, disp);
  const failed = rule ? rule.category === "bad" : isFailedDisposition(disp);
  const callid = isEmpty(f.callid) ? null : String(f.callid).trim();
  // A Vicidial status says for every call whether it was transferred, so history is transfer-labelled.
  const transferred = parseBool(f.transferred) ?? (rule ? !!rule.transfer : null);

  const str = (v: unknown) => (isEmpty(v) ? null : String(v).trim());
  const dedupeKey = callid ? `id:${callid}` : `h:${hashRow(row)}`;
  const pdd = parseNum(f.pdd);
  const mos = parseNum(f.mos);
  const jitter = parseNum(f.jitter);
  const latency = parseNum(f.latency);
  const packetLoss = parseNum(f.packet_loss);
  const sipCode = extractSipCode(disp, f.sip_code);
  const outcome = rule ? vicidialOutcome(rule.category, rule.code) : classifyOutcome(answered, disp);
  const agentRaw = str(f.agent);
  const agent = agentRaw && !SYSTEM_USERS.has(agentRaw.toUpperCase()) ? agentRaw : null;
  const campaign = str(f.campaign);
  const trunk = isEmpty(f.trunk) ? null : String(f.trunk).trim();
  const dstPatternOk = !!dst.number && /^[2-9]\d{2}[2-9]\d{6}$/.test(dst.number);
  const q: Quality = scoreCdr({
    dstNumber: dst.number,
    dstPatternOk,
    dstValid: dst.valid,
    srcNumber: src.number,
    ts,
    duration,
    answered,
    disposition: disp,
    stateCode: dst.stateCode,
    numberType: dst.numberType,
    statusKnown: !!rule,
  });

  return {
    dedupeKey,
    callid,
    ts,
    day: ts ? ts.toISOString().slice(0, 10) : null,
    hour: ts ? ts.getUTCHours() : null,
    weekday: ts ? ts.getUTCDay() : null,
    duration,
    billedDuration,
    srcNumber: src.number,
    dstNumber: dst.number,
    billedNumber: billed.number,
    areaCode: dst.areaCode,
    state: dst.state,
    stateCode: dst.stateCode,
    srcState: src.stateCode ?? str(f.src_state),
    numberType: dst.numberType,
    valid: dst.valid,
    account: str(f.account) ?? campaign,
    campaign,
    agent,
    listId: str(f.list_id),
    leadId: str(f.lead_id),
    statusCategory: rule?.category ?? null,
    sale: rule ? !!rule.sale : null,
    jurisdiction: str(f.jurisdiction),
    srcIp: str(f.src_ip),
    source: opts.source ?? str(f.source) ?? "api",
    direction: str(f.direction),
    disposition: disp,
    answered,
    success: rule ? rule.category === "human" && dst.valid : answered && dst.valid && !failed,
    transferred,
    rate: parseNum(f.rate),
    cost: parseNum(f.cost),
    trunk,
    outcome,
    sip_code: sipCode,
    pdd,
    mos,
    jitter,
    latency,
    packetLoss,
    quality: q.quality,
    flags: q.flags,
    quarantined: q.quarantined,
    raw: row,
  };
}

export function scrubRecords(rows: RawRecord[], opts: ScrubOptions = {}) {
  const stats: ScrubStats = {
    received: rows.length,
    scrubbed: 0,
    duplicates_removed: 0,
    invalid_dropped: 0,
    scrubbed_out: 0,
    quarantined: 0,
  };
  const seen = new Set<string>();
  const records: ScrubbedCdr[] = [];
  for (const row of rows) {
    const rec = scrubOne(row, opts);
    if (!rec) {
      stats.scrubbed_out++;
      continue;
    }
    if (opts.dropInvalid && !rec.valid) {
      stats.invalid_dropped++;
      continue;
    }
    if (seen.has(rec.dedupeKey)) {
      stats.duplicates_removed++;
      continue;
    }
    seen.add(rec.dedupeKey);
    records.push(rec);
  }
  // batch-local signal: the same destination dialled repeatedly in one batch
  const dstCounts = new Map<string, number>();
  for (const r of records) if (r.dstNumber) dstCounts.set(r.dstNumber, (dstCounts.get(r.dstNumber) ?? 0) + 1);
  for (const r of records) {
    const c = r.dstNumber ? dstCounts.get(r.dstNumber)! : 0;
    if (c > 1) {
      const q = applyRepeatDial({ quality: r.quality, flags: r.flags, quarantined: r.quarantined }, c);
      r.quality = q.quality;
      r.flags = q.flags;
      r.quarantined = q.quarantined;
    }
  }
  stats.scrubbed = records.length;
  stats.quarantined = records.filter((r) => r.quarantined).length;
  return { records, stats };
}
