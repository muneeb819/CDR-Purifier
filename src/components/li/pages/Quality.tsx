"use client";

import { useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import { Btn, DataTable, Donut, dt, Empty, ErrorBox, Field, go, HBars, inputCls, Kpi, label, Legend, n, PageHead, Panel, QUALITY_STYLE, Select, Skeleton, StackedBars, useAction, useApi, useCan, v1 } from "../kit";
import { useProjects } from "./shared";

const WEIGHT_LABELS: Record<string, string> = {
  phone_validity: "Phone validity", identity_completeness: "Identity completeness", address_completeness: "Address completeness",
  phone_ownership_match: "Phone ownership match", email_validity: "Email validity", record_consistency: "Record consistency",
};

export default function Quality(_: PageProps) {
  const [projectId, setProjectId] = useState("");
  const { data, error, reload } = useApi<any>(`/quality/summary${projectId ? `?projectId=${projectId}` : ""}`, [projectId]);
  const { data: models, reload: reloadModels } = useApi<any[]>("/quality/models");
  const { data: projects } = useProjects();
  const can = useCan();

  if (error) return <ErrorBox msg={error} />;
  if (!data) return <Skeleton h={400} />;
  const dist = (data.distribution as { category: string; n: number }[]).map((d) => ({ label: label(d.category), value: d.n, color: QUALITY_STYLE[d.category]?.hex ?? "#475569" }));
  const total = dist.reduce((a, b) => a + b.value, 0);

  return (
    <div>
      <PageHead title="Lead quality" icon={<Icon name="quality" className="h-5 w-5" />} sub="Explainable 0–100 scoring of data quality. Quality never decides compliance."
        actions={<Select className="!w-52" value={projectId} onChange={setProjectId} placeholder="All projects" options={(projects ?? []).map((p) => ({ value: p.id, label: p.name }))} />} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Average score" value={data.average ?? "—"} sub="assessed leads" icon={<Icon name="quality" />} />
        <Kpi label="Excellent + good" accent="emerald" value={n(dist.filter((d) => ["Excellent", "Good"].includes(d.label)).reduce((a, b) => a + b.value, 0))} />
        <Kpi label="Poor / invalid" accent="rose" value={n(dist.filter((d) => ["Poor", "Invalid"].includes(d.label)).reduce((a, b) => a + b.value, 0))} />
        <Kpi label="Active model" accent="violet" value={`v${data.model.version}`} sub={data.model.createdAt ? dt(data.model.createdAt) : "default weights"} />
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Panel title="Category distribution">
          {total ? <div className="flex flex-col items-center gap-3"><Donut data={dist} size={170} center={<><div className="text-xl font-semibold text-white">{n(total)}</div><div className="text-[11px] text-slate-500">leads</div></>} /><Legend items={dist.map((d) => ({ ...d, value: n(d.value) }))} /></div> : <Empty title="No leads yet" />}
        </Panel>
        <Panel title="Score histogram" className="xl:col-span-2">
          {data.histogram.length ? <StackedBars labels={data.histogram.map((h: any) => h.bucket)} series={[{ key: "n", label: "Leads", color: "#818cf8", values: data.histogram.map((h: any) => h.n) }]} height={220} /> : <Empty title="No scores yet" />}
        </Panel>
        <Panel title="Most frequent failed checks" sub="Last 90 days">
          {data.topFailed.length ? <HBars rows={data.topFailed.map((f: any) => ({ label: label(f.check_id), value: f.n, color: "#f97316" }))} /> : <Empty title="No failed checks" />}
        </Panel>
        <Panel title="Most frequently missing fields" sub="Last 90 days">
          {data.topMissing.length ? <HBars rows={data.topMissing.map((f: any) => ({ label: label(f.field), value: f.n, color: "#a78bfa" }))} /> : <Empty title="Nothing missing" />}
        </Panel>
        <Panel title="Model versions" pad={false}>
          <DataTable rows={models ?? []} empty="Default model (not yet customised)"
            cols={[
              { key: "v", label: "Version", render: (m) => <span className="font-medium">v{m.version}{m.active ? " · active" : ""}</span> },
              { key: "by", label: "By", render: (m) => <span className="text-xs text-slate-400">{m.createdBy}</span> },
              { key: "at", label: "Published", align: "right", render: (m) => <span className="text-xs text-slate-500">{dt(m.createdAt)}</span> },
            ]} />
        </Panel>
      </div>
      {can("profiles.manage") && <ModelEditor key={data.model.version} model={data.model} onDone={() => { reload(); reloadModels(); }} />}
    </div>
  );
}

function ModelEditor({ model, onDone }: { model: { weights: Record<string, number>; thresholds: Record<string, number> }; onDone: () => void }) {
  const [w, setW] = useState<Record<string, number>>(model.weights);
  const [t, setT] = useState<Record<string, number>>(model.thresholds);
  const [reason, setReason] = useState("");
  const { run, busy } = useAction();
  const totalW = Object.values(w).reduce((a, b) => a + Number(b || 0), 0);
  const publish = async () => {
    const r = await run(() => v1("/quality/models", { method: "POST", json: { weights: w, thresholds: t, reason } }), (m: any) => `Scoring model v${m.version} published`);
    if (r) { setReason(""); onDone(); }
  };
  return (
        <Panel className="mt-4" title="Scoring model editor" sub="Publishing creates a new version; past assessments keep the version they were scored with. Re-evaluate leads to apply it."
          right={<Btn disabled={busy || !(t.excellent > t.good && t.good > t.fair)} onClick={publish}>Publish new version</Btn>}>
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-3">
              <div className="text-xs font-medium uppercase tracking-wider text-slate-500">Weights (relative; total {totalW})</div>
              {Object.keys(WEIGHT_LABELS).map((k) => (
                <div key={k} className="flex items-center gap-3">
                  <span className="w-48 text-sm text-slate-300">{WEIGHT_LABELS[k]}</span>
                  <input type="range" min={0} max={50} value={w[k] ?? 0} onChange={(e) => setW({ ...w, [k]: Number(e.target.value) })} className="flex-1 accent-indigo-500" />
                  <span className="w-16 text-right text-sm tabular-nums text-slate-200">{w[k] ?? 0} <span className="text-xs text-slate-500">{totalW ? `${Math.round(((w[k] ?? 0) / totalW) * 100)}%` : ""}</span></span>
                </div>
              ))}
            </div>
            <div className="space-y-3">
              <div className="text-xs font-medium uppercase tracking-wider text-slate-500">Category thresholds</div>
              <div className="grid grid-cols-2 gap-3">
                {[["excellent", "Excellent at or above"], ["good", "Good at or above"], ["fair", "Fair at or above"], ["minEvaluatedWeight", "Min. evaluated weight %"]].map(([k, l]) => (
                  <Field key={k} label={l}><input type="number" className={inputCls} value={t[k] ?? ""} onChange={(e) => setT({ ...t, [k]: Number(e.target.value) })} /></Field>
                ))}
              </div>
              <p className="text-xs text-slate-500">Below “fair” is Poor. An invalid primary phone is always Invalid. If less than the minimum share of weight could be evaluated, the result is Insufficient data rather than a misleading score.</p>
              <Field label="Change note"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why the model is changing" /></Field>
              <Btn kind="subtle" size="sm" onClick={() => go("leads")}>Select leads to re-evaluate →</Btn>
            </div>
          </div>
        </Panel>
  );
}
