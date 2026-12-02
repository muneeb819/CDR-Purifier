import { fail, json } from "@/lib/http";
import { breakdown, parseFilters } from "@/lib/stats";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ dim: string }> }) {
  try {
    const { dim } = await ctx.params;
    const sp = new URL(req.url).searchParams;
    const limit = Math.min(5000, Number(sp.get("limit") ?? 200));
    return json({ dimension: dim, rows: await breakdown(dim, parseFilters(sp.get("filters"), sp), limit) });
  } catch (e) {
    return fail(e);
  }
}
