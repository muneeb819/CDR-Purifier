import { ProviderError } from "./types";

/** fetch with a hard timeout and HTTP status → provider error category mapping (spec §16.1). */
export async function call(url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: unknown; ms: number }> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: ac.signal });
  } catch (e) {
    clearTimeout(t);
    if ((e as Error).name === "AbortError") throw new ProviderError("timeout", `no response within ${timeoutMs} ms`);
    throw new ProviderError("unavailable", `network error: ${(e as Error).message}`);
  }
  clearTimeout(t);
  const ms = Date.now() - t0;
  const text = await res.text();
  if (res.status === 429) throw new ProviderError("rate_limit", "provider rate limit (429)", 429);
  if (res.status === 401 || res.status === 403) throw new ProviderError("auth", `provider rejected credentials (${res.status})`, res.status);
  if (res.status === 400) throw new ProviderError("invalid_input", `provider rejected request: ${text.slice(0, 200)}`, 400);
  if (res.status >= 500) throw new ProviderError("unavailable", `provider error ${res.status}`, res.status);
  if (!res.ok) throw new ProviderError("unavailable", `unexpected status ${res.status}`, res.status);
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* csv / text */
  }
  return { status: res.status, body, ms };
}
