/**
 * Spec §6.1-G calling-time restrictions. Never uses the server's clock zone: local time is computed for the
 * lead's jurisdiction with IANA zones. Where a state spans zones, every zone must be inside the window.
 *
 * The rule set below is a DEFAULT that must be reviewed by compliance personnel (spec §15.3). Organizations
 * override it per processing profile (callingRules), including holidays and declared emergencies.
 */

export const RULESET_VERSION = "calling-time/2026.12-default";

const Z = {
  E: "America/New_York", C: "America/Chicago", M: "America/Denver", AZ: "America/Phoenix", P: "America/Los_Angeles",
  AK: "America/Anchorage", HI: "Pacific/Honolulu", PR: "America/Puerto_Rico", GU: "Pacific/Guam", BOISE: "America/Boise",
  IND: "America/Indiana/Indianapolis", DET: "America/Detroit", ADAK: "America/Adak",
};

/** State → zones in use within it (first is the most populated). */
export const STATE_ZONES: Record<string, string[]> = {
  AL: [Z.C], AK: [Z.AK, Z.ADAK], AZ: [Z.AZ], AR: [Z.C], CA: [Z.P], CO: [Z.M], CT: [Z.E], DE: [Z.E], DC: [Z.E],
  FL: [Z.E, Z.C], GA: [Z.E], HI: [Z.HI], ID: [Z.BOISE, Z.P], IL: [Z.C], IN: [Z.IND, Z.C], IA: [Z.C], KS: [Z.C, Z.M],
  KY: [Z.E, Z.C], LA: [Z.C], ME: [Z.E], MD: [Z.E], MA: [Z.E], MI: [Z.DET, Z.C], MN: [Z.C], MS: [Z.C], MO: [Z.C],
  MT: [Z.M], NE: [Z.C, Z.M], NV: [Z.P], NH: [Z.E], NJ: [Z.E], NM: [Z.M], NY: [Z.E], NC: [Z.E], ND: [Z.C, Z.M],
  OH: [Z.E], OK: [Z.C], OR: [Z.P, Z.BOISE], PA: [Z.E], RI: [Z.E], SC: [Z.E], SD: [Z.C, Z.M], TN: [Z.C, Z.E],
  TX: [Z.C, Z.M], UT: [Z.M], VT: [Z.E], VA: [Z.E], WA: [Z.P], WV: [Z.E], WI: [Z.C], WY: [Z.M], PR: [Z.PR],
  GU: [Z.GU], VI: [Z.PR],
};

/** Window as minutes after local midnight. day: 0=Sun..6=Sat. null = no calls that day. */
export type DayWindow = { start: number; end: number } | null;
export type WeekWindow = Record<number, DayWindow>;

const h = (hh: number, mm = 0) => hh * 60 + mm;
const every = (start: number, end: number): WeekWindow =>
  Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, { start, end }])) as WeekWindow;

export type CallingRules = {
  federal: WeekWindow;
  states: Record<string, { window: WeekWindow; note: string }>;
  /** ISO dates (YYYY-MM-DD) with no telephone solicitation, per state or "*" */
  holidays: { date: string; states: string[]; name: string }[];
  emergencies: { states: string[]; from: string; to: string; reason: string }[];
};

export const DEFAULT_RULES: CallingRules = {
  federal: every(h(8), h(21)), // 47 CFR 64.1200(c)(1) / 16 CFR 310.4(c): 8am–9pm called party's local time
  states: {
    FL: { window: every(h(8), h(20)), note: "Florida Telephone Solicitation Act: 8am–8pm" },
    OK: { window: every(h(8), h(20)), note: "Oklahoma Telephone Solicitation Act: 8am–8pm" },
    MD: { window: every(h(8), h(20)), note: "Maryland Stop the Spam Calls Act: 8am–8pm" },
    WA: { window: every(h(8), h(20)), note: "Washington RCW 80.36.390: 8am–8pm" },
    CT: { window: every(h(9), h(20)), note: "Connecticut: 9am–8pm" },
    TX: { window: { ...every(h(9), h(21)), 0: { start: h(12), end: h(21) } }, note: "Texas: Mon–Sat 9am–9pm, Sun noon–9pm" },
    AL: { window: { ...every(h(8), h(20)), 0: null }, note: "Alabama: no Sunday solicitation" },
    LA: { window: { ...every(h(8), h(20)), 0: null }, note: "Louisiana: 8am–8pm, no Sunday" },
    MS: { window: { ...every(h(8), h(20)), 0: null }, note: "Mississippi: 8am–8pm, no Sunday" },
  },
  holidays: [],
  emergencies: [],
};

function localParts(at: Date, zone: string) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => f.find((p) => p.type === t)?.value ?? "";
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { day: wd, minute: Number(get("hour")) * 60 + Number(get("minute")), date: `${get("year")}-${get("month")}-${get("day")}` };
}

function intersect(a: DayWindow, b: DayWindow): DayWindow {
  if (!a || !b) return null;
  const s = Math.max(a.start, b.start), e = Math.min(a.end, b.end);
  return e > s ? { start: s, end: e } : null;
}

export type CallingTimeResult = {
  status: "PASS" | "WARNING" | "FAIL" | "UNKNOWN";
  allowedNow: boolean;
  reasonCode: string;
  explanation: string;
  jurisdiction: string | null;
  zones: string[];
  localTimes: { zone: string; local: string }[];
  window: string | null;
  ruleVersion: string;
};

const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * Evaluate whether a call is permitted at `at`. Jurisdiction comes from the lead's address state when present,
 * otherwise from the phone's area code. Both are checked when they differ (most restrictive wins).
 */
export function evaluateCallingTime(
  jurisdictions: (string | null | undefined)[],
  at: Date = new Date(),
  rules: CallingRules = DEFAULT_RULES,
): CallingTimeResult {
  const states = [...new Set(jurisdictions.filter((s): s is string => !!s && !!STATE_ZONES[s]))];
  if (!states.length) {
    return {
      status: "UNKNOWN", allowedNow: false, reasonCode: "TZ_UNKNOWN", jurisdiction: null, zones: [], localTimes: [], window: null,
      explanation: "Lead's local time zone could not be determined (no US state or area code); calling window cannot be confirmed",
      ruleVersion: RULESET_VERSION,
    };
  }
  const zones = [...new Set(states.flatMap((s) => STATE_ZONES[s]))];
  const localTimes: CallingTimeResult["localTimes"] = [];
  const blocks: string[] = [];
  let tightest: string | null = null;
  for (const zone of zones) {
    const lp = localParts(at, zone);
    localTimes.push({ zone, local: `${lp.date} ${fmt(lp.minute)}` });
    for (const st of states.filter((s) => STATE_ZONES[s].includes(zone))) {
      let w: DayWindow = rules.federal[lp.day];
      const sr = rules.states[st];
      if (sr) w = intersect(w, sr.window[lp.day]);
      tightest = w ? `${fmt(w.start)}–${fmt(w.end)} local` : "no calls today";
      const hol = rules.holidays.find((x) => x.date === lp.date && (x.states.includes("*") || x.states.includes(st)));
      if (hol) blocks.push(`${st}: restricted holiday (${hol.name})`);
      const em = rules.emergencies.find((x) => (x.states.includes("*") || x.states.includes(st)) && lp.date >= x.from && lp.date <= x.to);
      if (em) blocks.push(`${st}: declared emergency restriction (${em.reason})`);
      if (!w) blocks.push(`${st}: no solicitation calls on this day${sr ? ` (${sr.note})` : ""}`);
      else if (lp.minute < w.start || lp.minute >= w.end) blocks.push(`${st} (${zone}): local ${fmt(lp.minute)} outside ${fmt(w.start)}–${fmt(w.end)}${sr ? ` (${sr.note})` : " (federal)"}`);
    }
  }
  const multi = zones.length > 1;
  if (blocks.length) {
    return {
      status: "WARNING", allowedNow: false, reasonCode: "OUTSIDE_WINDOW", jurisdiction: states.join(","), zones, localTimes,
      window: tightest, ruleVersion: RULESET_VERSION,
      explanation: `Calling time restriction active now: ${blocks.join("; ")}. Re-check at dial time.`,
    };
  }
  return {
    status: multi ? "WARNING" : "PASS", allowedNow: true, reasonCode: multi ? "MULTI_ZONE_OK" : "INSIDE_WINDOW",
    jurisdiction: states.join(","), zones, localTimes, window: tightest, ruleVersion: RULESET_VERSION,
    explanation: multi
      ? `Inside the permitted window in every zone of ${states.join(",")} right now; the jurisdiction spans ${zones.length} zones, so re-check at dial time`
      : `Inside the permitted window (${tightest}); calling-time status changes during the day, so re-check at dial time`,
  };
}
