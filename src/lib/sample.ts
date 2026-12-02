import { AREA_CODES } from "./areacodes";
import type { RawRecord } from "./scrub";

// Deterministic PRNG so sample data is reproducible
function mulberry(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Generates a realistic mixed-dialect CDR sample (with duplicates + junk numbers). */
export function generateSample(count = 1500, days = 7, seed = Date.now() % 100000): RawRecord[] {
  const rnd = mulberry(seed);
  const codes = [...AREA_CODES.keys()].filter((c) => AREA_CODES.get(c)!.country === "US" && !["800", "833", "844", "855", "866", "877", "888"].includes(c));
  const popular = Array.from({ length: 12 }, () => codes[Math.floor(rnd() * codes.length)]);
  const stateAnswer = new Map<string, number>();
  const accounts = ["acct-1001", "acct-1002", "acct-2003", "acct-3004"];
  const pool: string[] = [];
  for (let i = 0; i < 300; i++) {
    const ac = rnd() < 0.6 ? popular[Math.floor(rnd() * popular.length)] : codes[Math.floor(rnd() * codes.length)];
    pool.push(`${ac}${2 + Math.floor(rnd() * 8)}${Math.floor(rnd() * 100).toString().padStart(2, "0")}${Math.floor(rnd() * 10000).toString().padStart(4, "0")}`);
  }
  const now = Date.now();
  const rows: RawRecord[] = [];
  for (let i = 0; i < count; i++) {
    const dst = pool[Math.floor(rnd() * pool.length)];
    const ac = dst.slice(0, 3);
    if (!stateAnswer.has(ac)) stateAnswer.set(ac, 0.15 + rnd() * 0.5);
    const answered = rnd() < stateAnswer.get(ac)!;
    const duration = answered ? Math.round(5 + -Math.log(1 - rnd()) * 90) : 0;
    const t = new Date(now - Math.floor(rnd() * days * 86400000));
    const style = rnd();
    const fmt = style < 0.3 ? `+1 (${dst.slice(0, 3)}) ${dst.slice(3, 6)}-${dst.slice(6)}` : style < 0.5 ? `1${dst}` : style < 0.55 ? `${dst.slice(0, 3)}.${dst.slice(3, 6)}.${dst.slice(6)}` : dst;
    const acct = accounts[Math.floor(rnd() * accounts.length)];
    const bad = rnd() < 0.03;
    const rate = 0.012;
    const xfer = answered ? (rnd() < 0.18 ? "1" : "0") : "0";
    rows.push({
      callid: `smp-${seed}-${i}`,
      date: t.toISOString().replace("T", " ").slice(0, 19),
      duration,
      account_billed_duration: answered ? Math.max(6, Math.ceil(duration / 6) * 6) : 0,
      src: `${codes[Math.floor(rnd() * codes.length)]}5550${Math.floor(rnd() * 10)}${Math.floor(rnd() * 10)}${Math.floor(rnd() * 10)}`,
      dst: bad ? `${dst.slice(0, 6)}` : fmt,
      account_id: acct,
      src_ip: `10.0.${Math.floor(rnd() * 4)}.${Math.floor(rnd() * 250) + 1}`,
      account_jurisdiction: rnd() < 0.8 ? "interstate" : "intrastate",
      account_rate: rate,
      account_cost: Number(((Math.ceil(duration / 6) * 6 / 60) * rate).toFixed(5)),
      disposition: answered ? "ANSWERED" : rnd() < 0.5 ? "NO ANSWER" : "BUSY",
      transferred: xfer,
    });
  }
  // inject ~2% exact duplicates
  const dupes = Math.floor(count * 0.02);
  for (let i = 0; i < dupes; i++) rows.push({ ...rows[Math.floor(rnd() * count)] });
  return rows;
}
