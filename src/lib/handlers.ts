import { getStatusMap } from "./status-store";
import { fail, flag, json, readInput } from "./http";
import { ingestRecords } from "./pipeline";
import { scrubRecords } from "./scrub";

export function ingestHandler(source: string, persistDefault: boolean) {
  return async (req: Request) => {
    try {
      const { rows, options } = await readInput(req);
      const persist = flag(req, options, "persist", persistDefault);
      const dropInvalid = flag(req, options, "drop_invalid", false);
      const src = typeof options.source === "string" ? options.source : source;
      if (!persist) {
        const { records, stats } = scrubRecords(rows, { source: src, dropInvalid, statusMap: await getStatusMap() });
        return json({
          persisted: false,
          stats,
          records: records.map((r) => ({ ...r, dedupeKey: undefined })),
        });
      }
      const res = await ingestRecords(rows, { source: src, dropInvalid });
      return json(res);
    } catch (e) {
      return fail(e);
    }
  };
}
