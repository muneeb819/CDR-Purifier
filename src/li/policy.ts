import { and, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { policyVersions, processingProfiles, providers, scoringModels } from "@/db/schema-li";
import { TEMPLATES } from "./profiles";
import { DEFAULT_THRESHOLDS, DEFAULT_WEIGHTS } from "./quality";

type Profile = typeof processingProfiles.$inferSelect;

/** Immutable snapshot of the profile's current version; decisions reference it (spec §6.3). */
export async function snapshotPolicy(p: Profile, actor: string) {
  const [existing] = await db.select().from(policyVersions).where(and(eq(policyVersions.profileId, p.id), eq(policyVersions.version, p.version)));
  if (existing) return existing;
  const [pv] = await db
    .insert(policyVersions)
    .values({ profileId: p.id, version: p.version, config: p.config, createdBy: actor })
    .onConflictDoNothing()
    .returning();
  return pv ?? (await db.select().from(policyVersions).where(and(eq(policyVersions.profileId, p.id), eq(policyVersions.version, p.version))))[0];
}

const seeded = new Set<string>();

/** First use of an organization: template profiles, provider registry entries and a scoring model. */
export async function ensureOrgSeeds(orgId: string) {
  if (seeded.has(orgId)) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"seed:" + orgId}))`);
    const have = await tx.select({ id: processingProfiles.id }).from(processingProfiles).where(eq(processingProfiles.orgId, orgId)).limit(1);
    if (!have.length) {
      for (const t of TEMPLATES) {
        await tx.insert(processingProfiles).values({ orgId, name: t.name, description: t.description, template: t.key, config: t.config as unknown as Record<string, unknown>, createdBy: "system" });
      }
    }
    const prov = await tx.select({ id: providers.id }).from(providers).where(eq(providers.orgId, orgId)).limit(1);
    if (!prov.length) {
      await tx.insert(providers).values([
        { orgId, adapter: "licensed_lists", name: "Licensed list files", enabled: true, priority: 20, config: { maxAgeDays: 31 } },
        { orgId, adapter: "dncscrub", name: "DNCScrub", enabled: false, priority: 10, config: { rndProduct: "EnhancedRND", timeoutMs: 15000, ratePerMin: 180 } },
        { orgId, adapter: "test_fixture", name: "Test fixture (not real data)", enabled: false, priority: 90, config: { latencyMs: 40 } },
      ]);
    }
    const sm = await tx.select({ id: scoringModels.id }).from(scoringModels).where(or(eq(scoringModels.orgId, orgId), isNull(scoringModels.orgId))).limit(1);
    if (!sm.length) {
      await tx.insert(scoringModels).values({ orgId, version: 1, weights: DEFAULT_WEIGHTS as unknown as Record<string, unknown>, thresholds: DEFAULT_THRESHOLDS as unknown as Record<string, unknown>, createdBy: "system" });
    }
  });
  seeded.add(orgId);
}
