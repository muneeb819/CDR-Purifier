import { fail, json } from "@/lib/http";
import { modelInfo } from "@/lib/predict";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return json(await modelInfo());
  } catch (e) {
    return fail(e, 500);
  }
}
