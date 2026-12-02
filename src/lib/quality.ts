// Row-level data quality scoring + flags.
// Pure functions (no imports from scrub) to avoid circular deps.

export const QUARANTINE_THRESHOLD = 50;
export const REPEAT_DIAL_LIMIT = 5;

export type QualityInput = {
  dstNumber: string | null;
  dstPatternOk: boolean;
  dstValid: boolean;
  srcNumber: string | null;
  ts: Date | null;
  duration: number;
  answered: boolean;
  disposition: string | null;
  stateCode: string | null;
  numberType: string | null;
  /** disposition is a known dialer status that already explains answered/duration */
  statusKnown?: boolean;
};

export type Quality = { quality: number; flags: string[]; quarantined: boolean };

const N11 = /^(?:211|311|411|511|611|711|811|911|988)$/;

export function scoreCdr(i: QualityInput): Quality {
  const flags: string[] = [];
  let score = 100;
  const hit = (f: string, p: number) => {
    flags.push(f);
    score -= p;
  };

  const d = i.dstNumber;
  if (!d) {
    hit("missing_dst", 100);
  } else {
    if (!i.dstPatternOk) hit("non_nanp_plan", 45);
    else if (!i.dstValid) hit("invalid_number", 40);
    if (d.length < 7) hit("short_code", 40);
    else if (d.length !== 10) hit("length_anomaly", 30);
    const ac = d.slice(0, 3);
    const ex = d.slice(3, 6);
    if (N11.test(ac)) hit("service_code", 40);
    if (ac === "900" || ex === "900" || ex === "976") hit("premium_rate", 20);
    if (ac === "555" || (ex === "555" && d.slice(6, 8) === "01")) hit("test_number", 30);
    if (i.numberType === "toll_free" || i.stateCode === "TF") {
      // toll-free origination to toll-free termination is almost always a mis-mapped column
      const srcTf = (i.srcNumber ?? "").slice(0, 3);
      if (["800", "833", "844", "855", "866", "877", "888"].includes(ac) && ["800", "833", "844", "855", "866", "877", "888"].includes(srcTf))
        hit("tollfree_to_tollfree", 15);
    }
  }

  if (!i.ts) hit("missing_ts", 30);
  else {
    const t = i.ts.getTime();
    if (t > Date.now() + 86400000) hit("future_ts", 25);
    else if (t < Date.parse("1990-01-01")) hit("ancient_ts", 25);
  }

  if (i.answered && i.duration === 0) hit("answered_zero_duration", 35);
  if (i.duration > 43200) hit("duration_anomaly", 25);
  if (!i.answered && i.duration > 3600 && !i.statusKnown) hit("noanswer_long_duration", 10);

  const disp = (i.disposition ?? "").toUpperCase();
  if (i.answered && /(NO ANSWER|BUSY|FAILED|CONGESTION|CANCEL)/.test(disp)) hit("disposition_conflict", 30);
  if (!i.answered && i.duration >= 60 && !i.statusKnown) hit("noanswer_with_duration", 20);

  if (!i.srcNumber) hit("missing_src", 10);

  return { quality: Math.max(0, Math.min(100, Math.round(score))), flags, quarantined: score < QUARANTINE_THRESHOLD };
}

/** Re-score after batch-local signals (repeat dialling) are known. */
export function applyRepeatDial(q: Quality, dstCount: number): Quality {
  if (dstCount <= REPEAT_DIAL_LIMIT || q.flags.includes("repeat_dial")) return q;
  const quality = Math.max(0, q.quality - 15);
  return { quality, flags: [...q.flags, "repeat_dial"], quarantined: quality < QUARANTINE_THRESHOLD };
}
