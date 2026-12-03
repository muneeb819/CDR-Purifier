import { db } from "@/db";
import { auditLog } from "@/db/schema";
import { actorOf, clientIp } from "./auth";

/** Record who did what. Never throws: an audit failure must not break the action. */
export async function audit(req: Request | null, action: string, detail: Record<string, unknown> = {}, actor?: string) {
  try {
    await db.insert(auditLog).values({
      action,
      detail,
      actor: actor ?? (req ? actorOf(req) : "system"),
      ip: req ? clientIp(req) : null,
    });
  } catch (e) {
    console.error("[audit] failed to write", action, e);
  }
}
