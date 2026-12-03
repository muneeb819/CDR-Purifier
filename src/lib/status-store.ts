import { db } from "@/db";
import { dispositions } from "@/db/schema";
import { DEFAULT_STATUS_MAP, mergeStatusMap, type StatusCategory, type StatusMap } from "./vicidial";

const TTL_MS = 60_000;
const g = globalThis as typeof globalThis & { __cdrStatus?: { at: number; map: StatusMap } };

/** Built-in Vicidial statuses merged with custom ones from the dispositions table (cached 60 s). */
export async function getStatusMap(): Promise<StatusMap> {
  const c = g.__cdrStatus;
  if (c && Date.now() - c.at < TTL_MS) return c.map;
  try {
    const rows = await db.select().from(dispositions);
    const custom: StatusMap = {};
    for (const r of rows) {
      custom[r.code] = { category: r.category as StatusCategory, transfer: r.transfer, sale: r.sale, dnc: r.dnc, label: r.label ?? undefined };
    }
    g.__cdrStatus = { at: Date.now(), map: mergeStatusMap(custom) };
  } catch {
    g.__cdrStatus = { at: Date.now(), map: DEFAULT_STATUS_MAP };
  }
  return g.__cdrStatus.map;
}

export function invalidateStatusMap() {
  g.__cdrStatus = undefined;
}
