// Fixed-window in-memory rate limiter. The app runs as a single process, so this is sufficient.
type Win = { start: number; count: number };
const g = globalThis as typeof globalThis & { __cdrRate?: Map<string, Win> };
const wins: Map<string, Win> = (g.__cdrRate ??= new Map());

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfter: number } {
  const now = Date.now();
  let w = wins.get(key);
  if (!w || now - w.start >= windowMs) {
    w = { start: now, count: 0 };
    wins.set(key, w);
    if (wins.size > 50_000) {
      for (const [k, v] of wins) if (now - v.start >= windowMs) wins.delete(k);
    }
  }
  w.count++;
  return { ok: w.count <= limit, retryAfter: Math.ceil((w.start + windowMs - now) / 1000) };
}
