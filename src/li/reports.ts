/** Spec §17 reports. Each is a list of sections (title, columns, rows) rendered as JSON, CSV, XLSX or print/PDF. */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { Ctx } from "./context";
import { bad } from "./http/errors";

export const REPORTS = [
  { key: "processing", title: "Lead Processing Report", description: "Submitted, processed, valid/invalid, duplicates, missing data, quality and decision distribution" },
  { key: "compliance", title: "Compliance Report", description: "Per-category results (DNC, internal, litigator, reassigned, consent), unknown/failed checks, providers and timestamps" },
  { key: "providers", title: "Provider Performance Report", description: "Requests, successes, failures, rate-limit events, latency, volume and usage per provider" },
  { key: "operations", title: "Operational Performance Report", description: "Throughput, job duration, queue depth, retry and failure rates, export volume and failures" },
];

export type Section = { title: string; columns: string[]; rows: Record<string, unknown>[] };
export type Report = { key: string; title: string; organization: string; generatedAt: string; periodDays: number; sections: Section[] };

const q = async (s: ReturnType<typeof sql>) => (await db.execute(s)).rows as Record<string, unknown>[];
const sec = (title: string, rows: Record<string, unknown>[]): Section => ({ title, columns: rows[0] ? Object.keys(rows[0]) : [], rows });

export async function buildReport(ctx: Ctx, kind: string, days: number): Promise<Report> {
  const o = ctx.orgId;
  const since = sql`now() - (${days} || ' days')::interval`;
  const meta = REPORTS.find((r) => r.key === kind);
  if (!meta) throw bad(`unknown report ${kind}`);
  let sections: Section[] = [];
  if (kind === "processing") {
    sections = [
      sec("Imports", await q(sql`select coalesce(sum(total),0)::int submitted, coalesce(sum(valid),0)::int valid, coalesce(sum(invalid),0)::int invalid, coalesce(sum(duplicates),0)::int duplicates, coalesce(sum(missing_phone),0)::int missing_phone, coalesce(sum(accepted),0)::int accepted, coalesce(sum(rejected),0)::int rejected, count(*)::int imports from imports where org_id = ${o} and created_at > ${since}`)),
      sec("Processed leads", await q(sql`select count(*) filter (where status = 'PROCESSED')::int processed, count(*) filter (where status in ('NEW','QUEUED','PROCESSING'))::int pending, count(*) filter (where status = 'DUPLICATE')::int duplicates_skipped, count(*) filter (where status = 'REJECTED')::int rejected from leads where org_id = ${o} and created_at > ${since}`)),
      sec("Quality distribution", await q(sql`select coalesce(quality_category, 'NOT_ASSESSED') category, count(*)::int leads, round(avg(quality_score))::int avg_score from leads where org_id = ${o} and created_at > ${since} group by 1 order by 2 desc`)),
      sec("Missing information (quality assessments)", await q(sql`select m field, count(*)::int leads from (select jsonb_array_elements_text(missing) m from quality_assessments where org_id = ${o} and created_at > ${since}) x group by 1 order by 2 desc`)),
      sec("Final operational classification", await q(sql`select decision classification, count(*)::int leads from leads where org_id = ${o} and created_at > ${since} group by 1 order by 2 desc`)),
      sec("By project", await q(sql`select coalesce(p.name, '(none)') project, count(*)::int leads, count(*) filter (where l.decision in ('ELIGIBLE_UNDER_POLICY','CONDITIONALLY_ELIGIBLE'))::int eligible, count(*) filter (where l.decision = 'BLOCKED')::int blocked, count(*) filter (where l.decision = 'REVIEW_REQUIRED')::int review from leads l left join projects p on p.id = l.project_id where l.org_id = ${o} and l.created_at > ${since} group by 1 order by 2 desc`)),
    ];
  } else if (kind === "compliance") {
    sections = [
      sec("Check results by category", await q(sql`select category, count(*)::int checks, count(*) filter (where status = 'PASS')::int pass, count(*) filter (where status = 'FAIL')::int fail, count(*) filter (where status = 'WARNING')::int warning, count(*) filter (where status in ('UNKNOWN','NOT_CHECKED','ERROR','EXPIRED','MANUAL_REVIEW_REQUIRED'))::int unresolved, count(*) filter (where is_test)::int test_data, min(checked_at) first_checked, max(checked_at) last_checked from compliance_check_results where org_id = ${o} and checked_at > ${since} and explanation not like '[superseded%' group by 1 order by 1`)),
      sec("Unknown or failed checks", await q(sql`select category, status, coalesce(reason_code,'') reason_code, coalesce(provider,'') provider, count(*)::int n from compliance_check_results where org_id = ${o} and checked_at > ${since} and status in ('UNKNOWN','NOT_CHECKED','ERROR','EXPIRED','MANUAL_REVIEW_REQUIRED') group by 1,2,3,4 order by n desc limit 50`)),
      sec("Results by provider / data source", await q(sql`select coalesce(provider,'none') provider, coalesce(data_source,'') data_source, count(*)::int checks, count(*) filter (where cached_from is not null)::int from_cache from compliance_check_results where org_id = ${o} and checked_at > ${since} group by 1,2 order by 3 desc`)),
      sec("Decisions", await q(sql`select classification, kind, count(*)::int n from compliance_decisions where org_id = ${o} and created_at > ${since} group by 1,2 order by 3 desc`)),
      sec("Top decision reasons", await q(sql`select classification, summary, count(*)::int n from compliance_decisions where org_id = ${o} and created_at > ${since} group by 1,2 order by 3 desc limit 25`)),
      sec("Manual overrides", await q(sql`select created_at, reviewer, classification, override_reason, lead_id from compliance_decisions where org_id = ${o} and kind = 'override' and created_at > ${since} order by created_at desc limit 200`)),
    ];
  } else if (kind === "providers") {
    sections = [
      sec("Requests by provider", await q(sql`select coalesce(p.name, r.adapter) provider, count(*)::int requests, count(*) filter (where r.ok)::int successful, count(*) filter (where not r.ok)::int failed, count(*) filter (where r.error_category = 'rate_limit')::int rate_limited, count(*) filter (where r.error_category = 'timeout')::int timeouts, round(avg(r.latency_ms))::int avg_ms, percentile_disc(0.95) within group (order by r.latency_ms) p95_ms, sum(r.units)::int usage_units, round(100.0 * count(*) filter (where r.ok) / greatest(count(*),1), 2) availability_pct from provider_request_logs r left join providers p on p.id = r.provider_id where (r.org_id = ${o}) and r.at > ${since} group by 1 order by 2 desc`)),
      sec("Requests by capability", await q(sql`select adapter, capability, count(*)::int requests, count(*) filter (where not ok)::int failed, round(avg(latency_ms))::int avg_ms from provider_request_logs where org_id = ${o} and at > ${since} group by 1,2 order by 3 desc`)),
      sec("Daily volume", await q(sql`select to_char(date_trunc('day', at), 'YYYY-MM-DD') as "day", adapter, count(*)::int requests, count(*) filter (where not ok)::int failed from provider_request_logs where org_id = ${o} and at > ${since} group by 1,2 order by 1`)),
      sec("Errors", await q(sql`select adapter, coalesce(error_category,'') category, left(coalesce(error,''), 120) error, count(*)::int n, max(at) last_seen from provider_request_logs where org_id = ${o} and at > ${since} and not ok group by 1,2,3 order by n desc limit 30`)),
    ];
  } else {
    sections = [
      sec("Jobs", await q(sql`select status, count(*)::int jobs, sum(total)::int records, sum(completed)::int completed, sum(failed)::int failed, round(avg(extract(epoch from completed_at - started_at)))::int avg_duration_s, round(sum(completed) / greatest(sum(extract(epoch from completed_at - started_at)), 1), 2) records_per_sec from processing_jobs where org_id = ${o} and created_at > ${since} group by 1 order by 2 desc`)),
      sec("Queue depth now", await q(sql`select status, count(*)::int tasks from processing_tasks where org_id = ${o} group by 1 order by 1`)),
      sec("Retries and failures", await q(sql`select count(*)::int tasks, count(*) filter (where attempts > 1)::int retried, round(100.0 * count(*) filter (where attempts > 1) / greatest(count(*),1), 2) retry_rate_pct, count(*) filter (where status = 'dead')::int dead_lettered, round(100.0 * count(*) filter (where status = 'dead') / greatest(count(*),1), 2) failed_task_rate_pct from processing_tasks where org_id = ${o} and created_at > ${since}`)),
      sec("Hourly throughput (last 48h)", await q(sql`select to_char(date_trunc('hour', finished_at), 'YYYY-MM-DD HH24:00') as "hour", count(*)::int records from processing_tasks where org_id = ${o} and status = 'done' and finished_at > now() - interval '48 hours' group by 1 order by 1`)),
      sec("Exports", await q(sql`select destination, status, count(*)::int exports, sum(exported)::int exported, sum(skipped)::int skipped, sum(failed)::int failed from export_jobs where org_id = ${o} and created_at > ${since} group by 1,2 order by 3 desc`)),
    ];
  }
  return { key: kind, title: meta.title, organization: ctx.orgName, generatedAt: new Date().toISOString(), periodDays: days, sections };
}

export async function reportXlsx(rep: Report): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "MMA Lead Intelligence";
  const cover = wb.addWorksheet("Summary");
  cover.addRow([rep.title]).font = { bold: true, size: 14 };
  cover.addRow([`Organization: ${rep.organization}`]);
  cover.addRow([`Period: last ${rep.periodDays} days · generated ${rep.generatedAt}`]);
  cover.addRow(["Operational classifications are not legal determinations."]);
  for (const s of rep.sections) {
    const ws = wb.addWorksheet(s.title.replace(/[\\/?*[\]:]/g, "").slice(0, 31));
    ws.addRow(s.columns).font = { bold: true };
    for (const r of s.rows) ws.addRow(s.columns.map((c) => (r[c] instanceof Date ? (r[c] as Date).toISOString() : (r[c] as string | number | null))));
    ws.columns.forEach((c) => (c.width = 18));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
