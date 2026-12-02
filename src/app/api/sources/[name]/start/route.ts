import { fail, json } from "@/lib/http";
import { startSource } from "@/lib/sources";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ name: string }> }) {
  try {
    const { name } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { kind?: string; config?: Record<string, unknown> };
    const kind = body.kind ?? name;
    return json({ started: await startSource(name, kind, body.config ?? {}) });
  } catch (e) {
    return fail(e);
  }
}
