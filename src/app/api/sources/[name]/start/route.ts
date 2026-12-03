import { fail, json } from "@/lib/http";
import { startSource } from "@/lib/sources";
import { audit } from "@/lib/audit";
import { redactConfig } from "@/lib/source-guard";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ name: string }> }) {
  try {
    const { name } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { kind?: string; config?: Record<string, unknown> };
    const kind = body.kind ?? name;
    const config = body.config ?? {};
    const started = await startSource(name, kind, config);
    await audit(req, "source.started", { name, kind, config: redactConfig(config) });
    return json({ started });
  } catch (e) {
    return fail(e);
  }
}
