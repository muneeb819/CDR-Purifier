import { readReport } from "@/lib/reports";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  const r = readReport(file);
  if (!r) return Response.json({ error: "not found" }, { status: 404 });
  return new Response(new Uint8Array(r.body), {
    headers: {
      "content-type": r.type,
      "content-disposition": r.type === "text/html" ? "inline" : `attachment; filename="${file}"`,
    },
  });
}
