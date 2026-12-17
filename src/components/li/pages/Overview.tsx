"use client";

import { useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import {
  ageMs, ago, Area, Btn, DECISION_STYLE, Donut, dur, Empty, ErrorBox, go, HBars, Kpi, label, Legend, n, PageHead, Panel, pctf, QUALITY_STYLE,
  Select, Skeleton, StackedBars, useApi, useCan,
} from "../kit";

type Dash = {
  days: number;
  totals: Record<string, number>;
  daily: { day: string; classification: string; n: number }[];
  jobs: Record<string, number | null>;
  providers: { id: string; name: string; adapter: string; enabled: boolean; requests: number; failures: number; avg_ms: number | null }[];
  recent: { id: number; at: string; eventType: string; actor: string; entityType: string; reason: string | null }[];
  quality: { category: string; n: number }[];
  throughput: { hour: string; n: number }[];
  worker: { started: boolean; running: number; concurrency: number; processed: number; failed: number; lastTick: string | null; upSince: string };
};

const DEC_ORDER = ["ELIGIBLE_UNDER_POLICY", "CONDITIONALLY_ELIGIBLE", "REVIEW_REQUIRED", "BLOCKED", "PENDING", "NOT_EVALUATED"];

export default function Overview(_: PageProps) {
  const [days, setDays] = useState("30");
  const { data, error, loading } = useApi<Dash>(`/dashboard?days=${days}`, [days], 15000);
  const can = useCan();

  const t = data?.totals ?? {};
  const dayLabels = [...new Set((data?.daily ?? []).map((d) => d.day))];
  const series = DEC_ORDER.slice(0, 4).map((k) => ({
    key: k, label: DECISION_STYLE[k].label, color: DECISION_STYLE[k].hex,
    values: dayLabels.map((d) => data?.daily.find((x) => x.day === d && x.classification === k)?.n ?? 0),
  }));
  const decData = [
    { label: "Eligible", value: t.eligible ?? 0, color: DECISION_STYLE.ELIGIBLE_UNDER_POLICY.hex },
    { label: "Conditional", value: t.conditional ?? 0, color: DECISION_STYLE.CONDITIONALLY_ELIGIBLE.hex },
    { label: "Review", value: t.review ?? 0, color: DECISION_STYLE.REVIEW_REQUIRED.hex },
    { label: "Blocked", value: t.blocked ?? 0, color: DECISION_STYLE.BLOCKED.hex },
  ];
  const qData = (data?.quality ?? []).map((q) => ({ label: label(q.category), value: q.n, color: QUALITY_STYLE[q.category]?.hex ?? "#475569" }));
  const w = data?.worker;
  const workerOk = !!w?.started && ageMs(w.lastTick) < 60_000;

  return (
    <div>
      <PageHead
        title="Overview"
        icon={<Icon name="overview" className="h-5 w-5" />}
        sub="Live figures from the database. Nothing on this page is estimated or simulated."
        actions={
          <>
            <Select value={days} onChange={setDays} options={[{ value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }]} className="!w-40" />
            {can("lists.upload") && <Btn onClick={() => go("imports/new")}><Icon name="upload" />Upload leads</Btn>}
          </>
        }
      />
      <ErrorBox msg={error} />
      {!data && loading ? (
        <div className="grid gap-4 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={100} />)}</div>
      ) : data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Kpi label="Leads" value={n(t.total)} sub={`${n(t.processed)} processed`} icon={<Icon name="leads" />} onClick={() => go("leads")} />
            <Kpi label="Eligible" accent="emerald" value={n(t.eligible)} sub={`${pctf(t.eligible, t.processed)} of processed`} icon={<Icon name="check" />} onClick={() => go("leads?decision=ELIGIBLE_UNDER_POLICY")} />
            <Kpi label="Blocked" accent="rose" value={n(t.blocked)} sub={`${pctf(t.blocked, t.processed)} of processed`} icon={<Icon name="ban" />} onClick={() => go("leads?decision=BLOCKED")} />
            <Kpi label="Needs review" accent="amber" value={n(t.review)} sub="Human review queue" icon={<Icon name="alert" />} onClick={() => go("compliance")} />
            <Kpi label="In progress" accent="sky" value={n(t.pending)} sub={`${n(data.jobs.active)} active job(s)`} icon={<Icon name="jobs" />} onClick={() => go("jobs")} />
            <Kpi label="Invalid / duplicate" accent="slate" value={`${n(t.invalid)} / ${n(t.duplicates)}`} sub="Rejected at intake" icon={<Icon name="x" />} />
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <Panel title="Decisions per day" sub={`Engine and reviewer decisions, last ${data.days} days`} className="xl:col-span-2">
              {dayLabels.length ? (
                <>
                  <StackedBars labels={dayLabels.map((d) => d.slice(5))} series={series} height={220} />
                  <div className="mt-3"><Legend items={series.map((s) => ({ label: s.label, color: s.color, value: n(s.values.reduce((a, b) => a + b, 0)) }))} /></div>
                </>
              ) : <Empty title="No decisions in this period" sub="Upload a lead file and run a processing job to see results here." />}
            </Panel>
            <Panel title="Current decision mix" sub="All active leads">
              {t.processed ? (
                <div className="flex flex-col items-center gap-4">
                  <Donut data={decData} center={<><div className="text-2xl font-semibold text-white">{pctf(t.eligible + t.conditional, t.processed)}</div><div className="text-[11px] text-slate-500">callable under policy</div></>} />
                  <Legend items={decData.map((d) => ({ ...d, value: n(d.value) }))} />
                </div>
              ) : <Empty title="No processed leads yet" />}
            </Panel>
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <Panel title="Quality distribution" sub="Separate from compliance: a high score never makes a lead callable">
              {qData.length ? <HBars rows={qData.map((q) => ({ label: q.label, value: q.value, color: q.color }))} /> : <Empty title="No quality assessments yet" />}
            </Panel>
            <Panel title="Throughput, last 24 h" sub="Leads finished per hour (measured)">
              {data.throughput.length ? <Area points={data.throughput.map((p) => ({ label: p.hour, value: p.n }))} height={150} /> : <Empty title="No processing in the last 24 hours" />}
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                <div className="rounded-lg bg-white/[0.03] p-2"><div className="text-slate-500">Jobs</div><div className="text-sm font-semibold text-white">{n(data.jobs.jobs)}</div></div>
                <div className="rounded-lg bg-white/[0.03] p-2"><div className="text-slate-500">Avg duration</div><div className="text-sm font-semibold text-white">{dur(data.jobs.avg_duration_s)}</div></div>
                <div className="rounded-lg bg-white/[0.03] p-2"><div className="text-slate-500">Failed</div><div className="text-sm font-semibold text-white">{n(data.jobs.failed)}</div></div>
              </div>
            </Panel>
            <Panel title="Platform health" right={<span className={`flex items-center gap-1.5 text-xs ${workerOk ? "text-emerald-300" : "text-amber-300"}`}><span className={`h-2 w-2 rounded-full ${workerOk ? "bg-emerald-400" : "bg-amber-400"}`} />{workerOk ? "Workers running" : w?.started ? "Worker idle" : "Workers off"}</span>}>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-slate-400">Worker slots</span><span className="text-slate-200">{w ? `${w.running} / ${w.concurrency} busy` : "—"}</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Tasks done since start</span><span className="text-slate-200">{n(w?.processed)} ({n(w?.failed)} failed)</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Last heartbeat</span><span className="text-slate-200">{ago(w?.lastTick)}</span></div>
                <div className="mt-3 border-t border-white/[0.05] pt-3 text-xs font-medium uppercase tracking-wider text-slate-500">Providers, last 24 h</div>
                {data.providers.map((p) => (
                  <div key={p.id} className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2"><span className={`h-1.5 w-1.5 rounded-full ${p.enabled ? (p.failures ? "bg-amber-400" : "bg-emerald-400") : "bg-slate-600"}`} /><span className="text-slate-300">{p.name}</span></span>
                    <span className="text-slate-500">{p.enabled ? `${n(p.requests)} req · ${n(p.failures)} fail${p.avg_ms ? ` · ${p.avg_ms} ms` : ""}` : "disabled"}</span>
                  </div>
                ))}
              </div>
            </Panel>
          </div>

          <Panel title="Recent activity" sub="From the append-only audit trail" right={can("audit.view") && <Btn kind="subtle" size="sm" onClick={() => go("audit")}>Open audit trail</Btn>} pad={false}>
            {data.recent.length ? (
              <ul className="divide-y divide-white/[0.04]">
                {data.recent.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-white/[0.04] text-slate-400"><Icon name={e.eventType.startsWith("export") ? "export" : e.eventType.startsWith("import") ? "upload" : e.eventType.startsWith("job") ? "jobs" : e.eventType.startsWith("decision") ? "shield" : "audit"} className="h-3.5 w-3.5" /></span>
                      <span className="truncate text-slate-200">{label(e.eventType.replace(".", " "))}</span>
                      <span className="hidden truncate text-xs text-slate-500 md:inline">{e.actor}{e.reason ? ` — ${e.reason}` : ""}</span>
                    </span>
                    <span className="shrink-0 text-xs text-slate-500">{ago(e.at)}</span>
                  </li>
                ))}
              </ul>
            ) : <Empty title="No activity yet" />}
          </Panel>
        </div>
      ) : null}
    </div>
  );
}
