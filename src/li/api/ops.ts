import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, exportJobs } from "@/db/schema-li";
import { addToList, listCounts, phonesFromText, removeFromList } from "@/lib/suppression";
import { record } from "../audit";
import { approveExport, createExport, retryExport } from "../exporter";
import { ApiError, bad, notFound } from "../http/errors";
import { allRoutes, csvResponse, page, register, str, uuidParam, type Route } from "../http/router";
import { buildReport, REPORTS, reportXlsx } from "../reports";
import * as store from "../storage";
import { workerStatus } from "../worker";

const routes: Route[] = [
  {
    method: "GET", path: "/health", perm: null, public: true, tag: "system", summary: "Liveness + database + worker heartbeat",
    handler: async () => {
      await db.execute(sql`select 1`);
      const w = workerStatus();
      return { ok: true, database: "ok", worker: { started: w.started, running: w.running, lastTick: w.lastTick } };
    },
  },
  {
    method: "GET", path: "/openapi.json", perm: null, tag: "system", summary: "OpenAPI 3.1 description of this API",
    handler: async () => {
      const paths: Record<string, Record<string, unknown>> = {};
      for (const r of allRoutes()) {
        const p = "/api/v1" + r.path.replace(/:(\w+)/g, "{$1}");
        paths[p] ??= {};
        paths[p][r.method.toLowerCase()] = {
          tags: [r.tag], summary: r.summary,
          "x-required-permissions": r.public ? [] : r.perm ? (Array.isArray(r.perm) ? r.perm : [r.perm]) : ["(any signed-in principal)"],
          parameters: [...r.path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } })),
          responses: { "200": { description: "OK" }, default: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } },
          security: r.public ? [] : [{ session: [] }, { apiKey: [] }],
        };
      }
      return {
        openapi: "3.1.0",
        info: { title: "MMA Lead Intelligence API", version: "1.0.0", description: "Every response carries x-correlation-id. POST supports Idempotency-Key. Select an organization with the x-org-id header. Errors: { error: { code, message, correlationId } }." },
        servers: [{ url: "/" }],
        components: {
          securitySchemes: { session: { type: "apiKey", in: "cookie", name: "cdr_session" }, apiKey: { type: "apiKey", in: "header", name: "x-api-key" } },
          schemas: { Error: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, correlationId: { type: "string" } } } } } },
        },
        paths,
      };
    },
  },
  {
    method: "GET", path: "/system", perm: "reports.view", tag: "system", summary: "Worker, queue depth and processing metrics",
    handler: async ({ ctx }) => {
      const [q, rate] = await Promise.all([
        db.execute(sql`select status, count(*)::int n from processing_tasks where org_id = ${ctx.orgId} group by status`),
        db.execute(sql`select date_trunc('minute', finished_at) m, count(*)::int n from processing_tasks where org_id = ${ctx.orgId} and status = 'done' and finished_at > now() - interval '60 minutes' group by 1 order by 1`),
      ]);
      return { worker: workerStatus(), queue: q.rows, perMinute: rate.rows };
    },
  },

  /* dashboard (spec §13.2: every figure is a live query) */
  {
    method: "GET", path: "/dashboard", perm: "reports.view", tag: "reports", summary: "Overview dashboard figures",
    handler: async ({ ctx, url }) => {
      const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days") ?? 30)));
      const o = ctx.orgId;
      const [totals, daily, jobsAgg, prov, recent, quality, thr] = await Promise.all([
        db.execute(sql`select count(*)::int total,
            count(*) filter (where status = 'PROCESSED')::int processed,
            count(*) filter (where status in ('NEW','QUEUED','PROCESSING'))::int pending,
            count(*) filter (where decision = 'ELIGIBLE_UNDER_POLICY')::int eligible,
            count(*) filter (where decision = 'CONDITIONALLY_ELIGIBLE')::int conditional,
            count(*) filter (where decision = 'BLOCKED')::int blocked,
            count(*) filter (where decision = 'REVIEW_REQUIRED')::int review,
            count(*) filter (where status = 'REJECTED')::int invalid,
            count(*) filter (where duplicate_of is not null)::int duplicates
          from leads where org_id = ${o} and anonymized_at is null`),
        db.execute(sql`select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as "day", classification, count(*)::int n from compliance_decisions
          where org_id = ${o} and created_at > now() - (${days} || ' days')::interval group by 1, 2 order by 1`),
        db.execute(sql`select count(*)::int jobs, count(*) filter (where status = 'COMPLETED')::int completed, count(*) filter (where status = 'PARTIALLY_COMPLETED')::int partial,
            count(*) filter (where status = 'FAILED')::int failed, count(*) filter (where status in ('QUEUED','PROCESSING','VALIDATING'))::int active,
            round(avg(extract(epoch from completed_at - started_at)) filter (where completed_at is not null))::int avg_duration_s,
            sum(completed)::int records_done
          from processing_jobs where org_id = ${o} and created_at > now() - (${days} || ' days')::interval`),
        db.execute(sql`select p.id, p.name, p.adapter, p.enabled, count(r.id)::int requests, count(r.id) filter (where not r.ok)::int failures, round(avg(r.latency_ms))::int avg_ms
          from providers p left join provider_request_logs r on r.provider_id = p.id and r.at > now() - interval '24 hours'
          where p.org_id = ${o} group by p.id order by p.priority`),
        db.select().from(auditEvents).where(and(eq(auditEvents.orgId, o), sql`event_type <> 'lead.assessed'`)).orderBy(desc(auditEvents.at)).limit(12),
        db.execute(sql`select coalesce(quality_category,'NOT_ASSESSED') category, count(*)::int n from leads where org_id = ${o} and anonymized_at is null group by 1`),
        db.execute(sql`select to_char(date_trunc('hour', finished_at), 'MM-DD HH24:00') as "hour", count(*)::int n from processing_tasks where org_id = ${o} and status = 'done' and finished_at > now() - interval '24 hours' group by 1 order by 1`),
      ]);
      return { days, totals: totals.rows[0], daily: daily.rows, jobs: jobsAgg.rows[0], providers: prov.rows, recent, quality: quality.rows, throughput: thr.rows, worker: workerStatus() };
    },
  },

  /* exports */
  {
    method: "GET", path: "/exports", perm: "leads.read", tag: "exports", summary: "Export history",
    handler: async ({ ctx, url }) => {
      const { limit, offset } = page(url);
      const r = await db.execute(sql`select e.*, p.name project_name, i.name integration_name from export_jobs e left join projects p on p.id = e.project_id left join integrations i on i.id = e.integration_id
        where e.org_id = ${ctx.orgId} order by e.created_at desc limit ${limit} offset ${offset}`);
      return r.rows;
    },
  },
  {
    method: "POST", path: "/exports", perm: "leads.read", tag: "exports", summary: "Request an export (CSV for VICIdial list loading, or direct VICIdial add_lead). Needs approval before it runs",
    handler: async ({ ctx, body }) => {
      const b = await body();
      return createExport(ctx, {
        destination: b.destination, projectId: b.projectId ? uuidParam(b.projectId, "projectId") : null, jobId: b.jobId ? uuidParam(b.jobId, "jobId") : null,
        leadIds: Array.isArray(b.leadIds) ? b.leadIds.map((x: string) => uuidParam(x, "leadId")) : undefined, integrationId: b.integrationId ?? null,
        includeConditional: !!b.includeConditional, allowReexport: !!b.allowReexport, testMode: !!b.testMode, listId: str(b.listId, 20) ?? undefined,
      });
    },
  },
  {
    method: "POST", path: "/exports/:id/approve", perm: "exports.approve", tag: "exports", summary: "Approve and run an export (each record is re-verified at run time)",
    handler: async ({ ctx, params }) => approveExport(ctx, uuidParam(params.id)),
  },
  {
    method: "POST", path: "/exports/:id/retry", perm: "exports.approve", tag: "exports", summary: "Retry failed records of an export",
    handler: async ({ ctx, params }) => retryExport(ctx, uuidParam(params.id)),
  },
  {
    method: "POST", path: "/exports/:id/cancel", perm: "exports.approve", tag: "exports", summary: "Reject a pending export",
    handler: async ({ ctx, params, body }) => {
      const id = uuidParam(params.id);
      const b = await body();
      const r = await db.update(exportJobs).set({ status: "REJECTED", error: str(b.reason, 300) ?? "rejected", completedAt: new Date() }).where(and(eq(exportJobs.id, id), eq(exportJobs.orgId, ctx.orgId), eq(exportJobs.status, "PENDING_APPROVAL"))).returning();
      if (!r.length) throw new ApiError("CONFLICT", "only a pending export can be rejected");
      await record(ctx, { type: "export.rejected", entityType: "export", entityId: id, reason: str(b.reason, 300) });
      return { ok: true };
    },
  },
  {
    method: "GET", path: "/exports/:id/records", perm: "leads.read", tag: "exports", summary: "Per-record export outcomes (exported / skipped with reason / failed)",
    handler: async ({ ctx, params, url }) => {
      const { limit, offset } = page(url);
      const id = uuidParam(params.id);
      const st = url.searchParams.get("status");
      const r = await db.execute(sql`select r.*, l.full_name from export_records r join leads l on l.id = r.lead_id where r.export_id = ${id} and r.org_id = ${ctx.orgId} ${st ? sql`and r.status = ${st}` : sql``} order by r.id limit ${limit} offset ${offset}`);
      const reasons = await db.execute(sql`select status, reason, count(*)::int n from export_records where export_id = ${id} and org_id = ${ctx.orgId} group by 1, 2 order by n desc limit 20`);
      return { rows: r.rows, reasons: reasons.rows };
    },
  },
  {
    method: "GET", path: "/exports/:id/download", perm: "exports.approve", tag: "exports", summary: "Download an approved CSV export", raw: true,
    handler: async ({ ctx, params }) => {
      const id = uuidParam(params.id);
      const [e] = await db.select().from(exportJobs).where(and(eq(exportJobs.id, id), eq(exportJobs.orgId, ctx.orgId)));
      if (!e) throw notFound("export");
      if (!e.storageKey || !store.exists(e.storageKey)) throw notFound("export file");
      await record(ctx, { type: "export.downloaded", entityType: "export", entityId: id });
      const { Readable } = await import("node:stream");
      return new Response(Readable.toWeb(store.openRead(e.storageKey)) as ReadableStream, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="mma-export-${id.slice(0, 8)}.csv"` } });
    },
  },

  /* licensed registry lists (shared with the CDR suppression store) */
  {
    method: "GET", path: "/licensed-lists", perm: "compliance.view", tag: "providers", summary: "Imported National DNC / state DNC / litigator list sizes and freshness",
    handler: async () => (await listCounts()).filter((l) => ["federal", "state", "litigator"].includes(l.list)),
  },
  {
    method: "POST", path: "/licensed-lists/:list", perm: "providers.configure", tag: "providers", summary: "Import a licensed list file (raw text body; one number per line or CSV). ?replace=true replaces the list",
    handler: async ({ ctx, params, req, url }) => {
      const list = params.list;
      if (!["federal", "state", "litigator"].includes(list)) throw bad("list must be federal, state or litigator");
      const text = await req.text();
      if (text.length > 400 * 1048576) throw new ApiError("LIMIT_EXCEEDED", "file over 400 MB: split it");
      const { phones, skipped } = phonesFromText(text);
      if (!phones.length) throw bad("no valid 10-digit numbers found");
      if (url.searchParams.get("replace") === "true") await removeFromList(list);
      const source = str(url.searchParams.get("source"), 120) ?? `upload ${new Date().toISOString().slice(0, 10)}`;
      const added = await addToList(list, phones, str(url.searchParams.get("reason"), 200), source);
      await record(ctx, { type: "licensed_list.imported", entityType: "licensed_list", entityId: list, after: { numbers: phones.length, added, skipped, source, replace: url.searchParams.get("replace") === "true" } });
      return { list, numbers: phones.length, added, skipped };
    },
  },

  /* reports */
  {
    method: "GET", path: "/reports", perm: "reports.view", tag: "reports", summary: "Available reports",
    handler: async () => REPORTS,
  },
  {
    method: "GET", path: "/reports/:kind", perm: "reports.view", tag: "reports", summary: "Run a report (?format=json|csv|xlsx&days=)", raw: true,
    handler: async ({ ctx, params, url }) => {
      const days = Math.min(730, Math.max(1, Number(url.searchParams.get("days") ?? 30)));
      const rep = await buildReport(ctx, params.kind, days);
      const fmt = url.searchParams.get("format") ?? "json";
      if (fmt !== "json") await record(ctx, { type: "report.exported", entityType: "report", entityId: params.kind, after: { format: fmt, days } });
      if (fmt === "csv") {
        const rows = rep.sections.flatMap((s) => s.rows.map((r) => ({ section: s.title, ...r })));
        return csvResponse(`${params.kind}-report.csv`, rows, ["section", ...new Set(rep.sections.flatMap((s) => s.columns))]);
      }
      if (fmt === "xlsx") {
        const buf = await reportXlsx(rep);
        return new Response(new Uint8Array(buf), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${params.kind}-report.xlsx"` } });
      }
      return Response.json(rep);
    },
  },

  /* audit */
  {
    method: "GET", path: "/audit", perm: "audit.view", tag: "audit", summary: "Audit events (?type=&entityType=&entityId=&actor=)",
    handler: async ({ ctx, url }) => {
      const { limit, offset } = page(url, 500);
      const q = url.searchParams;
      const f = [sql`org_id = ${ctx.orgId}`];
      if (q.get("type")) f.push(sql`event_type like ${q.get("type") + "%"}`);
      if (q.get("entityType")) f.push(sql`entity_type = ${q.get("entityType")}`);
      if (q.get("entityId")) f.push(sql`entity_id = ${q.get("entityId")}`);
      if (q.get("actor")) f.push(sql`actor ilike ${"%" + q.get("actor") + "%"}`);
      if (q.get("hideAssessments") !== "false") f.push(sql`event_type <> 'lead.assessed'`);
      const where = sql.join(f, sql` and `);
      const [rows, types] = await Promise.all([
        db.execute(sql`select * from audit_events where ${where} order by at desc limit ${limit} offset ${offset}`),
        db.execute(sql`select event_type, count(*)::int n from audit_events where org_id = ${ctx.orgId} group by 1 order by n desc limit 60`),
      ]);
      return { rows: rows.rows, types: types.rows };
    },
  },
];

register(routes);
