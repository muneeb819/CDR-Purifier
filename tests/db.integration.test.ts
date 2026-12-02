// Runs against a real PostgreSQL. Set DATABASE_URL to a throwaway database that has migrations applied.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const hasDb = !!process.env.DATABASE_URL;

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
    await mod.pool.end();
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
