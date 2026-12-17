// Regression tests for PR #2 review findings: nested PII masking, AI-voice consent, project ownership.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDefaults } from "@/li/profiles";

describe("AI-voice profiles always check AI consent", () => {
  it("forces ai_automated on for ai_prerecorded even when saved as off", () => {
    const p = withDefaults({ contactMode: "ai_prerecorded", checks: { ai_automated: "off" } as never });
    expect(p.checks.ai_automated).toBe("required");
  });
  it("leaves live-agent profiles alone", () => {
    const p = withDefaults({ contactMode: "live_agent", checks: { ai_automated: "off" } as never });
    expect(p.checks.ai_automated).toBe("off");
  });
});

const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)("nested PII redaction and project ownership", () => {
  let m: any;
  beforeAll(async () => {
    process.env.MMA_ENCRYPTION_KEY ??= "test-encryption-key-0123456789";
    const [leads, importer, { db, pool }, schema, context, policy, { sql }] = await Promise.all([
      import("@/li/api/leads"), import("@/li/importer"), import("@/db"), import("@/db/schema-li"), import("@/li/context"), import("@/li/policy"), import("drizzle-orm"),
    ]);
    m = { leads, importer, db, pool, schema, context, policy, sql };
  });
  afterAll(async () => { await m?.pool?.end?.(); });

  it("masks phones and emails inside nested data but keeps ids and dates", () => {
    const id = "12345678-1234-1234-1234-123456789abc";
    const out = m.leads.redactDeep({
      id, leadId: id, checkedAt: "2026-12-17T19:33:04Z",
      explanation: "Number +1 (415) 555-0134 is on the list; contact jane.doe@example.com",
      details: { e164: "+14155550134", nested: [{ phone: "4155550134" }] },
    }) as any;
    expect(out.id).toBe(id);
    expect(out.leadId).toBe(id);
    expect(out.checkedAt).toBe("2026-12-17T19:33:04Z");
    expect(out.explanation).not.toContain("555-0134");
    expect(out.explanation).not.toContain("jane.doe@");
    expect(out.details.e164).not.toBe("+14155550134");
    expect(out.details.nested[0].phone).not.toBe("4155550134");
  });

  it("rejects a project from another organization", async () => {
    const { db, schema, context, importer } = m;
    const [a] = await db.insert(schema.organizations).values({ name: `Org A ${Date.now()}` }).returning();
    const [b] = await db.insert(schema.organizations).values({ name: `Org B ${Date.now()}` }).returning();
    await m.policy.ensureOrgSeeds(a.id);
    const [projB] = await db.insert(schema.projects).values({ orgId: b.id, name: "B project" }).returning();
    const ctxA = { ...context.systemCtx(a.id), actor: "test@mma", actorKind: "user", orgName: a.name };
    await expect(importer.assertProject(ctxA, projB.id)).rejects.toThrow();
    const [prof] = await db.select().from(schema.processingProfiles).where(m.sql`org_id = ${a.id}`).limit(1);
    await expect(importer.createJob(ctxA, { projectId: projB.id, profileId: prof.id, name: "x", source: "test" })).rejects.toThrow();
  });
});
