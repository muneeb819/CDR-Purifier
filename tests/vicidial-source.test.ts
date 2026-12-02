import { describe, expect, it } from "vitest";
import { parseTables, pullBatch, startCursor, type Query } from "@/lib/vicidial-source";
import { scrubRecords } from "@/lib/scrub";

const fakeDb = (rows: Record<string, unknown>[]) => {
  const calls: { sql: string; params: unknown[] }[] = [];
  const query: Query = async (sql, params) => {
    calls.push({ sql, params });
    const [d, , u] = params as string[];
    return rows
      .filter((r) => String(r.call_date) > d || (r.call_date === d && String(r.uniqueid) > u))
      .slice(0, Number(sql.match(/LIMIT (\d+)/)![1]));
  };
  return { query, calls };
};

const rows = [
  { uniqueid: "1701.1", lead_id: 11, list_id: 1001, campaign_id: "CAMP1", call_date: "2026-12-01 09:00:00", length_in_sec: 0, status: "NA", phone_code: "1", phone_number: "2146480101", user: "VDAD", term_reason: "NONE", alt_dial: "MAIN" },
  { uniqueid: "1701.2", lead_id: 12, list_id: 1001, campaign_id: "CAMP1", call_date: "2026-12-01 09:00:00", length_in_sec: 95, status: "XFER", phone_code: "1", phone_number: "2146480102", user: "agent7", term_reason: "AGENT", alt_dial: "MAIN" },
  { uniqueid: "1702.1", lead_id: 13, list_id: 1002, campaign_id: "CAMP2", call_date: "2026-12-01 09:05:00", length_in_sec: 30, status: "SALE", phone_code: "1", phone_number: "2146480103", user: "agent2", term_reason: "CALLER", alt_dial: "MAIN" },
];

describe("Vicidial MySQL pull", () => {
  it("reads in order, resumes from the cursor and never re-reads", async () => {
    const { query, calls } = fakeDb(rows);
    const first = await pullBatch(query, "outbound", { call_date: "2026-11-30 00:00:00", uniqueid: "" }, 2);
    expect(first.records.map((r) => r.callid)).toEqual(["vl-1701.1", "vl-1701.2"]);
    expect(first.full).toBe(true);
    expect(calls[0].sql).toContain("FROM vicidial_log");
    const second = await pullBatch(query, "outbound", first.next, 2);
    expect(second.records.map((r) => r.callid)).toEqual(["vl-1702.1"]);
    expect(second.full).toBe(false);
    const third = await pullBatch(query, "outbound", second.next, 2);
    expect(third.records).toEqual([]);
    expect(third.next).toEqual(second.next);
  });

  it("produces records the scrubber maps correctly", async () => {
    const { query } = fakeDb(rows);
    const { records } = await pullBatch(query, "outbound", { call_date: "2026-01-01 00:00:00", uniqueid: "" }, 10);
    const out = scrubRecords(records).records;
    const xfer = out.find((r) => r.callid === "vl-1701.2")!;
    expect(xfer.transferred).toBe(true);
    expect(xfer.campaign).toBe("CAMP1");
    expect(xfer.agent).toBe("agent7");
    expect(xfer.listId).toBe("1001");
    expect(xfer.direction).toBe("outbound");
    expect(out.find((r) => r.callid === "vl-1701.1")!.agent).toBeNull();
  });

  it("uses the closer log for inbound and parses options", async () => {
    const { query, calls } = fakeDb([]);
    await pullBatch(query, "inbound", { call_date: "2026-01-01 00:00:00", uniqueid: "" }, 5);
    expect(calls[0].sql).toContain("FROM vicidial_closer_log");
    expect(parseTables("inbound, outbound")).toEqual(["inbound", "outbound"]);
    expect(parseTables("bogus")).toEqual(["outbound"]);
    expect(startCursor({ start_from: "2026-11-01" })).toEqual({ call_date: "2026-11-01 00:00:00", uniqueid: "" });
  });
});
