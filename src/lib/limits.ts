export const MAX_UPLOAD_MB = Math.max(1, Number(process.env.CDR_MAX_UPLOAD_MB ?? 50));
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

/** Reject a request whose declared body is over the upload limit. */
export function tooLarge(req: Request): boolean {
  const n = Number(req.headers.get("content-length") ?? 0);
  return Number.isFinite(n) && n > MAX_UPLOAD_BYTES;
}
