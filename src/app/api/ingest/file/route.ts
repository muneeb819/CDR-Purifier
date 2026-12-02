import { getStatusMap } from "@/lib/status-store";
import { HttpError, fail, json } from "@/lib/http";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, tooLarge } from "@/lib/limits";
import { ingestRecords } from "@/lib/pipeline";
import { parseText, scrubRecords } from "@/lib/scrub";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const url = new URL(req.url);
    if (tooLarge(req)) throw new HttpError(413, `upload over ${MAX_UPLOAD_MB} MB limit`);
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return fail("multipart field 'file' is required");
    if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, `upload over ${MAX_UPLOAD_MB} MB limit`);
    const rows = parseText(await file.text());
    const persist = (form.get("persist") ?? url.searchParams.get("persist") ?? "true") !== "false";
    const dropInvalid = (form.get("drop_invalid") ?? url.searchParams.get("drop_invalid")) === "true";
    const source = `file:${file.name}`;
    if (!persist) {
      const { records, stats } = scrubRecords(rows, { source, dropInvalid, statusMap: await getStatusMap() });
      return json({ persisted: false, stats, records });
    }
    return json({ filename: file.name, ...(await ingestRecords(rows, { source, dropInvalid })) });
  } catch (e) {
    return fail(e);
  }
}
