import { eq } from "drizzle-orm";
import { db } from "@/db";
import { dispositions } from "@/db/schema";
import { audit } from "@/lib/audit";
import { invalidateStatusMap } from "@/lib/status-store";
import { DEFAULT_STATUS_MAP, type StatusCategory } from "@/lib/vicidial";

export const dynamic = "force-dynamic";

const CATEGORIES: StatusCategory[] = ["human", "machine", "noanswer", "dropped", "bad", "notdialed"];

/** Built-in Vicidial statuses plus your custom ones. */
export async function GET() {
  const custom = await db.select().from(dispositions);
  return Response.json({ categories: CATEGORIES, builtin: DEFAULT_STATUS_MAP, custom });
}

/** Add or change a custom status: {code, category, transfer?, sale?, dnc?, label?}. {code, delete:true} removes it. */
export async function PUT(req: Request) {
  const b = (await req.json().catch(() => ({}))) as {
    code?: string; category?: string; transfer?: boolean; sale?: boolean; dnc?: boolean; label?: string; delete?: boolean;
  };
  const code = String(b.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9_]{1,10}$/.test(code)) return Response.json({ error: "code must be 1-10 letters/digits" }, { status: 400 });
  if (b.delete) {
    await db.delete(dispositions).where(eq(dispositions.code, code));
  } else {
    if (!CATEGORIES.includes(b.category as StatusCategory))
      return Response.json({ error: `category must be one of ${CATEGORIES.join(", ")}` }, { status: 400 });
    const row = { code, category: b.category!, transfer: !!b.transfer, sale: !!b.sale, dnc: !!b.dnc, label: b.label ?? null };
    await db.insert(dispositions).values(row).onConflictDoUpdate({ target: dispositions.code, set: row });
  }
  invalidateStatusMap();
  await audit(req, b.delete ? "disposition.deleted" : "disposition.saved", { ...b, code });
  return Response.json({ ok: true });
}
