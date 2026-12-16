import { db } from "@/db";
import { auditEvents } from "@/db/schema-li";
import type { Ctx } from "./context";

type Ev = {
  type: string;
  entityType?: string;
  entityId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
};

/** Spec §18. Sensitive payloads are referenced, not copied: callers pass ids and masked values only. */
export async function record(ctx: Pick<Ctx, "orgId" | "actor" | "actorKind" | "correlationId" | "ip">, ev: Ev) {
  try {
    await db.insert(auditEvents).values({
      orgId: ctx.orgId || null,
      actor: ctx.actor,
      actorKind: ctx.actorKind,
      eventType: ev.type,
      entityType: ev.entityType,
      entityId: ev.entityId ?? null,
      correlationId: ctx.correlationId,
      before: ev.before ?? null,
      after: ev.after ?? null,
      reason: ev.reason ?? null,
      ip: ctx.ip,
    });
  } catch (e) {
    console.error("[audit] write failed", ev.type, (e as Error).message);
  }
}

/** (212) 555-1234 -> ***-***-1234 for logs and audit payloads. */
export function maskPhone(p: string | null | undefined): string | null {
  if (!p) return null;
  const d = p.replace(/\D/g, "");
  return d.length >= 4 ? `***-***-${d.slice(-4)}` : "***";
}
