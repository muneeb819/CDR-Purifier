// Runs against a real PostgreSQL. Set DATABASE_URL to a throwaway database that has migrations applied.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const hasDb = !!process.env.DATABASE_URL;

afterAll(async () => {
  if (!hasDb) return;
  const { pool } = await import("@/db");
  await pool.query("truncate cdrs, suppression");
  await pool.end();
});

describe.skipIf(!hasDb)("ingest + predict (PostgreSQL)", () => {
  let mod: {
    ingestRecords: typeof import("@/lib/pipeline").ingestRecords;
    predictRecords: typeof import("@/lib/predict").predictRecords;
    pool: typeof import("@/db").pool;
  };

  beforeAll(async () => {
    const [{ ingestRecords }, { predictRecords }, { pool }] = await Promise.all([
      import("@/lib/pipeline"),
      import("@/lib/predict"),
      import("@/db"),
    ]);
    mod = { ingestRecords, predictRecords, pool };
    await pool.query("truncate cdrs");
  });

  afterAll(async () => {
    await mod.pool.query("truncate cdrs");
  });

  it("stores new rows once and reports re-uploads as already stored", async () => {
    const rows = [
      { callid: "t1", phone_number: "2125551234", length_in_sec: "40", call_date: "2026-12-01 10:00:00" },
      { callid: "t2", phone_number: "2125551235", length_in_sec: "0", call_date: "2026-12-01 10:01:00" },
    ];
    const first = await mod.ingestRecords(rows, { source: "test" });
    expect(first.inserted).toBe(2);
    expect(first.reconciliation.balanced).toBe(true);
    const again = await mod.ingestRecords(rows, { source: "test" });
    expect(again.inserted).toBe(0);
    expect(again.duplicates_in_db).toBe(2);
  });

  it("predicts from history and zeroes undialable numbers", async () => {
    const res = await mod.predictRecords([{ phone_number: "2125551234" }, { phone_number: "123" }]);
    const [good, bad] = res.predictions;
    expect(good.api_submittable).toBe(true);
    expect(good.p_answer).toBeGreaterThan(0);
    expect(good.p_answer).toBeLessThanOrEqual(1);
    expect(good.level_used).toBe("number");
    expect(bad.api_submittable).toBe(false);
    expect(bad.p_answer).toBe(0);
    expect(res.batch.history_size).toBe(2);
  });
});

describe.skipIf(!hasDb)("suppression + lead lists (PostgreSQL)", () => {
  it("adds numbers once, finds them, and blocks them in predictions and lists", async () => {
    const { addToList, checkNumbers, removeFromList } = await import("@/lib/suppression");
    const { predictRecords } = await import("@/lib/predict");
    const { scrubLeadList } = await import("@/lib/lists");
    const { pool } = await import("@/db");
    await pool.query("truncate suppression");

    expect(await addToList("litigator", ["3126480111", "3126480112"], "test", "test")).toBe(2);
    expect(await addToList("litigator", ["3126480111"], "test", "test")).toBe(0);
    await addToList("internal", ["3126480111"], null, null);
    const hits = await checkNumbers(["3126480111", "3126480112", "3126480199"]);
    expect(hits.get("3126480111")).toEqual(["internal", "litigator"]);
    expect(hits.has("3126480199")).toBe(false);

    const pred = await predictRecords([{ phone_number: "3126480112" }, { phone_number: "3126480113" }]);
    expect(pred.predictions[0].suppressed).toEqual(["litigator"]);
    expect(pred.predictions[0].api_submittable).toBe(false);
    expect(pred.predictions[1].suppressed).toBeNull();

    const res = await scrubLeadList([
      { phone: "312-648-0112", first_name: "A" },
      { phone: "312-648-0113", first_name: "B" },
      { phone: "(312) 648-0113", first_name: "B dup" },
      { phone: "12", first_name: "C" },
      { phone: "212-555-0100", first_name: "Test" },
    ], { listId: "999", name: "test" });
    expect(res.total).toBe(5);
    expect(res.kept).toBe(1);
    expect(res.removed_by_reason).toEqual({ suppressed: 1, duplicate_in_file: 1, invalid_number: 1, bad_number: 1 });
    const fs = await import("node:fs");
    const { LIST_DIR } = await import("@/lib/lists");
    const kept = fs.readFileSync(`${LIST_DIR}/${res.files.kept}`, "utf8");
    expect(kept.split(/\r?\n/)[0]).toBe("phone_code,phone_number,list_id,first_name,p_answer,p_call_success,p_transfer,confidence");
    expect(kept).toContain("1,3126480113,999,B");

    await removeFromList("litigator");
    expect((await checkNumbers(["3126480112"])).size).toBe(0);
    await pool.query("truncate suppression");
  });

  it("adds DNC dispositions to the internal list on ingest", async () => {
    const { ingestRecords } = await import("@/lib/pipeline");
    const { checkNumbers } = await import("@/lib/suppression");
    const res = await ingestRecords([{ uniqueid: "dnc-1", phone_number: "4155550123", status: "DNC", length_in_sec: "20", call_date: "2026-12-01 10:00:00" }], { source: "test" });
    expect(res.dnc_added).toBe(1);
    expect((await checkNumbers(["4155550123"])).get("4155550123")).toEqual(["internal"]);
  });
});
