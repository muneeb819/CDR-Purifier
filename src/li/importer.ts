/**
 * Spec §4.2 lead ingestion: streaming CSV / XLSX / JSON / JSONL with header detection, column mapping, preview,
 * validation, normalization, duplicate detection, bulk inserts, an error report, and job creation.
 * Memory stays bounded: rows are read as a stream and written in batches.
 */
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { and, eq, inArray, sql } from "drizzle-orm";
import Papa from "papaparse";
import { db } from "@/db";
import { consentRecords, importErrors, imports, jobs, leadPhones, leads, processingProfiles, projects, tasks } from "@/db/schema-li";
import { record } from "./audit";
import type { Ctx } from "./context";
import { ApiError, bad, notFound } from "./http/errors";
import { normalizeRow, suggestMapping } from "./normalize";
import { snapshotPolicy } from "./policy";
import * as store from "./storage";

export const MAX_IMPORT_MB = Number(process.env.MMA_MAX_IMPORT_MB ?? 200);
const BATCH = 500;

export type Format = "csv" | "xlsx" | "json" | "jsonl";

export function detectFormat(filename: string, head: Buffer): Format {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (head[0] === 0x50 && head[1] === 0x4b) return "xlsx"; // zip container
  if (ext === "xlsx") throw bad("file has an .xlsx name but is not a valid Excel workbook");
  if (ext === "xls") throw bad("legacy .xls is not supported; save as .xlsx or CSV");
  const t = head.toString("utf8").replace(/^﻿/, "").trimStart();
  if (ext === "jsonl" || ext === "ndjson") return "jsonl";
  if (ext === "json" || t.startsWith("[")) return "json";
  if (t.startsWith("{")) return "jsonl";
  if (head.includes(0)) throw bad("binary file is not a supported lead format");
  return "csv";
}

type Row = { n: number; data: Record<string, unknown> };

/** Async row stream for every supported format. Row numbers are 1-based data rows (header excluded). */
export async function* readRows(key: string, format: Format): AsyncGenerator<Row> {
  if (format === "csv") {
    const queue: Row[] = [];
    let done = false, err: Error | null = null, wake: (() => void) | null = null, parserRef: Papa.Parser | null = null;
    let n = 0;
    Papa.parse(store.openRead(key) as unknown as File, {
      header: true, skipEmptyLines: "greedy", transformHeader: (h: string) => h.replace(/^﻿/, "").trim(),
      step: (res: Papa.ParseStepResult<Record<string, unknown>>, parser: Papa.Parser) => {
        parserRef = parser;
        queue.push({ n: ++n, data: res.data });
        if (queue.length > 2000) parser.pause();
        wake?.();
      },
      complete: () => { done = true; wake?.(); },
      error: (e: Error) => { err = e; done = true; wake?.(); },
    });
    for (;;) {
      if (queue.length) {
        yield queue.shift()!;
        if (queue.length < 500) (parserRef as Papa.Parser | null)?.resume();
        continue;
      }
      if (err) throw new ApiError("FILE_PROCESSING_FAILURE", `CSV parse error: ${(err as Error).message}`);
      if (done) return;
      await new Promise<void>((r) => (wake = r));
      wake = null;
    }
  }
  if (format === "jsonl") {
    let n = 0;
    for await (const line of createInterface({ input: store.openRead(key) })) {
      if (!line.trim()) continue;
      n++;
      try {
        yield { n, data: JSON.parse(line) };
      } catch {
        yield { n, data: { __parse_error: `line ${n} is not valid JSON` } };
      }
    }
    return;
  }
  if (format === "json") {
    if (store.size(key) > 64 * 1048576) throw bad("JSON arrays over 64 MB: use JSON Lines (one object per line) or CSV");
    const chunks: Buffer[] = [];
    for await (const c of store.openRead(key)) chunks.push(c as Buffer);
    let arr: unknown;
    try {
      arr = JSON.parse(Buffer.concat(chunks).toString("utf8").replace(/^﻿/, ""));
    } catch (e) {
      throw new ApiError("FILE_PROCESSING_FAILURE", `invalid JSON: ${(e as Error).message}`);
    }
    const list = Array.isArray(arr) ? arr : Array.isArray((arr as { records?: unknown[] })?.records) ? (arr as { records: unknown[] }).records : [arr];
    let n = 0;
    for (const o of list) yield { n: ++n, data: (o && typeof o === "object" ? o : { value: o }) as Record<string, unknown> };
    return;
  }
  // xlsx: streaming reader, first worksheet, first non-empty row is the header
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.stream.xlsx.WorkbookReader(store.filePath(key), { sharedStrings: "cache", worksheets: "emit", hyperlinks: "ignore", styles: "ignore" });
  let headers: string[] | null = null;
  let n = 0;
  for await (const ws of wb) {
    for await (const row of ws) {
      const vals = (row.values as unknown[]).slice(1).map((v) => cellText(v));
      if (!headers) {
        if (vals.some((v) => v !== "")) headers = vals.map((v, i) => v || `column_${i + 1}`);
        continue;
      }
      if (vals.every((v) => v === "")) continue;
      const data: Record<string, unknown> = {};
      headers.forEach((h, i) => (data[h] = vals[i] ?? ""));
      yield { n: ++n, data };
    }
    break;
  }
}

function cellText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const o = v as { text?: string; result?: unknown; richText?: { text: string }[] };
    if (o.richText) return o.richText.map((r) => r.text).join("");
    if (o.text) return String(o.text);
    if (o.result != null) return String(o.result);
    return "";
  }
  return String(v).trim();
}

/* ------------------------------------------------------------ stage: upload + preview */

export async function stageUpload(ctx: Ctx, opts: { filename: string; projectId: string | null; body: ReadableStream<Uint8Array> }) {
  if (opts.projectId) {
    const [p] = await db.select().from(projects).where(and(eq(projects.id, opts.projectId), eq(projects.orgId, ctx.orgId)));
    if (!p) throw notFound("project");
  }
  const id = randomUUID();
  const safeName = opts.filename.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "upload";
  const key = `imports/${ctx.orgId}/${id}/source`;
  const size = await store.putStream(key, opts.body, MAX_IMPORT_MB * 1048576);
  if (!size) throw bad("empty file");
  const head = await new Promise<Buffer>((res, rej) => {
    const s = store.openRead(key);
    const parts: Buffer[] = [];
    let len = 0;
    s.on("data", (c: string | Buffer) => {
      const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
      parts.push(b);
      len += b.length;
      if (len >= 4096) s.destroy();
    });
    s.on("close", () => res(Buffer.concat(parts)));
    s.on("error", rej);
  });
  let format: Format;
  try {
    format = detectFormat(safeName, head);
  } catch (e) {
    await store.remove(key);
    throw e;
  }
  const preview: Record<string, unknown>[] = [];
  const headerSet = new Set<string>();
  let total = 0;
  for await (const r of readRows(key, format)) {
    if (preview.length < 20) preview.push(r.data);
    Object.keys(r.data).forEach((k) => headerSet.add(k));
    if (++total >= 20) break;
  }
  const headers = [...headerSet].filter((h) => h !== "__parse_error");
  if (!headers.length) throw bad("no columns detected; the file needs a header row");
  await db.insert(imports).values({ id, orgId: ctx.orgId, projectId: opts.projectId, filename: safeName, format, sizeBytes: size, storageKey: key, status: "UPLOADED", headers, createdBy: ctx.actor });
  await record(ctx, { type: "import.uploaded", entityType: "import", entityId: id, after: { filename: safeName, format, size } });
  return { id, filename: safeName, format, size, headers, preview, suggestedMapping: suggestMapping(headers) };
}

/* ------------------------------------------------------------ commit */

export type CommitOpts = { mapping: Record<string, string>; projectId?: string | null; profileId?: string | null; startJob?: boolean; jobName?: string; priority?: number };

export async function commitImport(ctx: Ctx, importId: string, o: CommitOpts) {
  const [imp] = await db.select().from(imports).where(and(eq(imports.id, importId), eq(imports.orgId, ctx.orgId)));
  if (!imp) throw notFound("import");
  if (imp.status !== "UPLOADED") throw new ApiError("CONFLICT", `import is already ${imp.status}`);
  if (!Object.values(o.mapping).includes("phone")) throw bad("map one column to 'phone' (required field)");
  const projectId = o.projectId ?? imp.projectId;
  if (projectId) await assertProject(ctx, projectId);
  let job: typeof jobs.$inferSelect | null = null;
  if (o.startJob !== false) {
    const profileId = o.profileId ?? (await defaultScrubProfileId(ctx, projectId));
    if (!profileId) throw bad("no scrub profile exists yet: create one under Profiles");
    job = await createJob(ctx, { projectId, profileId, importId, name: o.jobName || `Import ${imp.filename}`, source: `file:${imp.filename}`, priority: o.priority });
  }
  await db.update(imports).set({ status: "VALIDATING", mapping: o.mapping, projectId, startedAt: new Date(), jobId: job?.id ?? null }).where(eq(imports.id, importId));
  if (job) await db.update(jobs).set({ status: "VALIDATING" }).where(eq(jobs.id, job.id));
  void runImport(ctx, importId, job?.id ?? null).catch(async (e) => {
    console.error("[import] failed", importId, e);
    await db.update(imports).set({ status: "FAILED", error: (e as Error).message.slice(0, 500), finishedAt: new Date() }).where(eq(imports.id, importId));
    if (job) await db.update(jobs).set({ status: "FAILED", error: `import failed: ${(e as Error).message.slice(0, 300)}` }).where(eq(jobs.id, job.id));
  });
  return { importId, jobId: job?.id ?? null, status: "VALIDATING" };
}

/**
 * The profile a scrub uses when the user didn't pick one: the project's default, else the organization's
 * "DNC and Litigator Screening" template, else its first profile. Picking a profile was a required step that
 * blocked people who only wanted their leads scrubbed.
 */
export async function defaultScrubProfileId(ctx: Ctx, projectId: string | null): Promise<string | null> {
  if (projectId) {
    const [p] = await db.select({ profileId: projects.profileId }).from(projects).where(and(eq(projects.id, projectId), eq(projects.orgId, ctx.orgId)));
    if (p?.profileId) return p.profileId;
  }
  const rows = await db.select({ id: processingProfiles.id, template: processingProfiles.template }).from(processingProfiles).where(eq(processingProfiles.orgId, ctx.orgId)).orderBy(processingProfiles.createdAt);
  return (rows.find((r) => r.template === "dnc_litigator") ?? rows[0])?.id ?? null;
}

/** Scrub leads that were uploaded with "Check file only": queue a job for every lead of the import that has not been scrubbed. */
export async function scrubImport(ctx: Ctx, importId: string, o: { profileId?: string | null }) {
  const [imp] = await db.select().from(imports).where(and(eq(imports.id, importId), eq(imports.orgId, ctx.orgId)));
  if (!imp) throw notFound("import");
  if (imp.status === "UPLOADED") throw new ApiError("CONFLICT", "finish matching the columns first");
  if (imp.status === "VALIDATING") throw new ApiError("CONFLICT", "the file is still being checked; scrub starts when it finishes");
  if (imp.status === "FAILED") throw new ApiError("CONFLICT", "this file failed its check; upload it again");
  const profileId = o.profileId ?? (await defaultScrubProfileId(ctx, imp.projectId));
  if (!profileId) throw bad("no scrub profile exists yet: create one under Profiles");
  const job = await createJob(ctx, { projectId: imp.projectId, profileId, importId, name: `Scrub ${imp.filename}`, source: `file:${imp.filename}` });
  await db.update(imports).set({ jobId: job.id }).where(eq(imports.id, importId));
  const queued = await enqueue(job.id, { importId });
  if (!queued) await db.update(jobs).set({ status: "COMPLETED", completedAt: new Date() }).where(eq(jobs.id, job.id));
  await record(ctx, { type: "import.scrub_started", entityType: "import", entityId: importId, after: { jobId: job.id, queued } });
  return { importId, jobId: job.id, queued };
}

/** A project id supplied by a caller must belong to the caller's organization. */
export async function assertProject(ctx: Ctx, projectId: string) {
  const [p] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.orgId, ctx.orgId)));
  if (!p) throw notFound("project");
}

export async function createJob(ctx: Ctx, o: { projectId: string | null; profileId: string; importId?: string | null; name: string; source: string; priority?: number }) {
  if (o.projectId) await assertProject(ctx, o.projectId);
  const [prof] = await db.select().from(processingProfiles).where(eq(processingProfiles.id, o.profileId));
  if (!prof || (prof.orgId && prof.orgId !== ctx.orgId)) throw notFound("processing profile");
  const pv = await snapshotPolicy(prof, ctx.actor);
  const [job] = await db.insert(jobs).values({ orgId: ctx.orgId, projectId: o.projectId, importId: o.importId ?? null, name: o.name.slice(0, 200), source: o.source, profileId: prof.id, policyVersionId: pv.id, status: "CREATED", priority: o.priority ?? 5, createdBy: ctx.actor }).returning();
  await record(ctx, { type: "job.created", entityType: "job", entityId: job.id, after: { name: job.name, profile: prof.name, policyVersion: pv.version } });
  return job;
}

/** Queue every NEW lead in the import (or explicit lead ids) as tasks for the job. Idempotent per (job, lead). */
export async function enqueue(jobId: string, where: { importId?: string; leadIds?: string[] }) {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw notFound("job");
  const [pv] = await db.execute(sql`select config from policy_versions where id = ${job.policyVersionId}`).then((r) => r.rows as { config: { retry?: { maxAttempts?: number } } }[]);
  const maxAttempts = pv?.config?.retry?.maxAttempts ?? 4;
  let r;
  if (where.importId) {
    r = await db.execute(sql`insert into processing_tasks (job_id, lead_id, org_id, priority, max_attempts)
      select ${jobId}, id, org_id, ${job.priority}, ${maxAttempts} from leads where import_id = ${where.importId} and status in ('NEW', 'DUPLICATE')
      on conflict (job_id, lead_id) do nothing`);
  } else {
    r = await db.execute(sql`insert into processing_tasks (job_id, lead_id, org_id, priority, max_attempts)
      select ${jobId}, id, org_id, ${job.priority}, ${maxAttempts} from leads where org_id = ${job.orgId} and id = any(${sql.param(where.leadIds ?? [])}::uuid[]) and anonymized_at is null
      on conflict (job_id, lead_id) do nothing`);
  }
  const n = r.rowCount ?? 0;
  await db.execute(sql`update leads set status = 'QUEUED' where id in (select lead_id from processing_tasks where job_id = ${jobId}) and status in ('NEW', 'PROCESSED')`);
  await db.execute(sql`update processing_jobs set total = (select count(*) from processing_tasks where job_id = ${jobId}), status = case when status in ('CREATED','VALIDATING','COMPLETED','PARTIALLY_COMPLETED') then 'QUEUED' else status end, completed_at = null where id = ${jobId}`);
  return n;
}

async function runImport(ctx: Ctx, importId: string, jobId: string | null) {
  const t0 = Date.now();
  const [imp] = await db.select().from(imports).where(eq(imports.id, importId));
  const [proj] = imp.projectId ? await db.select().from(projects).where(eq(projects.id, imp.projectId)) : [];
  const mapping = imp.mapping ?? {};
  const country = proj?.defaultCountry ?? "US";
  const seen = new Set<string>();
  const c = { total: 0, valid: 0, invalid: 0, duplicates: 0, missingPhone: 0, accepted: 0, rejected: 0 };
  let batch: { row: Row; n: ReturnType<typeof normalizeRow> }[] = [];

  const flush = async () => {
    if (!batch.length) return;
    const e164s = [...new Set(batch.map((b) => b.n.phone.e164).filter(Boolean))] as string[];
    const existing = new Map<string, string>();
    if (e164s.length) {
      const rows = await db
        .select({ id: leads.id, e164: leads.primaryE164 })
        .from(leads)
        .where(and(eq(leads.orgId, imp.orgId), inArray(leads.primaryE164, e164s), imp.projectId ? eq(leads.projectId, imp.projectId) : sql`project_id is null`, sql`duplicate_of is null`));
      for (const r of rows) if (r.e164 && !existing.has(r.e164)) existing.set(r.e164, r.id);
    }
    const leadRows: (typeof leads.$inferInsert)[] = [];
    const phoneRows: (typeof leadPhones.$inferInsert)[] = [];
    const errRows: (typeof importErrors.$inferInsert)[] = [];
    const consentRows: (typeof consentRecords.$inferInsert)[] = [];
    const firstIdInBatch = new Map<string, string>();
    for (const { row, n } of batch) {
      const id = randomUUID();
      let status = "NEW";
      let duplicateOf: string | null = null;
      if (row.data.__parse_error) {
        errRows.push({ importId, rowNumber: row.n, field: null, value: null, reason: String(row.data.__parse_error) });
        c.invalid++; c.rejected++;
        continue;
      }
      if (!n.phone.raw) {
        c.missingPhone++; c.invalid++; c.rejected++; status = "REJECTED";
        errRows.push({ importId, rowNumber: row.n, field: "phone", value: null, reason: "missing phone number" });
      } else if (!n.phone.valid) {
        c.invalid++; c.rejected++; status = "REJECTED";
        errRows.push({ importId, rowNumber: row.n, field: "phone", value: n.phone.raw.slice(0, 60), reason: `malformed phone number (${n.phone.error})` });
      } else {
        c.valid++;
        const e = n.phone.e164!;
        if (seen.has(e) || existing.has(e)) {
          c.duplicates++; status = "DUPLICATE";
          duplicateOf = existing.get(e) ?? firstIdInBatch.get(e) ?? null;
          errRows.push({ importId, rowNumber: row.n, field: "phone", value: `***${e.slice(-4)}`, reason: existing.has(e) ? "duplicate of an existing lead in this project" : "duplicate phone within this file", severity: "duplicate" });
        } else {
          c.accepted++;
          firstIdInBatch.set(e, id);
        }
        seen.add(e);
      }
      if (n.emailValid === false && n.email) errRows.push({ importId, rowNumber: row.n, field: "email", value: n.email.slice(0, 80), reason: "invalid email format", severity: "warning" });
      if (n.zip && !n.zipValid) errRows.push({ importId, rowNumber: row.n, field: "zip", value: n.zip.slice(0, 20), reason: "invalid ZIP/postal code", severity: "warning" });
      leadRows.push({
        id, orgId: imp.orgId, projectId: imp.projectId, importId, sourceRow: row.n, original: row.data,
        firstName: n.firstName, lastName: n.lastName, fullName: n.fullName, email: n.email, address: n.address, city: n.city,
        state: n.state, zip: n.zip, country: n.country, dob: n.dob, leadSource: n.leadSource ?? proj?.leadSource ?? null,
        sourceId: n.sourceId, campaignId: n.campaignId ?? proj?.campaignId ?? null, custom: n.custom, normalization: n.history,
        primaryE164: n.phone.e164, duplicateOf, status, decision: status === "REJECTED" ? "BLOCKED" : "NOT_EVALUATED",
        decisionReason: status === "REJECTED" ? `Rejected at import: ${n.phone.raw ? "malformed" : "missing"} phone number` : null,
      });
      phoneRows.push({ leadId: id, orgId: imp.orgId, kind: "primary", raw: n.phone.raw, e164: n.phone.e164, national: n.phone.national, extension: n.phone.extension, valid: n.phone.valid, numberType: n.phone.numberType, country: n.phone.country, region: n.phone.region, error: n.phone.error });
      if (n.secondary?.raw) phoneRows.push({ leadId: id, orgId: imp.orgId, kind: "secondary", raw: n.secondary.raw, e164: n.secondary.e164, national: n.secondary.national, extension: n.secondary.extension, valid: n.secondary.valid, numberType: n.secondary.numberType, country: n.secondary.country, region: n.secondary.region, error: n.secondary.error });
      if (n.consent?.date && n.phone.e164) {
        consentRows.push({ orgId: imp.orgId, projectId: imp.projectId, leadId: id, phone: n.phone.e164, consentAt: n.consent.date, consentType: normConsentType(n.consent.type), source: n.consent.source ?? `import:${imp.filename}`, evidenceRef: n.consent.evidence, evidenceStatus: "unverified", createdBy: `import:${importId}` });
      }
    }
    await db.transaction(async (tx) => {
      if (leadRows.length) await tx.insert(leads).values(leadRows);
      if (phoneRows.length) await tx.insert(leadPhones).values(phoneRows);
      if (errRows.length) await tx.insert(importErrors).values(errRows);
      if (consentRows.length) await tx.insert(consentRecords).values(consentRows);
      await tx.update(imports).set({ ...c }).where(eq(imports.id, importId));
    });
    batch = [];
  };

  for await (const row of readRows(imp.storageKey!, imp.format as Format)) {
    c.total++;
    batch.push({ row, n: normalizeRow(row.data, mapping, { country }) });
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  const durationMs = Date.now() - t0;
  await db.update(imports).set({ ...c, status: "COMPLETED", durationMs, finishedAt: new Date() }).where(eq(imports.id, importId));
  await record(ctx, { type: "import.completed", entityType: "import", entityId: importId, after: { ...c, durationMs } });
  if (jobId) {
    const n = await enqueue(jobId, { importId });
    if (!n) await db.update(jobs).set({ status: "COMPLETED", completedAt: new Date() }).where(eq(jobs.id, jobId));
  }
}

function normConsentType(t: string | null): string {
  const s = (t ?? "").toLowerCase();
  if (/written|ewc|pewc/.test(s)) return "express_written";
  if (/purchase|sale/.test(s)) return "ebr_purchase";
  if (/inquir/.test(s)) return "ebr_inquiry";
  if (/verbal/.test(s)) return "verbal";
  if (/express/.test(s)) return "express";
  return s ? "other" : "express_written";
}

/** Manual entry / REST: create leads from JSON objects already keyed by field names. */
export async function createLeadsDirect(ctx: Ctx, rows: Record<string, unknown>[], o: { projectId: string | null; source: string }) {
  const [proj] = o.projectId ? await db.select().from(projects).where(and(eq(projects.id, o.projectId), eq(projects.orgId, ctx.orgId))) : [];
  if (o.projectId && !proj) throw notFound("project");
  const id = randomUUID();
  const key = `imports/${ctx.orgId}/${id}/source`;
  const body = rows.map((r) => JSON.stringify(r)).join("\n");
  await store.putStream(key, Readable.from([Buffer.from(body)]) as unknown as NodeJS.ReadableStream, 64 * 1048576);
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const mapping = Object.fromEntries(Object.entries(suggestMapping(headers)));
  await db.insert(imports).values({ id, orgId: ctx.orgId, projectId: o.projectId, filename: o.source, format: "jsonl", sizeBytes: body.length, storageKey: key, status: "UPLOADED", headers, createdBy: ctx.actor });
  return { id, mapping };
}

