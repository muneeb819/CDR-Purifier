"use client";

import { useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import {
  ago, Btn, DataTable, DECISION_STYLE, Donut, download, dt, dur, Empty, ErrorBox, fmtPhone, go, JobPill, Kpi, label, Legend, n, PageHead, Panel, Pill,
  Progress, Select, Skeleton, Tabs, useAction, useApi, useCan, useToast, v1,
} from "../kit";
import { ExportModal } from "./shared";

const STATUSES = ["QUEUED", "PROCESSING", "PAUSED", "COMPLETED", "PARTIALLY_COMPLETED", "FAILED", "CANCELLED"];

export default function Jobs({ segs }: PageProps) {
  return segs[0] ? <JobDetail id={segs[0]} /> : <JobList />;
}

function JobList() {
  const [status, setStatus] = useState("");
  const { data, error, loading } = useApi<any[]>(`/jobs?limit=100${status ? `&status=${status}` : ""}`, [status], 4000);
  return (
    <div>
      <PageHead title="Processing jobs" icon={<Icon name="jobs" className="h-5 w-5" />} sub="Each job runs a set of leads through a processing profile on the persistent queue."
        actions={<Select className="!w-48" value={status} onChange={setStatus} placeholder="All statuses" options={STATUSES} />} />
      <ErrorBox msg={error} />
      <Panel pad={false}>
        {!data && loading ? <div className="p-4"><Skeleton h={240} /></div> : (
          <DataTable rows={data ?? []} onRow={(r) => go(`jobs/${r.id}`)}
            empty={<Empty title="No jobs" sub="Jobs are created when you import a file with a profile, or re-evaluate leads." icon={<Icon name="jobs" className="h-6 w-6" />} />}
            cols={[
              { key: "name", label: "Job", render: (r) => <div><div className="font-medium text-slate-100">{r.name}</div><div className="text-xs text-slate-500">{r.profile_name ?? "—"}{r.project_name ? ` · ${r.project_name}` : ""}</div></div> },
              { key: "status", label: "Status", render: (r) => <JobPill s={r.status} /> },
              { key: "progress", label: "Progress", className: "min-w-[180px]", render: (r) => (
                <div>
                  <Progress total={Math.max(1, r.total)} segments={[
                    { value: r.eligible, color: DECISION_STYLE.ELIGIBLE_UNDER_POLICY.hex, label: "Eligible" },
                    { value: r.review, color: DECISION_STYLE.REVIEW_REQUIRED.hex, label: "Review" },
                    { value: r.blocked, color: DECISION_STYLE.BLOCKED.hex, label: "Blocked" },
                    { value: Math.max(0, r.completed - r.eligible - r.review - r.blocked), color: "#64748b", label: "Other" },
                  ]} />
                  <div className="mt-1 text-[11px] text-slate-500">{n(r.completed)} / {n(r.total)}{r.failed ? ` · ${n(r.failed)} failed` : ""}</div>
                </div>
              ) },
              { key: "queue", label: "Queue", align: "right", render: (r) => <span className="text-xs text-slate-400">{r.running ? `${r.running} running · ` : ""}{n(r.queued)} queued</span> },
              { key: "pri", label: "Priority", align: "right", render: (r) => r.priority },
              { key: "created", label: "Created", align: "right", render: (r) => <span className="text-xs text-slate-500">{ago(r.created_at)}</span> },
            ]} />
        )}
      </Panel>
    </div>
  );
}

function JobDetail({ id }: { id: string }) {
  const { data, error, reload } = useApi<any>(`/jobs/${id}`, [id], 2500);
  const [tab, setTab] = useState("errors");
  const [exportOpen, setExportOpen] = useState(false);
  const can = useCan();
  const toast = useToast();
  const { run, busy } = useAction();
  if (error) return <ErrorBox msg={error} />;
  if (!data) return <Skeleton h={300} />;
  const act = async (a: string) => { await run(() => v1(`/jobs/${id}/${a}`, { method: "POST" }), `Job ${a === "retry" ? "retry queued" : a + "d"}`); reload(); };
  const live = ["QUEUED", "PROCESSING", "VALIDATING"].includes(data.status);
  const other = Math.max(0, data.completed - data.eligible - data.review - data.blocked);
  const mix = [
    { label: "Eligible", value: data.eligible, color: DECISION_STYLE.ELIGIBLE_UNDER_POLICY.hex },
    { label: "Review", value: data.review, color: DECISION_STYLE.REVIEW_REQUIRED.hex },
    { label: "Blocked", value: data.blocked, color: DECISION_STYLE.BLOCKED.hex },
    { label: "Duplicate / other", value: other, color: "#64748b" },
  ];
  const pct = data.total ? Math.round((data.completed / data.total) * 100) : 0;

  return (
    <div>
      <button onClick={() => go("jobs")} className="mb-3 flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"><Icon name="arrowLeft" className="h-3.5 w-3.5" />Jobs</button>
      <PageHead title={data.name} icon={<Icon name="jobs" className="h-5 w-5" />}
        sub={<span className="flex flex-wrap items-center gap-2"><JobPill s={data.status} />Profile {data.profileName ?? "—"} · created {dt(data.createdAt)} by {data.createdBy}</span>}
        actions={<>
          {can("jobs.create") && live && <Btn kind="ghost" disabled={busy} onClick={() => act("pause")}><Icon name="pause" />Pause</Btn>}
          {can("jobs.create") && data.status === "PAUSED" && <Btn kind="ghost" disabled={busy} onClick={() => act("resume")}><Icon name="play" />Resume</Btn>}
          {can("jobs.create") && (live || data.status === "PAUSED") && <Btn kind="ghost" disabled={busy} onClick={() => act("cancel")}><Icon name="x" />Cancel</Btn>}
          {can("jobs.create") && (data.tasks.dead || data.failed > 0) && <Btn kind="ghost" disabled={busy} onClick={() => act("retry")}><Icon name="refresh" />Retry failed</Btn>}
          <Btn kind="ghost" onClick={() => go(`leads?jobId=${id}`)}><Icon name="leads" />Leads</Btn>
          <Btn kind="ghost" onClick={() => download(`/jobs/${id}/results.csv`, "results.csv").catch((e) => toast("err", e.message))}><Icon name="download" />Results CSV</Btn>
          {!live && data.eligible > 0 && <Btn onClick={() => setExportOpen(true)}><Icon name="export" />Export eligible</Btn>}
        </>} />
      {data.error && <ErrorBox msg={data.error} />}
      <div className="grid gap-4 xl:grid-cols-3">
        <Panel title="Progress" className="xl:col-span-2">
          <div className="flex items-end justify-between"><div className="text-4xl font-semibold tabular-nums text-white">{pct}%</div><div className="text-right text-sm text-slate-400">{n(data.completed)} of {n(data.total)} leads · {n(data.remaining)} remaining</div></div>
          <div className="mt-3"><Progress total={Math.max(1, data.total)} segments={mix} /></div>
          <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi label="Live rate" accent="cyan" value={data.throughputPerSec ? `${data.throughputPerSec}/s` : "—"} sub="last 5 minutes, measured" />
            <Kpi label="Average rate" accent="indigo" value={data.avgPerSec ? `${data.avgPerSec}/s` : "—"} sub="since start" />
            <Kpi label="Elapsed" accent="slate" value={dur(data.elapsedSeconds)} />
            <Kpi label="ETA" accent="sky" value={data.etaSeconds ? dur(data.etaSeconds) : live ? "measuring…" : "—"} sub="from actual progress" />
          </div>
          <div className="mt-4 flex flex-wrap gap-2 text-xs">
            {Object.entries(data.tasks as Record<string, number>).map(([k, v]) => <Pill key={k}>{label(k)}: {n(v)}</Pill>)}
          </div>
        </Panel>
        <Panel title="Outcome">
          {data.completed ? <div className="flex flex-col items-center gap-3"><Donut data={mix} size={160} center={<><div className="text-xl font-semibold text-white">{n(data.eligible)}</div><div className="text-[11px] text-slate-500">eligible</div></>} /><Legend items={mix.map((m) => ({ ...m, value: n(m.value) }))} /></div> : <Empty title="No results yet" />}
        </Panel>
      </div>
      <div className="mt-4">
        <Tabs value={tab} onChange={setTab} tabs={[{ id: "errors", label: "Failed tasks", count: data.tasks.dead ?? 0 }, { id: "review", label: "Retrying", count: data.tasks.queued ?? 0 }, { id: "history", label: "History" }]} />
        <div className="mt-3">
          {tab === "errors" && <TaskTable id={id} status="dead" />}
          {tab === "review" && <TaskTable id={id} status="queued" />}
          {tab === "history" && <JobHistory id={id} />}
        </div>
      </div>
      <ExportModal open={exportOpen} onClose={() => setExportOpen(false)} jobId={id} />
    </div>
  );
}

function TaskTable({ id, status }: { id: string; status: string }) {
  const { data } = useApi<any[]>(`/jobs/${id}/tasks?status=${status}&limit=200`, [id, status], 5000);
  return (
    <Panel pad={false}>
      <DataTable rows={data ?? []} onRow={(r) => go(`leads/${r.lead_id}`)} empty={status === "dead" ? "No failed tasks" : "Nothing waiting"}
        cols={[
          { key: "lead", label: "Lead", render: (r) => <div><div className="text-slate-200">{r.full_name ?? "—"}</div><div className="font-mono text-xs text-slate-500">{fmtPhone(r.primary_e164)}</div></div> },
          { key: "attempts", label: "Attempts", render: (r) => `${r.attempts} / ${r.max_attempts}` },
          { key: "err", label: "Last error", render: (r) => <span className="text-xs text-rose-300">{r.last_error ?? "—"}</span> },
          { key: "next", label: status === "dead" ? "Finished" : "Next attempt", align: "right", render: (r) => <span className="text-xs text-slate-500">{dt(status === "dead" ? r.finished_at : r.run_after)}</span> },
        ]} />
    </Panel>
  );
}

function JobHistory({ id }: { id: string }) {
  const { data } = useApi<any[]>(`/jobs/${id}/history`, [id]);
  return (
    <Panel pad={false}>
      <DataTable rows={data ?? []} empty="No events"
        cols={[
          { key: "t", label: "Event", render: (e) => label(e.eventType) },
          { key: "a", label: "Actor", render: (e) => <span className="text-xs text-slate-400">{e.actor}</span> },
          { key: "d", label: "Details", render: (e) => <span className="font-mono text-[11px] text-slate-500">{JSON.stringify(e.after ?? e.before ?? {}).slice(0, 140)}</span> },
          { key: "at", label: "When", align: "right", render: (e) => <span className="text-xs text-slate-500">{dt(e.at)}</span> },
        ]} />
    </Panel>
  );
}
