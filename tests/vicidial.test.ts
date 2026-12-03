import { describe, expect, it } from "vitest";
import { scrubRecords } from "@/lib/scrub";
import { lookupStatus, mergeStatusMap, DEFAULT_STATUS_MAP } from "@/lib/vicidial";

const csvRow = (status: string, len: string, user = "agent7") => ({
  call_date: "2026-12-01 10:00:00", phone_number: "2145550123", status, length_in_sec: len,
  campaign_id: "CAMP1", user, lead_id: "77", list_id: "1001", uniqueid: `u-${status}-${len}`,
});

const one = (row: Record<string, unknown>) => scrubRecords([row]).records[0];

describe("Vicidial statuses", () => {
  it("counts XFER as an answered transfer", () => {
    const r = one(csvRow("XFER", "45"));
    expect(r.answered).toBe(true);
    expect(r.transferred).toBe(true);
    expect(r.success).toBe(true);
  });

  it("labels non-transfer statuses as not transferred so transfer prediction can learn", () => {
    expect(one(csvRow("NA", "0")).transferred).toBe(false);
    expect(one(csvRow("SALE", "120")).transferred).toBe(false);
  });

  it("treats DNC with talk time as human contact", () => {
    const r = one(csvRow("DNC", "30"));
    expect(r.answered).toBe(true);
    expect(r.statusCategory).toBe("human");
  });

  it("does not count machines, busy or drops as contacts", () => {
    expect(one(csvRow("AA", "25")).success).toBe(false);
    expect(one(csvRow("AA", "25")).outcome).toBe("machine");
    expect(one(csvRow("B", "0")).outcome).toBe("busy");
    const drop = one(csvRow("DROP", "5"));
    expect(drop.answered).toBe(true);
    expect(drop.success).toBe(false);
  });

  it("does not flag a long answering-machine message as a data problem", () => {
    expect(one(csvRow("AM", "75")).flags).not.toContain("noanswer_with_duration");
  });

  it("keeps campaign, agent, list and lead separately; ignores system users", () => {
    const r = one(csvRow("SALE", "60"));
    expect(r.campaign).toBe("CAMP1");
    expect(r.account).toBe("CAMP1");
    expect(r.agent).toBe("agent7");
    expect(r.listId).toBe("1001");
    expect(r.leadId).toBe("77");
    expect(one(csvRow("NA", "0", "VDAD")).agent).toBeNull();
  });

  it("applies custom statuses", () => {
    const map = mergeStatusMap({ HOTXF: { category: "human", transfer: true } });
    expect(lookupStatus(map, "hotxf")?.transfer).toBe(true);
    const r = scrubRecords([csvRow("HOTXF", "50")], { statusMap: map }).records[0];
    expect(r.transferred).toBe(true);
    expect(lookupStatus(DEFAULT_STATUS_MAP, "HOTXF")).toBeNull();
  });

  it("leaves non-Vicidial dispositions to the generic rules", () => {
    const r = one({ dst: "2145550123", disposition: "ANSWERED", billsec: "30" });
    expect(r.statusCategory).toBeNull();
    expect(r.answered).toBe(true);
    expect(r.transferred).toBeNull();
  });
});
