import { ingestHandler } from "@/lib/handlers";

export const dynamic = "force-dynamic";
export const POST = ingestHandler("webhook", true);
