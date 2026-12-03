import { describe, expect, it } from "vitest";
import { deriveAnswered, normalizePhone, parseText, scrubRecords } from "@/lib/scrub";

describe("normalizePhone", () => {
  it("normalises formatted US numbers to 10 digits with state", () => {
    const p = normalizePhone("(713) 555-0199");
    expect(p.number).toBe("7135550199");
    expect(p.areaCode).toBe("713");
    expect(p.stateCode).toBe("TX");
  });

  it("strips a leading +1 / 1", () => {
    expect(normalizePhone("+1 212-555-1234").number).toBe("2125551234");
    expect(normalizePhone("12125551234").number).toBe("2125551234");
  });

  it("marks short and foreign numbers as not valid", () => {
    expect(normalizePhone("123").valid).toBe(false);
    expect(normalizePhone("+44 20 7946 0958").valid).toBe(false);
  });
});

describe("parseText", () => {
  it("parses CSV with a header", () => {
    const rows = parseText("phone_number,length_in_sec\n2145550123,30\n2145550124,0");
    expect(rows).toHaveLength(2);
    expect(rows[0].phone_number).toBe("2145550123");
  });

  it("parses a JSON array, a wrapped object and JSONL", () => {
    expect(parseText('[{"a":1},{"a":2}]')).toHaveLength(2);
    expect(parseText('{"records":[{"a":1}]}')).toHaveLength(1);
    expect(parseText('{"a":1}\n{"a":2}\n{"a":3}')).toHaveLength(3);
  });

  it("strips a UTF-8 BOM and handles empty input", () => {
    expect(parseText("﻿phone\n2145550123")).toHaveLength(1);
    expect(parseText("   ")).toEqual([]);
  });
});

describe("deriveAnswered", () => {
  it("uses duration when no disposition is given", () => {
    expect(deriveAnswered(5, undefined, null)).toBe(true);
    expect(deriveAnswered(0, undefined, null)).toBe(false);
  });

  it("lets an explicit no-answer disposition win over duration", () => {
    expect(deriveAnswered(20, undefined, "NO ANSWER")).toBe(false);
    expect(deriveAnswered(20, undefined, "BUSY")).toBe(false);
  });
});

describe("scrubRecords", () => {
  it("accounts for every input row exactly once", () => {
    const rows = [
      { callid: "a", phone_number: "2125551234", length_in_sec: "30" },
      { callid: "a", phone_number: "2125551234", length_in_sec: "30" }, // in-batch dup
      { callid: "b", phone_number: "123", length_in_sec: "0" }, // invalid
      { nothing_mappable: "x" }, // unmapped
    ];
    const { records, stats } = scrubRecords(rows, { dropInvalid: true });
    expect(stats.received).toBe(4);
    expect(stats.duplicates_removed).toBe(1);
    expect(stats.invalid_dropped).toBe(1);
    expect(stats.scrubbed_out).toBe(1);
    expect(records).toHaveLength(1);
    expect(stats.scrubbed + stats.duplicates_removed + stats.invalid_dropped + stats.scrubbed_out).toBe(stats.received);
  });

  it("dedupes by row hash when no call id is present", () => {
    const row = { phone_number: "2125551234", length_in_sec: "30", call_date: "2026-12-01 10:00:00" };
    const { records } = scrubRecords([row, { ...row }]);
    expect(records).toHaveLength(1);
    expect(records[0].dedupeKey.startsWith("h:")).toBe(true);
  });

  it("keeps the original row in raw", () => {
    const row = { phone_number: "2125551234", custom_field: "keep me" };
    expect(scrubRecords([row]).records[0].raw).toEqual(row);
  });
});
