import { NextResponse, type NextRequest } from "next/server";
import {
  ACTOR_HEADER, PRINCIPAL_HEADER, ROLE_HEADER, SESSION_COOKIE, can, clientIp, principalFromKey, principalFromSession,
  requiredPermission, type Principal,
} from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";

const CORS_ORIGINS = (process.env.CDR_CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const INGEST_PER_MIN = Number(process.env.CDR_INGEST_RATE_PER_MIN ?? 600);
const API_PER_MIN = Number(process.env.CDR_API_RATE_PER_MIN ?? 1200);

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !CORS_ORIGINS.length) return {};
  const allowed = CORS_ORIGINS.includes("*") || CORS_ORIGINS.includes(origin);
  if (!allowed) return {};
  return {
    "access-control-allow-origin": CORS_ORIGINS.includes("*") ? "*" : origin,
    "access-control-allow-headers": "content-type,x-api-key,x-org-id,idempotency-key",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    vary: "origin",
  };
}

function deny(status: number, error: string, extra: Record<string, string> = {}) {
  return NextResponse.json({ error }, { status, headers: extra });
}

/** Cookie-authenticated writes must come from our own origin (CSRF guard on top of SameSite=Lax). */
function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const isApi = pathname.startsWith("/api/");
  const cors = pathname.startsWith("/api/ingest/") || pathname.startsWith("/api/v1/") ? corsHeaders(req.headers.get("origin")) : {};

  if (isApi && req.method === "OPTIONS") return new NextResponse(null, { status: 204, headers: cors });

  // Never trust identity headers from the client.
  const headers = new Headers(req.headers);
  headers.delete(ACTOR_HEADER);
  headers.delete(ROLE_HEADER);
  headers.delete(PRINCIPAL_HEADER);

  const ip = clientIp(req) ?? "unknown";
  const key = req.headers.get("x-api-key");
  const cookie = req.cookies.get(SESSION_COOKIE)?.value;

  let who: Principal | null = null;
  try {
    if (key) who = await principalFromKey(key);
    else if (cookie) who = await principalFromSession(cookie);
  } catch (e) {
    console.error("[auth] lookup failed", e);
    return deny(503, "authentication backend unavailable");
  }

  // Pages: everything except /login needs a session.
  if (!isApi) {
    if (pathname === "/login") {
      return who ? NextResponse.redirect(new URL("/", req.url)) : NextResponse.next();
    }
    if (!who) {
      const to = new URL("/login", req.url);
      if (pathname !== "/") to.searchParams.set("next", pathname);
      return NextResponse.redirect(to);
    }
    return NextResponse.next();
  }

  const perm = requiredPermission(req.method, pathname);
  if (perm === null) {
    if (pathname === "/api/auth/login") {
      const rl = rateLimit(`login:${ip}`, 10, 60_000);
      if (!rl.ok) return deny(429, "too many login attempts, try again shortly", { "retry-after": String(rl.retryAfter) });
    }
    return NextResponse.next({ request: { headers } });
  }

  if (!who) {
    if (key) {
      const rl = rateLimit(`badkey:${ip}`, 20, 60_000);
      if (!rl.ok) return deny(429, "too many failed attempts", { ...cors, "retry-after": String(rl.retryAfter) });
    }
    return deny(401, key ? "invalid API key" : "sign in required", cors);
  }
  if (!can(who.role, perm)) return deny(403, `this ${who.kind === "key" ? "API key" : "account"} lacks '${perm}' access`, cors);
  if (who.kind === "user" && req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) {
    return deny(403, "cross-origin request blocked");
  }

  const bucket = perm === "ingest" ? INGEST_PER_MIN : API_PER_MIN;
  const rl = rateLimit(`${perm}:${who.kind}:${who.id}`, bucket, 60_000);
  if (!rl.ok) return deny(429, "rate limit exceeded", { ...cors, "retry-after": String(rl.retryAfter) });

  headers.set(ACTOR_HEADER, who.name);
  headers.set(ROLE_HEADER, who.role);
  headers.set(PRINCIPAL_HEADER, `${who.kind}:${who.id}`);
  const res = NextResponse.next({ request: { headers } });
  Object.entries(cors).forEach(([k, v]) => res.headers.set(k, v));
  return res;
}

export const config = {
  // everything except Next internals and static files
  matcher: ["/((?!_next/static|_next/image|favicon.ico|browser_source.js).*)"],
};
