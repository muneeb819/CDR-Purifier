import { HttpError, fail, json } from "@/lib/http";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, tooLarge } from "@/lib/limits";
import { addToList, checkNumbers, listCounts, normalizeForLookup, phonesFromText, validListName } from "@/lib/suppression";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/** GET: counts per list. GET ?phone=...: which lists a number is on. */
export async function GET(req: Request) {
  try {
    const phone = new URL(req.url).searchParams.get("phone");
    if (phone) {
      const n = normalizeForLookup(phone);
      if (!n) return fail("not a valid phone number");
      return json({ phone: n, lists: (await checkNumbers([n])).get(n) ?? [] });
    }
    return json({ lists: await listCounts() });
  } catch (e) {
    return fail(e, 500);
  }
}

/**
 * Add numbers to a suppression list.
 *   multipart: file=<DNC / litigator file>, list=federal|state|litigator|internal|<custom>, reason=...
 *   JSON: {"list":"internal","phones":["2125551234"],"reason":"customer request"}
 * Files may be plain lists, CSV, or the FTC "AAA,NNNNNNN" format.
 */
export async function POST(req: Request) {
  try {
    if (tooLarge(req)) throw new HttpError(413, `upload over ${MAX_UPLOAD_MB} MB limit`);
    let list: string, reason: string | null, text: string, source: string;
    if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) return fail("multipart field 'file' is required");
      if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, `upload over ${MAX_UPLOAD_MB} MB limit`);
      list = String(form.get("list") ?? "").trim().toLowerCase();
      reason = String(form.get("reason") ?? "").trim() || null;
      text = await file.text();
      source = `file:${file.name}`;
    } else {
      const b = (await req.json().catch(() => ({}))) as { list?: string; phones?: unknown; reason?: string };
      list = String(b.list ?? "").trim().toLowerCase();
      reason = b.reason?.trim() || null;
      text = Array.isArray(b.phones) ? b.phones.map(String).join("\n") : "";
      source = "api";
    }
    if (!validListName(list)) return fail("list must be 1-40 lowercase letters, digits, - or _ (e.g. internal, federal, litigator)");
    const { phones, skipped } = phonesFromText(text);
    if (!phones.length) return fail("no valid 10-digit US numbers found");
    const added = await addToList(list, phones, reason, source);
    await audit(req, "suppression.added", { list, numbers: phones.length, added, skipped, source });
    return json({ list, numbers: phones.length, added, already_on_list: phones.length - added, skipped_lines: skipped });
  } catch (e) {
    return fail(e);
  }
}
