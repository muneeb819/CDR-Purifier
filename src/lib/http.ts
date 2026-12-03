import { parseText, type RawRecord } from "./scrub";
import { MAX_UPLOAD_MB, tooLarge } from "./limits";

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function fail(e: unknown, status = 400) {
  if (e instanceof HttpError) status = e.status;
  return json({ error: e instanceof Error ? e.message : String(e) }, status);
}

export type Input = { rows: RawRecord[]; options: Record<string, unknown> };

/** Accepts a JSON array, {records:[...]}, {text:"..."}, single record, JSONL, CSV or raw text. */
export async function readInput(req: Request): Promise<Input> {
  if (tooLarge(req)) throw new HttpError(413, `request body over ${MAX_UPLOAD_MB} MB limit`);
  const text = await req.text();
  const ct = req.headers.get("content-type") ?? "";
  let obj: unknown = null;
  if (ct.includes("json") || /^\s*[[{]/.test(text)) {
    try {
      obj = JSON.parse(text);
    } catch {
      obj = null;
    }
  }
  if (obj && !Array.isArray(obj) && typeof obj === "object") {
    const o = obj as Record<string, unknown>;
    if (typeof o.text === "string") return { rows: parseText(o.text), options: o };
    if (Array.isArray(o.records)) return { rows: o.records as RawRecord[], options: o };
  }
  return { rows: parseText(text), options: {} };
}

export function flag(req: Request, options: Record<string, unknown>, key: string, dflt: boolean): boolean {
  const q = new URL(req.url).searchParams.get(key);
  const v = q ?? options[key];
  if (v === undefined || v === null || v === "") return dflt;
  return v === true || v === "true" || v === "1" || v === 1;
}
