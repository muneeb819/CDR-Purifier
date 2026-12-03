import { fail, json } from "@/lib/http";
import { stopSource } from "@/lib/sources";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ name: string }> }) {
  try {
    const { name } = await ctx.params;
    const stopped = await stopSource(name);
    await audit(req, "source.stopped", { name });
    return json({ stopped, name });
  } catch (e) {
    return fail(e);
  }
}
