/** Webhook notifications (spec §14.3, §10.3 job notifications). HMAC-SHA256 over "timestamp.body". */
import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { integrations } from "@/db/schema-li";
import { decrypt } from "./secrets";

export async function notify(orgId: string, event: string, payload: Record<string, unknown>) {
  try {
    const hooks = await db.select().from(integrations).where(and(eq(integrations.orgId, orgId), eq(integrations.kind, "webhook"), eq(integrations.enabled, true)));
    for (const h of hooks) {
      const events = (h.config.events as string[] | undefined) ?? ["job.completed", "export.completed"];
      if (!events.includes(event)) continue;
      const body = JSON.stringify({ event, at: new Date().toISOString(), data: payload });
      const ts = Math.floor(Date.now() / 1000).toString();
      let secret = "";
      try {
        secret = decrypt(h.secretEnc).secret ?? "";
      } catch {
        /* unsigned */
      }
      const headers: Record<string, string> = { "content-type": "application/json", "x-mma-event": event, "x-mma-timestamp": ts };
      if (secret) headers["x-mma-signature"] = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
      let status = "ok";
      for (let i = 0; i < 3; i++) {
        try {
          const r = await fetch(String(h.config.url), { method: "POST", headers, body, signal: AbortSignal.timeout(10_000) });
          status = `HTTP ${r.status}`;
          if (r.ok) break;
        } catch (e) {
          status = (e as Error).message;
        }
        await new Promise((r) => setTimeout(r, 1000 * 4 ** i));
      }
      await db.update(integrations).set({ lastStatus: `${event}: ${status}`, lastAt: new Date() }).where(eq(integrations.id, h.id));
    }
  } catch (e) {
    console.error("[notify]", (e as Error).message);
  }
}
