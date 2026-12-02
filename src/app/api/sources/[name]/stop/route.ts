import { fail, json } from "@/lib/http";
import { stopSource } from "@/lib/sources";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ name: string }> }) {
  try {
    const { name } = await ctx.params;
    return json({ stopped: await stopSource(name), name });
  } catch (e) {
    return fail(e);
  }
}
