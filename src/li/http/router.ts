/**
 * Versioned REST API (spec §12.3). One table of routes drives dispatch, permission checks and the OpenAPI
 * document, so a route cannot exist without a declared permission.
 */
import { randomUUID } from "node:crypto";
import { db } from "@/db";
import { idempotencyKeys } from "@/db/schema-li";
import { eq } from "drizzle-orm";
import { need, resolveCtx, type Ctx } from "../context";
import type { Perm } from "../permissions";
import { ensureOrgSeeds } from "../policy";
import { ApiError } from "./errors";

export type Handler = (a: { ctx: Ctx; req: Request; params: Record<string, string>; url: URL; body: () => Promise<any> }) => Promise<unknown>;
export type Route = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  perm: Perm | Perm[] | null; // null = any signed-in principal
  summary: string;
  tag: string;
  handler: Handler;
  public?: boolean;
  raw?: boolean; // handler returns a Response itself
};

const compiled: { r: Route; re: RegExp; keys: string[] }[] = [];

export function register(routes: Route[]) {
  for (const r of routes) {
    const keys: string[] = [];
    const re = new RegExp("^" + r.path.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
    compiled.push({ r, re, keys });
  }
}
export const allRoutes = () => compiled.map((c) => c.r);

function errJson(e: ApiError, correlationId: string) {
  return Response.json({ error: { code: e.code, message: e.message, details: e.details ?? undefined, correlationId } }, { status: e.status, headers: { "x-correlation-id": correlationId } });
}

export async function dispatch(req: Request, segments: string[]): Promise<Response> {
  const url = new URL(req.url);
  const path = "/" + segments.join("/");
  const method = req.method.toUpperCase();
  const cid = req.headers.get("x-correlation-id")?.slice(0, 64) || randomUUID();
  let match: { r: Route; params: Record<string, string> } | null = null;
  let pathMatched = false;
  for (const c of compiled) {
    const m = c.re.exec(path);
    if (!m) continue;
    pathMatched = true;
    if (c.r.method !== method) continue;
    match = { r: c.r, params: Object.fromEntries(c.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
    break;
  }
  if (!match) return errJson(new ApiError(pathMatched ? "INVALID_INPUT" : "NOT_FOUND", pathMatched ? `method ${method} not allowed` : `no route ${method} ${path}`), cid);

  let parsed: unknown;
  let parsedOnce = false;
  const body = async () => {
    if (parsedOnce) return parsed;
    parsedOnce = true;
    const t = await req.text();
    if (!t) return (parsed = {});
    try {
      return (parsed = JSON.parse(t));
    } catch {
      throw new ApiError("INVALID_INPUT", "request body must be valid JSON");
    }
  };

  try {
    if (match.r.public) {
      const res = await match.r.handler({ ctx: null as unknown as Ctx, req, params: match.params, url, body });
      return match.r.raw ? (res as Response) : Response.json(res, { headers: { "x-correlation-id": cid } });
    }
    const ctx = await resolveCtx(req);
    ctx.correlationId = cid;
    if (match.r.perm) need(ctx, ...(Array.isArray(match.r.perm) ? match.r.perm : [match.r.perm]));
    await ensureOrgSeeds(ctx.orgId);

    // idempotency for retried writes (spec §12.3)
    const ikey = method === "POST" ? req.headers.get("idempotency-key") : null;
    const scopedKey = ikey ? `${ctx.orgId}:${ctx.actor}:${method}:${path}:${ikey.slice(0, 100)}` : null;
    if (scopedKey) {
      const [hit] = await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, scopedKey));
      if (hit) return Response.json(hit.response, { headers: { "x-correlation-id": cid, "idempotent-replay": "true" } });
    }
    const out = await match.r.handler({ ctx, req, params: match.params, url, body });
    if (match.r.raw) return out as Response;
    if (scopedKey) await db.insert(idempotencyKeys).values({ key: scopedKey, orgId: ctx.orgId, response: (out ?? {}) as Record<string, unknown> }).onConflictDoNothing();
    return Response.json(out ?? { ok: true }, { status: method === "POST" ? 201 : 200, headers: { "x-correlation-id": cid } });
  } catch (e) {
    if (e instanceof ApiError) return errJson(e, cid);
    const msg = (e as Error).message ?? String(e);
    console.error(`[api] ${method} ${path} ${cid}`, e);
    const code = /violates|relation|column|syntax error|duplicate key/i.test(msg) ? "DATABASE_ERROR" : "INTERNAL_ERROR";
    return errJson(new ApiError(code, code === "DATABASE_ERROR" ? "database error" : "internal error"), cid);
  }
}

/* ------------------------------------------------------------ helpers */

export function page(url: URL, max = 200) {
  const limit = Math.min(max, Math.max(1, Number(url.searchParams.get("limit") ?? 50)));
  const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0));
  return { limit, offset };
}

export const str = (v: unknown, max = 500): string | null => (v == null || v === "" ? null : String(v).slice(0, max));

export function uuidParam(v: string, what = "id") {
  if (!/^[0-9a-f-]{36}$/i.test(v)) throw new ApiError("INVALID_INPUT", `invalid ${what}`);
  return v;
}

export function csvResponse(name: string, rows: Record<string, unknown>[], cols?: string[]) {
  const c = cols ?? (rows[0] ? Object.keys(rows[0]) : []);
  const esc = (v: unknown) => {
    const s = v == null ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
    const guarded = /^[=+\-@]/.test(s) ? "'" + s : s;
    return /[",\n\r]/.test(guarded) || guarded !== s ? `"${guarded.replace(/"/g, '""')}"` : guarded;
  };
  const body = [c.join(","), ...rows.map((r) => c.map((k) => esc(r[k])).join(","))].join("\n");
  return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"` } });
}
