import { NextResponse, type NextRequest } from "next/server";

// Optional API-key auth: set CDR_API_KEY, then send X-API-Key (or ?api_key=).
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type,x-api-key",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};

export function proxy(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;
  const push = pathname.startsWith("/api/ingest/");
  if (push && req.method === "OPTIONS") return new NextResponse(null, { status: 204, headers: CORS });
  const key = process.env.CDR_API_KEY;
  const withCors = (res: NextResponse) => {
    if (push) Object.entries(CORS).forEach(([k, v]) => res.headers.set(k, v));
    return res;
  };
  if (!key || pathname === "/api/health") return withCors(NextResponse.next());
  const given = req.headers.get("x-api-key") ?? searchParams.get("api_key");
  if (given === key) return withCors(NextResponse.next());
  return withCors(NextResponse.json({ error: "invalid or missing API key" }, { status: 401 }));
}

export const config = { matcher: "/api/:path*" };
