// Why uploads looked "not scrubbed": with no DNC source, every lead landed in Review. These cases pin the plain
// readiness answer the upload page now shows before and after a scrub.
import { describe, expect, it } from "vitest";
import { assessScrubReadiness, type ListRow, type ProviderRow } from "@/li/scrub-readiness";

const now = new Date("2026-12-19T12:00:00Z");
const seeded: ProviderRow[] = [
  { adapter: "licensed_lists", enabled: true, hasCredentials: false, maxAgeDays: 31 },
  { adapter: "dncscrub", enabled: false, hasCredentials: false },
];
const fresh = "2026-12-10T00:00:00Z";

describe("scrub readiness", () => {
  it("a new organization (DNCScrub off, no list files) is not ready and says how to fix it", () => {
    const r = assessScrubReadiness(seeded, [], now);
    expect(r.ready).toBe(false);
    expect(r.partial).toBe(false);
    expect(r.checks.every((c) => !c.covered)).toBe(true);
    expect(r.checks[0].problem).toMatch(/DNCScrub is switched off/);
    expect(r.summary).toMatch(/Needs review/);
    expect(r.fix).toMatch(/Providers & lists/);
  });

  it("DNCScrub on with a saved login covers all three checks", () => {
    const r = assessScrubReadiness([{ adapter: "dncscrub", enabled: true, hasCredentials: true }], [], now);
    expect(r.ready).toBe(true);
    expect(r.fix).toBeNull();
    expect(r.checks.map((c) => c.source)).toEqual(["DNCScrub", "DNCScrub", "DNCScrub"]);
  });

  it("DNCScrub switched on without a login is still not ready", () => {
    const r = assessScrubReadiness([{ adapter: "dncscrub", enabled: true, hasCredentials: false }], [], now);
    expect(r.ready).toBe(false);
    expect(r.checks[0].problem).toMatch(/no login saved/);
  });

  it("fresh licensed list files cover their own checks; a missing litigator list makes it partial", () => {
    const lists: ListRow[] = [
      { list: "federal", numbers: 1000, last_added: fresh },
      { list: "state", numbers: 50, last_added: fresh },
    ];
    const r = assessScrubReadiness(seeded, lists, now);
    expect(r.ready).toBe(false);
    expect(r.partial).toBe(true);
    expect(r.checks.find((c) => c.check === "litigator")!.covered).toBe(false);
    expect(r.summary).toMatch(/^Litigator check is not set up/);
  });

  it("a list file older than the age limit does not count", () => {
    const r = assessScrubReadiness(seeded, [{ list: "federal", numbers: 1000, last_added: "2026-10-01T00:00:00Z" }], now);
    expect(r.checks[0].covered).toBe(false);
    expect(r.checks[0].problem).toMatch(/days old \(limit 31 days\)/);
  });

  it("all three fresh list files make it ready", () => {
    const lists: ListRow[] = ["federal", "state", "litigator"].map((list) => ({ list, numbers: 10, last_added: fresh }));
    const r = assessScrubReadiness(seeded, lists, now);
    expect(r.ready).toBe(true);
    expect(r.summary).toBe("Ready to scrub: your list files.");
  });
});
