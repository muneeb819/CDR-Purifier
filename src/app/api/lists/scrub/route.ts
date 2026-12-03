import { HttpError, fail, json } from "@/lib/http";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, tooLarge } from "@/lib/limits";
import { scrubLeadList } from "@/lib/lists";
import { parseText } from "@/lib/scrub";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const MAX_ROWS = Number(process.env.CDR_MAX_LIST_ROWS ?? 500_000);

/** POST multipart: file=<lead CSV>, min_p_answer=0.05, drop_quarantined=true, list_id=1001 */
export async function POST(req: Request) {
  try {
    if (tooLarge(req)) throw new HttpError(413, `upload over ${MAX_UPLOAD_MB} MB limit`);
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return fail("multipart field 'file' is required");
    if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, `upload over ${MAX_UPLOAD_MB} MB limit`);
    const rows = parseText(await file.text());
    if (!rows.length) return fail("no rows found in file");
    if (rows.length > MAX_ROWS) return fail(`max ${MAX_ROWS} rows per list`);
    const minRaw = form.get("min_p_answer");
    const minPAnswer = minRaw === null || minRaw === "" ? undefined : Number(minRaw);
    if (minPAnswer !== undefined && !(minPAnswer >= 0 && minPAnswer <= 1)) return fail("min_p_answer must be between 0 and 1");
    const listId = String(form.get("list_id") ?? "").trim() || undefined;
    if (listId && !/^\w{1,19}$/.test(listId)) return fail("list_id must be letters/digits");
    const res = await scrubLeadList(rows, {
      minPAnswer,
      dropQuarantined: form.get("drop_quarantined") !== "false",
      listId,
      name: file.name.replace(/\.[^.]+$/, ""),
    });
    await audit(req, "list.scrubbed", { file: file.name, total: res.total, kept: res.kept, removed: res.removed });
    return json(res);
  } catch (e) {
    return fail(e);
  }
}
