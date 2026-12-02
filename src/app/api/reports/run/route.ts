import { fail, json } from "@/lib/http";
import { runReport } from "@/lib/reports";
import { parseFilters } from "@/lib/stats";

export const dynamic = "force-dynamic";

/** POST /api/reports/run  {"fmt":"json,csv,html,md","filters":{...}} */
export async function POST(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const body = (await req.json().catch(() => ({}))) as { fmt?: string | string[]; filters?: Record<string, unknown> };
    const fmtRaw = body.fmt ?? sp.get("fmt") ?? "json,csv,html,md";
    const fmts = (Array.isArray(fmtRaw) ? fmtRaw : String(fmtRaw).split(",")).map((s) => s.trim().toLowerCase());
    const filters = body.filters ?? parseFilters(sp.get("filters"), sp);
    return json({ files: await runReport(fmts, filters) });
  } catch (e) {
    return fail(e);
  }
}
