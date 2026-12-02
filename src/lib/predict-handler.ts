import { fail, json, readInput } from "./http";
import { predictRecords } from "./predict";

export async function predictHandler(req: Request) {
  try {
    const { rows } = await readInput(req);
    if (!rows.length) return fail("No records provided");
    if (rows.length > 100000) return fail("Max 100000 records per request");
    return json(await predictRecords(rows));
  } catch (e) {
    return fail(e);
  }
}
