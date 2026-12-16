/**
 * File storage for uploads, error reports and export files. Local disk driver (MMA_STORAGE_DIR); the key-based
 * interface is what an S3-compatible driver would implement, so swapping storage does not touch callers.
 */
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync } from "node:fs";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const ROOT = path.resolve(process.env.MMA_STORAGE_DIR ?? path.join(process.cwd(), "data", "li"));

function safe(key: string) {
  if (!/^[a-z0-9/_.-]+$/i.test(key) || key.includes("..")) throw new Error("bad storage key");
  const p = path.join(ROOT, key);
  mkdirSync(path.dirname(p), { recursive: true });
  return p;
}

export async function putStream(key: string, body: ReadableStream<Uint8Array> | NodeJS.ReadableStream, maxBytes: number): Promise<number> {
  const p = safe(key);
  let n = 0;
  const src = (typeof (body as ReadableStream).getReader === "function" ? Readable.fromWeb(body as never) : body) as NodeJS.ReadableStream;
  const guard = new (await import("node:stream")).Transform({
    transform(chunk, _e, cb) {
      n += chunk.length;
      if (n > maxBytes) cb(new Error(`file exceeds ${Math.round(maxBytes / 1048576)} MB limit`));
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(src, guard, createWriteStream(p));
  } catch (e) {
    await unlink(p).catch(() => {});
    throw e;
  }
  return n;
}

export const openRead = (key: string) => createReadStream(safe(key));
export const filePath = (key: string) => safe(key);
export const exists = (key: string) => existsSync(safe(key));
export const size = (key: string) => statSync(safe(key)).size;
export const writer = (key: string) => createWriteStream(safe(key));
export const remove = (key: string) => unlink(safe(key)).catch(() => {});
