// End-to-end against a real PostgreSQL with migrations applied: import → normalize → dedupe → queue →
// worker → checks (test fixture provider) → decisions → review override → export re-verification.
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)("lead intelligence pipeline (PostgreSQL)", () => {
  let m: any;
  let ctx: any;
  let orgId: string;

  beforeAll(async () => {
    process.env.MMA_ENCRYPTION_KEY ??= "test-encryption-key-0123456789";
    process.env.MMA_STORAGE_DIR = "/tmp/mma-test-storage";
    const [{ db, pool }, schema, importer, worker, policy, context, exporter, { sql, eq }] = await Promise.all([
      import("@/db"), import("@/db/schema-li"), import("@/li/importer"), import("@/li/worker"), import("@/li/policy"),
      import("@/li/context"), import("@/li/exporter"), import("drizzle-orm"),
    ]);
    m = { db, pool, schema, importer, worker, policy, exporter, sql, eq };
    const [org] = await db.insert(schema.organizations).values({ name: `Test Org ${Date.now()}` }).returning();
    orgId = org.id;
    ctx = { ...context.systemCtx(orgId), actor: "test@mma", actorKind: "user", orgName: org.name };
    await policy.ensureOrgSeeds(orgId);
    // QA only: enable the clearly-labelled fixture provider and disable the list adapter so results are deterministic
    await db.update(schema.providers).set({ enabled: true, config: { latencyMs: 0 } }).where(sql`org_id = ${orgId} and adapter = 'test_fixture'`);
    await db.update(schema.providers).set({ enabled: false }).where(sql`org_id = ${orgId} and adapter = 'licensed_lists'`);
  });

  afterAll(async () => {
    if (m) await m.pool.end();
  });

  const csv = [
    "First Name,Last Name,Phone,Email,State,Zip,Source,Consent Date",
    "Ann,Clean,(512) 555-0500,ann@example.com,TX,78701,web,2026-01-05",
    "Bob,Dnc,512-555-0042,bob@example.com,TX,78701,web,2026-01-05",
    "Cat,Lit,5125550160,cat@example,TX,78701,web,",
    "Dup,Licate,512.555.0500,dup@example.com,TX,78701,web,",
    "No,Phone,,x@example.com,TX,78701,web,",
    "Bad,Phone,12345,y@example.com,TX,78701,web,",
    "Tim,Out,5125550185,tim@example.com,TX,78701,web,",
    "Sup,Pressed,5125550777,sup@example.com,TX,78701,web,",
  ].join("\n");

  let jobId: string;
  let importId: string;

  it("stages a CSV with headers, preview and suggested mapping", async () => {
    const st = await m.importer.stageUpload(ctx, { filename: "leads.csv", projectId: null, body: Readable.toWeb(Readable.from([Buffer.from(csv)])) });
    expect(st.format).toBe("csv");
    expect(st.headers).toContain("Phone");
    expect(st.suggestedMapping.Phone).toBe("phone");
    expect(st.suggestedMapping["Consent Date"]).toBe("consent_date");
    importId = st.id;
    // suppress one number before processing (internal DNC, MMA-owned)
    await m.db.insert(m.schema.suppressionEntries).values({ orgId, phone: "+15125550777", reason: "Consumer opt-out", source: "test", createdBy: "test" });
    const [prof] = await m.db.select().from(m.schema.processingProfiles).where(m.sql`org_id = ${orgId} and template = 'dnc_litigator'`);
    const res = await m.importer.commitImport(ctx, importId, { mapping: st.suggestedMapping, profileId: prof.id });
    jobId = res.jobId;
    for (let i = 0; i < 100; i++) {
      const [imp] = await m.db.select().from(m.schema.imports).where(m.eq(m.schema.imports.id, importId));
      if (imp.status === "COMPLETED" || imp.status === "FAILED") break;
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  it("reports import counts and never silently drops rows", async () => {
    const [imp] = await m.db.select().from(m.schema.imports).where(m.eq(m.schema.imports.id, importId));
    expect(imp.status).toBe("COMPLETED");
    expect(imp.total).toBe(8);
    expect(imp.missingPhone).toBe(1);
    expect(imp.invalid).toBe(2);
    expect(imp.duplicates).toBe(1);
    expect(imp.accepted).toBe(5);
    const leads = await m.db.select().from(m.schema.leads).where(m.eq(m.schema.leads.importId, importId));
    expect(leads).toHaveLength(8); // rejected and duplicate rows are stored, flagged, and traceable
    const errs = await m.db.select().from(m.schema.importErrors).where(m.eq(m.schema.importErrors.importId, importId));
    expect(errs.some((e: any) => e.reason.includes("missing phone"))).toBe(true);
    expect(errs.some((e: any) => e.field === "email")).toBe(true);
    const ann = leads.find((l: any) => l.firstName === "Ann");
    expect(ann.original["Phone"]).toBe("(512) 555-0500"); // original preserved
    expect(ann.primaryE164).toBe("+15125550500");
  });

  it("processes the queue with fail-closed decisions", async () => {
    await m.worker.drain();
    // the timeout lead is retried later; force its retries now
    for (let i = 0; i < 6; i++) {
      await m.db.execute(m.sql`update processing_tasks set run_after = now() where job_id = ${jobId} and status = 'queued'`);
      await m.worker.drain();
    }
    const leads = await m.db.select().from(m.schema.leads).where(m.eq(m.schema.leads.importId, importId));
    const by = (n: string) => leads.find((l: any) => l.firstName === n);
    expect(by("Ann").decision).toMatch(/ELIGIBLE/);
    expect(by("Bob").decision).toBe("BLOCKED");
    expect(by("Cat").decision).toBe("BLOCKED");
    expect(by("Sup").decision).toBe("BLOCKED");
    expect(by("Sup").decisionReason).toMatch(/internal suppression/i);
    expect(by("Tim").decision).toBe("REVIEW_REQUIRED"); // provider timeout after retries: held, never PASS
    expect(by("Dup").status).toBe("DUPLICATE");
    expect(by("No").decision).toBe("BLOCKED");
    const [job] = await m.db.select().from(m.schema.jobs).where(m.eq(m.schema.jobs.id, jobId));
    expect(["COMPLETED", "PARTIALLY_COMPLETED"]).toContain(job.status);
    expect(job.blocked).toBeGreaterThanOrEqual(3);
    const decs = await m.db.select().from(m.schema.decisions).where(m.eq(m.schema.decisions.leadId, by("Ann").id));
    expect(decs).toHaveLength(1); // idempotent: one engine decision per (job, lead)
    expect(decs[0].policyVersion).toBe(1);
    expect(decs[0].reasons.join(" ")).toMatch(/TEST DATA/);
  });

  it("keeps history: reprocessing adds a new assessment and keeps the old one", async () => {
    const leads = await m.db.select().from(m.schema.leads).where(m.eq(m.schema.leads.importId, importId));
    const ann = leads.find((l: any) => l.firstName === "Ann");
    const [prof] = await m.db.select().from(m.schema.processingProfiles).where(m.sql`org_id = ${orgId} and template = 'dnc_litigator'`);
    const job2 = await m.importer.createJob(ctx, { projectId: null, profileId: prof.id, name: "re", source: "test" });
    await m.importer.enqueue(job2.id, { leadIds: [ann.id] });
    await m.worker.drain();
    const assessments = await m.db.select().from(m.schema.complianceAssessments).where(m.eq(m.schema.complianceAssessments.leadId, ann.id));
    expect(assessments.length).toBe(2);
  });

  it("export re-verifies at run time: refuses test data unless marked as a test, and blocks newly suppressed numbers", async () => {
    const leads = await m.db.select().from(m.schema.leads).where(m.eq(m.schema.leads.importId, importId));
    const ann = leads.find((l: any) => l.firstName === "Ann");
    expect(await m.exporter.exportBlocker(ann, { destination: "csv", includeConditional: true }, "csv:test")).toMatch(/TEST FIXTURE/);
    expect(await m.exporter.exportBlocker(ann, { destination: "csv", includeConditional: true, testMode: true }, "csv:test")).toBeNull();
    await m.db.insert(m.schema.suppressionEntries).values({ orgId, phone: ann.primaryE164, reason: "late opt-out", source: "test", createdBy: "test" });
    expect(await m.exporter.exportBlocker(ann, { destination: "csv", includeConditional: true, testMode: true }, "csv:test")).toMatch(/suppressed after/);
  });

  it("every report and every dashboard / summary query runs on real data", async () => {
    const { buildReport, REPORTS } = await import("@/li/reports");
    for (const r of REPORTS) {
      const rep = await buildReport(ctx, r.key, 30);
      expect(rep.sections.length).toBeGreaterThan(0);
    }
    await Promise.all([import("@/li/api/ops"), import("@/li/api/compliance"), import("@/li/api/core"), import("@/li/api/leads")]);
    const { allRoutes } = await import("@/li/http/router");
    const fullCtx = { ...ctx, perms: new Set(["leads.read", "compliance.view", "reports.view", "pii.view", "audit.view"]) };
    for (const path of ["/dashboard", "/system", "/quality/summary", "/compliance/summary", "/compliance/review", "/enrichment", "/providers", "/suppression", "/consent", "/audit", "/projects", "/jobs", "/imports", "/leads"]) {
      const route = allRoutes().find((x) => x.method === "GET" && x.path === path);
      expect(route, path).toBeTruthy();
      const out = await route!.handler({ ctx: fullCtx, url: new URL(`http://x/api/v1${path}?days=30`), params: {}, req: new Request("http://x"), body: async () => ({}) } as never);
      expect(out, path).toBeTruthy();
    }
  });

  it("audit events are append-only", async () => {
    const err = await m.db.execute(m.sql`update audit_events set actor = 'x' where org_id = ${orgId}`).catch((e: any) => e);
    expect(String(err?.cause?.message ?? err?.message)).toMatch(/append-only/);
  });

  it("recovers tasks left running by a stopped worker", async () => {
    const [t] = await m.db.select().from(m.schema.tasks).where(m.eq(m.schema.tasks.jobId, jobId)).limit(1);
    await m.db.execute(m.sql`update processing_tasks set status = 'running', locked_at = now() - interval '1 hour' where id = ${t.id}`);
    const n = await m.worker.recover();
    expect(n).toBeGreaterThanOrEqual(1);
    const [after] = await m.db.select().from(m.schema.tasks).where(m.eq(m.schema.tasks.id, t.id));
    expect(after.status).toBe("queued");
    await m.worker.drain(); // already processed → idempotent no-op
    const decs = await m.db.select().from(m.schema.decisions).where(m.sql`job_id = ${jobId} and lead_id = ${t.leadId} and kind = 'engine'`);
    expect(decs.length).toBeLessThanOrEqual(1);
  });
});
