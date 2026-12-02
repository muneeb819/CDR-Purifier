import { fail, json } from "@/lib/http";
import { ingestRecords } from "@/lib/pipeline";
import { parseText, scrubRecords } from "@/lib/scrub";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const url = new URL(req.url);
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return fail("multipart field 'file' is required");
    const rows = parseText(await file.text());
    const persist = (form.get("persist") ?? url.searchParams.get("persist") ?? "true") !== "false";
    const dropInvalid = (form.get("drop_invalid") ?? url.searchParams.get("drop_invalid")) === "true";
    const source = `file:${file.name}`;
    if (!persist) {
      const { records, stats } = scrubRecords(rows, { source, dropInvalid });
      return json({ persisted: false, stats, records });
    }
    return json({ filename: file.name, ...(await ingestRecords(rows, { source, dropInvalid })) });
  } catch (e) {
    return fail(e);
  }
}
