// Vicidial disposition (status) semantics.
//
// Vicidial writes a short status code per call. The generic answer/no-answer regexes in scrub.ts
// misread several of them (XFER was never a transfer, DNC with talk time was "not answered").
// When a disposition matches a code in this table, the table wins.
//
// category: what happened on the call
//   human     a person was reached (agent talked to them)
//   machine   answering machine / voicemail
//   noanswer  rang out, busy, or dropped before a person
//   dropped   a person answered but no agent was free (abandon)
//   bad       number not valid / disconnected
//   notdialed lead was never dialed (filtered, DNC hit, error)

export type StatusCategory = "human" | "machine" | "noanswer" | "dropped" | "bad" | "notdialed";

export type StatusRule = {
  category: StatusCategory;
  /** call counts as a transfer (closer / third party) */
  transfer?: boolean;
  /** call counts as a sale / conversion */
  sale?: boolean;
  /** caller asked not to be called again: add the number to the internal DNC list */
  dnc?: boolean;
  label?: string;
};

export type StatusMap = Record<string, StatusRule>;

export const DEFAULT_STATUS_MAP: StatusMap = {
  // agent dispositions: a person was reached
  SALE: { category: "human", sale: true, label: "Sale made" },
  XFER: { category: "human", transfer: true, label: "Call transferred" },
  XDROP: { category: "human", transfer: true, label: "Transfer dropped" },
  CALLBK: { category: "human", label: "Call back" },
  CBHOLD: { category: "human", label: "Call back hold" },
  NI: { category: "human", label: "Not interested" },
  NP: { category: "human", label: "No pitch" },
  NQ: { category: "human", label: "Not qualified" },
  DEC: { category: "human", label: "Declined sale" },
  DNC: { category: "human", dnc: true, label: "Do not call" },
  DNCC: { category: "human", dnc: true, label: "Do not call (campaign)" },
  WN: { category: "bad", label: "Wrong number" },
  N: { category: "noanswer", label: "No answer" },
  // system dispositions
  NA: { category: "noanswer", label: "No answer (auto)" },
  B: { category: "noanswer", label: "Busy" },
  AB: { category: "noanswer", label: "Busy (auto)" },
  A: { category: "machine", label: "Answering machine" },
  AA: { category: "machine", label: "Answering machine (auto)" },
  AM: { category: "machine", label: "Answering machine, message left" },
  AL: { category: "machine", label: "Answering machine, message left (auto)" },
  DROP: { category: "dropped", label: "Agent not available" },
  PDROP: { category: "dropped", label: "Outbound pre-routing drop" },
  TIMEOT: { category: "dropped", label: "Inbound queue timeout" },
  AFTHRS: { category: "dropped", label: "After hours" },
  ADC: { category: "bad", label: "Disconnected number (auto)" },
  DC: { category: "bad", label: "Disconnected number" },
  ADCT: { category: "bad", label: "Disconnected number (temporary)" },
  DNCL: { category: "notdialed", label: "Matched DNC list, not dialed" },
  NEW: { category: "notdialed", label: "New lead" },
  ERI: { category: "notdialed", label: "Agent error" },
  LRERR: { category: "notdialed", label: "Lead load error" },
  INCALL: { category: "human", label: "Still in call" },
  DISPO: { category: "human", label: "Agent did not disposition" },
  PU: { category: "human", label: "Call picked up" },
  PM: { category: "machine", label: "Played message" },
  SVYEXT: { category: "human", transfer: true, label: "Survey sent to extension" },
  SVYHU: { category: "human", label: "Survey hung up" },
  SVYVM: { category: "machine", label: "Survey sent to voicemail" },
  QVMAIL: { category: "noanswer", label: "Queue abandoned to voicemail" },
};

/** Vicidial pseudo-agents: auto-dial / closer system users, not real agents. */
export const SYSTEM_USERS = new Set(["VDAD", "VDCL", "VDAC", "VDWM"]);

export function lookupStatus(map: StatusMap, disposition: string | null): (StatusRule & { code: string }) | null {
  if (!disposition) return null;
  const code = disposition.trim().toUpperCase();
  if (!/^[A-Z0-9_]{1,10}$/.test(code)) return null;
  const rule = map[code];
  return rule ? { ...rule, code } : null;
}

/** Merge custom rules (from the database) over the defaults. */
export function mergeStatusMap(custom: StatusMap): StatusMap {
  const out: StatusMap = { ...DEFAULT_STATUS_MAP };
  for (const [k, v] of Object.entries(custom)) out[k.toUpperCase()] = v;
  return out;
}
