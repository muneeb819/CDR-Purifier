import { fail, json } from "@/lib/http";
import { bootSources, listSources } from "@/lib/sources";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await bootSources();
    return json({ sources: await listSources() });
  } catch (e) {
    return fail(e, 500);
  }
}
