import { sql } from "drizzle-orm";
import { db } from "@/db";
import { normalizePhone } from "./scrub";

export const STANDARD_LISTS = ["internal", "federal", "state", "litigator"] as const;

export function validListName(list: string): boolean {
  return /^[a-z0-9_-]{1,40}$/.test(list);
}

/** Pull a 10-digit NANP number out of one line of a DNC / litigator file (CSV, "AAA,NNNNNNN", plain). */
export function phoneFromLine(line: string): string | null {
  const t = line.trim();
  if (!t) return null;
  const whole = t.replace(/\D/g, "");
  const pick = (d: string) => (d.length === 11 && d[0] === "1" ? d.slice(1) : d.length === 10 ? d : null);
  const direct = pick(whole);
  if (direct && t.split(/[,;\t|]/).length <= 2) return direct;
  for (const tok of t.split(/[,;\t|]/)) {
    const p = pick(tok.replace(/\D/g, ""));
    if (p) return p;
  }
  return null;
}

/** Parse a whole file into unique, valid-looking 10-digit numbers. */
export function phonesFromText(text: string): { phones: string[]; skipped: number } {
  const set = new Set<string>();
  let skipped = 0;
  for (const line of text.replace(/^﻿/, "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const p = phoneFromLine(line);
    if (p && /^[2-9]\d{2}[2-9]\d{6}$/.test(p)) set.add(p);
    else skipped++;
  }
  return { phones: [...set], skipped };
}

const CHUNK = 20_000;

export async function addToList(list: string, phones: string[], reason: string | null, source: string | null) {
  let added = 0;
  for (let i = 0; i < phones.length; i += CHUNK) {
    const chunk = phones.slice(i, i + CHUNK);
    const r = await db.execute(sql`
      insert into suppression (phone, list, reason, source)
      select unnest(${sql.param(chunk)}::text[]), ${list}, ${reason}, ${source}
      on conflict (phone, list) do nothing`);
    added += r.rowCount ?? 0;
  }
  return added;
}

/** Which suppression lists each number is on. Numbers on none are absent from the map. */
export async function checkNumbers(phones: string[], lists?: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const uniq = [...new Set(phones.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += CHUNK) {
    const chunk = uniq.slice(i, i + CHUNK);
    const r = await db.execute(sql`
      select phone, array_agg(list order by list) lists from suppression
      where phone = any(${sql.param(chunk)}::text[]) ${lists?.length ? sql`and list = any(${sql.param(lists)}::text[])` : sql``}
      group by phone`);
    for (const row of r.rows as { phone: string; lists: string[] }[]) out.set(row.phone, row.lists);
  }
  return out;
}

export async function listCounts() {
  const r = await db.execute(sql`select list, count(*)::int numbers, max(added_at) last_added from suppression group by list order by list`);
  return r.rows as { list: string; numbers: number; last_added: string }[];
}

export async function removeFromList(list: string, phones?: string[]) {
  const r = phones?.length
    ? await db.execute(sql`delete from suppression where list = ${list} and phone = any(${sql.param(phones)}::text[])`)
    : await db.execute(sql`delete from suppression where list = ${list}`);
  return r.rowCount ?? 0;
}

export function normalizeForLookup(v: string): string | null {
  return normalizePhone(v).number;
}
