import "@/li/api/core";
import "@/li/api/leads";
import "@/li/api/compliance";
import "@/li/api/ops";
import { dispatch } from "@/li/http/router";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { params: Promise<{ path: string[] }> };
const h = async (req: Request, { params }: P) => dispatch(req, (await params).path);
export { h as GET, h as POST, h as PUT, h as PATCH, h as DELETE };
