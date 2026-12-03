import { readListFile } from "@/lib/lists";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  const body = readListFile(file);
  if (!body) return Response.json({ error: "not found" }, { status: 404 });
  return new Response(new Uint8Array(body), {
    headers: { "content-type": "text/csv", "content-disposition": `attachment; filename="${file}"` },
  });
}
