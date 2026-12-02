import { fail, json } from "@/lib/http";
import { removeFromList, validListName } from "@/lib/suppression";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/** DELETE /api/suppression/{list}?confirm=DELETE[&phone=...] — admin only. */
export async function DELETE(req: Request, ctx: { params: Promise<{ list: string }> }) {
  try {
    const { list } = await ctx.params;
    if (!validListName(list)) return fail("bad list name");
    const u = new URL(req.url);
    const phones = u.searchParams.getAll("phone").map((p) => p.replace(/\D/g, "").slice(-10)).filter((p) => p.length === 10);
    if (!phones.length && u.searchParams.get("confirm") !== "DELETE") return fail("add ?confirm=DELETE to remove the whole list");
    const removed = await removeFromList(list, phones.length ? phones : undefined);
    await audit(req, "suppression.removed", { list, phones: phones.length ? phones : "(all)", removed });
    return json({ list, removed });
  } catch (e) {
    return fail(e);
  }
}
