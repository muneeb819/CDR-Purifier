import { describe, expect, it } from "vitest";
import { applyRepeatDial, QUARANTINE_THRESHOLD, scoreCdr, type QualityInput } from "@/lib/quality";

const base: QualityInput = {
  dstNumber: "2125551234",
  dstPatternOk: true,
  dstValid: true,
  srcNumber: "3125550000",
  ts: new Date("2026-12-01T10:00:00Z"),
  duration: 30,
  answered: true,
  disposition: "ANSWERED",
  stateCode: "NY",
  numberType: "fixed_line_or_mobile",
};

describe("scoreCdr", () => {
  it("scores a clean record 100 with no flags", () => {
    expect(scoreCdr(base)).toEqual({ quality: 100, flags: [], quarantined: false });
  });

  it("quarantines a missing destination", () => {
    const q = scoreCdr({ ...base, dstNumber: null });
    expect(q.flags).toContain("missing_dst");
    expect(q.quarantined).toBe(true);
  });

  it("flags service codes and premium-rate numbers", () => {
    expect(scoreCdr({ ...base, dstNumber: "9115551234" }).flags).toContain("service_code");
    expect(scoreCdr({ ...base, dstNumber: "9005551234" }).flags).toContain("premium_rate");
  });

  it("flags answered calls with zero duration and future timestamps", () => {
    expect(scoreCdr({ ...base, duration: 0 }).flags).toContain("answered_zero_duration");
    expect(scoreCdr({ ...base, ts: new Date(Date.now() + 3 * 86400000) }).flags).toContain("future_ts");
  });
});

describe("applyRepeatDial", () => {
  it("only penalises above the repeat limit, and only once", () => {
    const q = { quality: 100, flags: [], quarantined: false };
    expect(applyRepeatDial(q, 5)).toBe(q);
    const hit = applyRepeatDial(q, 6);
    expect(hit.flags).toEqual(["repeat_dial"]);
    expect(hit.quality).toBe(85);
    expect(applyRepeatDial(hit, 10)).toBe(hit);
    expect(hit.quarantined).toBe(hit.quality < QUARANTINE_THRESHOLD);
  });
});
