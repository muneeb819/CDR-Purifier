/** AES-256-GCM for provider/integration credentials at rest (spec §9.2). Key: MMA_ENCRYPTION_KEY. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { ApiError } from "./http/errors";

function key(): Buffer {
  const k = process.env.MMA_ENCRYPTION_KEY;
  if (!k || k.length < 16) {
    throw new ApiError("INTERNAL_ERROR", "MMA_ENCRYPTION_KEY is not configured on the server; credentials cannot be stored");
  }
  return createHash("sha256").update(k).digest();
}

export const encryptionConfigured = () => !!process.env.MMA_ENCRYPTION_KEY && process.env.MMA_ENCRYPTION_KEY.length >= 16;

export function encrypt(obj: Record<string, string>): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return `v1.${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${data.toString("base64")}`;
}

export function decrypt(blob: string | null | undefined): Record<string, string> {
  if (!blob) return {};
  const [v, iv, tag, data] = blob.split(".");
  if (v !== "v1") throw new Error("unknown credential format");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8"));
}

/** "abcd…wxyz" style hint; never the full secret. */
export function hint(secret: string): string {
  if (!secret) return "";
  return secret.length <= 8 ? "••••" : `••••${secret.slice(-4)}`;
}
