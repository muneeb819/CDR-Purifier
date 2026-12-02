import { fail, json } from "@/lib/http";
import { parseFilters, topN } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ dim: string }> }) {
  try {
    const { dim } = await ctx.params;
    const sp = new URL(req.url).searchParams;
    return json({ dimension: dim, rows: await topN(dim, parseFilters(sp.get("filters"), sp), Number(sp.get("n") ?? 20)) });
  } catch (e) {
    return fail(e);
  }
}
