"use client";

import { useRef, useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import {
  ago, Btn, DataTable, download, dt, dur, Empty, ErrorBox, Field, go, inputCls, Kpi, label, orgHeader, PageHead, Panel, Pill, Progress, Select, Skeleton,
  useAction, useApi, useCan, useToast, v1,
} from "../kit";
import { useProfiles, useProjects } from "./shared";

const FIELDS = ["phone", "secondary_phone", "first_name", "last_name", "full_name", "email", "address", "city", "state", "zip", "country", "dob", "lead_source", "source_id", "campaign_id", "consent_date", "consent_type", "consent_source", "consent_evidence", "custom", "ignore"];
const IMPORT_STYLE: Record<string, string> = { UPLOADED: "bg-sky-500/15 text-sky-300 ring-sky-500/30", VALIDATING: "bg-indigo-500/15 text-indigo-300 ring-indigo-500/30", COMPLETED: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30", FAILED: "bg-rose-500/15 text-rose-300 ring-rose-500/30" };
const fmtBytes = (b: number | null) => (b == null ? "—" : b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export default function Imports({ segs }: PageProps) {
  if (segs[0] === "new") return <Wizard />;
  if (segs[0]) return <ImportDetail id={segs[0]} />;
  return <ImportList />;
}

function ImportList() {
  const { data, error, loading } = useApi<any[]>("/imports?limit=100", [], 8000);
  const can = useCan();
  return (
    <div>
      <PageHead title="Imports" icon={<Icon name="upload" className="h-5 w-5" />} sub="Every uploaded file with its validation counts and error report."
        actions={can("lists.upload") && <Btn onClick={() => go("imports/new")}><Icon name="upload" />New import</Btn>} />
      <ErrorBox msg={error} />
      <Panel pad={false}>
        {!data && loading ? <div className="p-4"><Skeleton h={240} /></div> : (
          <DataTable rows={data ?? []} onRow={(r) => go(`imports/${r.id}`)}
            empty={<Empty title="No imports yet" sub="Upload a CSV, Excel, JSON or JSONL file of leads." icon={<Icon name="upload" className="h-6 w-6" />} action={can("lists.upload") && <Btn onClick={() => go("imports/new")}>Upload a file</Btn>} />}
            cols={[
              { key: "filename", label: "File", render: (r) => <div><div className="font-medium text-slate-100">{r.filename}</div><div className="text-xs text-slate-500">{(r.format ?? "").toUpperCase()} · {fmtBytes(r.size_bytes)}{r.project_name ? ` · ${r.project_name}` : ""}</div></div> },
              { key: "status", label: "Status", render: (r) => <Pill cls={IMPORT_STYLE[r.status]}>{label(r.status)}</Pill> },
              { key: "total", label: "Rows", align: "right", render: (r) => r.total.toLocaleString() },
              { key: "accepted", label: "Accepted", align: "right", render: (r) => <span className="text-emerald-300">{r.accepted.toLocaleString()}</span> },
              { key: "invalid", label: "Invalid", align: "right", render: (r) => <span className={r.invalid ? "text-rose-300" : "text-slate-500"}>{r.invalid.toLocaleString()}</span> },
              { key: "duplicates", label: "Duplicates", align: "right", render: (r) => r.duplicates.toLocaleString() },
              { key: "by", label: "By", render: (r) => <span className="text-xs text-slate-500">{r.created_by}</span> },
              { key: "at", label: "Uploaded", align: "right", render: (r) => <span className="text-xs text-slate-500">{ago(r.created_at)}</span> },
            ]} />
        )}
      </Panel>
    </div>
  );
}

type Staged = { id: string; filename: string; format: string; size: number; headers: string[]; preview: Record<string, unknown>[]; suggestedMapping: Record<string, string> };

function Wizard() {
  const [step, setStep] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [projectId, setProjectId] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [staged, setStaged] = useState<Staged | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [profileId, setProfileId] = useState("");
  const [jobName, setJobName] = useState("");
  const [priority, setPriority] = useState("5");
  const [drag, setDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { data: projects } = useProjects();
  const { data: profiles } = useProfiles();
  const { run, busy } = useAction();
  const toast = useToast();

  const upload = () => {
    if (!file) return;
    const xhr = new XMLHttpRequest();
    const qs = new URLSearchParams({ filename: file.name, ...(projectId ? { projectId } : {}) });
    xhr.open("POST", `/api/v1/imports?${qs}`);
    Object.entries(orgHeader()).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (e) => e.lengthComputable && setProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      setProgress(null);
      let d: any = {};
      try { d = JSON.parse(xhr.responseText); } catch { /* not json */ }
      if (xhr.status >= 300) return toast("err", d?.error?.message ?? `Upload failed (HTTP ${xhr.status})`);
      setStaged(d);
      setMapping(d.suggestedMapping);
      setJobName(`Import ${d.filename}`);
      const proj = projects?.find((p) => p.id === projectId);
      if (proj?.profile_id) setProfileId(proj.profile_id);
      setStep(2);
    };
    xhr.onerror = () => { setProgress(null); toast("err", "Upload failed: network error"); };
    setProgress(0);
    xhr.send(file);
  };

  const commit = async (startJob: boolean) => {
    if (!staged) return;
    const r = await run(() => v1<{ importId: string; jobId: string | null }>(`/imports/${staged.id}/commit`, { method: "POST", json: { mapping, projectId: projectId || null, profileId: profileId || null, startJob, jobName, priority: Number(priority) } }), startJob ? "Import started and job queued" : "Import started");
    if (r) go(`imports/${r.importId}`);
  };

  const hasPhone = Object.values(mapping).includes("phone");
  const dupTargets = Object.values(mapping).filter((v, i, a) => !["custom", "ignore"].includes(v) && a.indexOf(v) !== i);

  return (
    <div>
      <button onClick={() => go("imports")} className="mb-3 flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"><Icon name="arrowLeft" className="h-3.5 w-3.5" />Imports</button>
      <PageHead title="Import leads" icon={<Icon name="upload" className="h-5 w-5" />} sub="Upload, map columns, choose how to process. Original values are always kept." />
      <div className="mb-5 flex items-center gap-2">
        {["Upload", "Map columns", "Process"].map((s, i) => (
          <div key={s} className="flex items-center gap-2">
            <div className={`grid h-7 w-7 place-items-center rounded-full text-xs font-semibold ${step > i + 1 ? "bg-emerald-500 text-white" : step === i + 1 ? "bg-indigo-500 text-white" : "bg-slate-800 text-slate-500"}`}>{step > i + 1 ? <Icon name="check" className="h-3.5 w-3.5" /> : i + 1}</div>
            <span className={`text-sm ${step === i + 1 ? "text-white" : "text-slate-500"}`}>{s}</span>
            {i < 2 && <div className="mx-2 h-px w-10 bg-white/10" />}
          </div>
        ))}
      </div>

      {step === 1 && (
        <Panel>
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Project (optional)" hint="Sets the default profile and groups the leads."><Select value={projectId} onChange={setProjectId} placeholder="No project" options={(projects ?? []).map((p) => ({ value: p.id, label: p.name }))} /></Field>
          </div>
          <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); setFile(e.dataTransfer.files[0] ?? null); }}
            onClick={() => inputRef.current?.click()}
            className={`mt-4 grid cursor-pointer place-items-center rounded-2xl border-2 border-dashed p-12 text-center transition ${drag ? "border-indigo-400 bg-indigo-500/10" : "border-white/10 hover:border-white/20 hover:bg-white/[0.02]"}`}>
            <input ref={inputRef} type="file" accept=".csv,.txt,.xlsx,.json,.jsonl,.ndjson" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <div className="grid h-14 w-14 place-items-center rounded-2xl bg-indigo-500/15 text-indigo-300"><Icon name="upload" className="h-7 w-7" /></div>
            {file ? <div className="mt-3"><div className="font-medium text-white">{file.name}</div><div className="text-sm text-slate-400">{fmtBytes(file.size)}</div></div>
              : <div className="mt-3"><div className="font-medium text-white">Drop a file here or click to choose</div><div className="text-sm text-slate-400">CSV, XLSX, JSON or JSONL with a header row</div></div>}
          </div>
          {progress !== null && <div className="mt-4"><Progress value={progress} total={100} /><div className="mt-1 text-xs text-slate-400">Uploading… {progress}%</div></div>}
          <div className="mt-4 flex justify-end"><Btn disabled={!file || progress !== null} onClick={upload}>Upload and preview</Btn></div>
        </Panel>
      )}

      {step === 2 && staged && (
        <Panel title="Map columns" sub={`${staged.filename} · ${staged.format.toUpperCase()} · ${staged.headers.length} columns. Suggested from the header names; adjust as needed.`}
          right={<div className="flex gap-2"><Btn kind="ghost" onClick={() => setStep(1)}>Back</Btn><Btn disabled={!hasPhone || dupTargets.length > 0} onClick={() => setStep(3)}>Continue</Btn></div>}>
          {!hasPhone && <div className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">Map one column to <b>phone</b>; it is required.</div>}
          {dupTargets.length > 0 && <div className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">These fields are mapped twice: {[...new Set(dupTargets)].join(", ")}</div>}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-white/[0.06] text-left text-[11px] uppercase tracking-wider text-slate-500"><th className="px-3 py-2">Column</th><th className="px-3 py-2">Maps to</th><th className="px-3 py-2">Sample values</th></tr></thead>
              <tbody>
                {staged.headers.map((h) => (
                  <tr key={h} className="border-b border-white/[0.03]">
                    <td className="px-3 py-2 font-medium text-slate-200">{h}</td>
                    <td className="px-3 py-2"><Select className="!w-52" value={mapping[h] ?? "custom"} onChange={(v) => setMapping({ ...mapping, [h]: v })} options={FIELDS.map((f) => ({ value: f, label: f === "custom" ? "Keep as custom field" : f === "ignore" ? "Ignore" : label(f) }))} /></td>
                    <td className="max-w-md truncate px-3 py-2 font-mono text-xs text-slate-400">{staged.preview.slice(0, 4).map((r) => String(r[h] ?? "")).filter(Boolean).join("  ·  ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {step === 3 && staged && (
        <Panel title="Processing" sub="Validation and normalization run in the background. A job then evaluates each accepted lead with the chosen profile.">
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Processing profile" hint="Defines which checks are required and what happens when they fail.">
              <Select value={profileId} onChange={setProfileId} placeholder="Choose a profile…" options={(profiles ?? []).map((p) => ({ value: p.id, label: `${p.name} (v${p.version})` }))} />
            </Field>
            <Field label="Job name"><input className={inputCls} value={jobName} onChange={(e) => setJobName(e.target.value)} /></Field>
            <Field label="Priority" hint="1 runs first, 9 runs last."><Select value={priority} onChange={setPriority} options={["1", "3", "5", "7", "9"].map((p) => ({ value: p, label: p }))} /></Field>
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Btn kind="ghost" onClick={() => setStep(2)}>Back</Btn>
            <Btn kind="ghost" disabled={busy} onClick={() => commit(false)}>Validate only</Btn>
            <Btn disabled={busy || !profileId} onClick={() => commit(true)}>Start import and processing</Btn>
          </div>
        </Panel>
      )}
    </div>
  );
}

function ImportDetail({ id }: { id: string }) {
  const { data, error } = useApi<any>(`/imports/${id}`, [id], 3000);
  const toast = useToast();
  if (error) return <ErrorBox msg={error} />;
  if (!data) return <Skeleton h={300} />;
  const errs = Object.fromEntries((data.errorCounts as { severity: string; n: number }[]).map((e) => [e.severity, e.n]));
  return (
    <div>
      <button onClick={() => go("imports")} className="mb-3 flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"><Icon name="arrowLeft" className="h-3.5 w-3.5" />Imports</button>
      <PageHead title={data.filename ?? "Import"} icon={<Icon name="upload" className="h-5 w-5" />} sub={<span className="flex items-center gap-2"><Pill cls={IMPORT_STYLE[data.status]}>{label(data.status)}</Pill>Uploaded {dt(data.createdAt)} by {data.createdBy}{data.durationMs ? ` · validated in ${dur(data.durationMs / 1000)}` : ""}</span>}
        actions={<>
          {data.jobId && <Btn kind="ghost" onClick={() => go(`jobs/${data.jobId}`)}><Icon name="jobs" />Open job</Btn>}
          <Btn kind="ghost" onClick={() => go(`leads?importId=${id}`)}><Icon name="leads" />View leads</Btn>
          {(errs.error || errs.warning) && <Btn kind="ghost" onClick={() => download(`/imports/${id}/errors.csv`, "errors.csv").catch((e) => toast("err", e.message))}><Icon name="download" />Error report</Btn>}
        </>} />
      {data.error && <ErrorBox msg={data.error} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Rows read" value={data.total.toLocaleString()} />
        <Kpi label="Accepted" accent="emerald" value={data.accepted.toLocaleString()} />
        <Kpi label="Invalid phone" accent="rose" value={data.invalid.toLocaleString()} />
        <Kpi label="Missing phone" accent="amber" value={data.missingPhone.toLocaleString()} />
        <Kpi label="Duplicates" accent="violet" value={data.duplicates.toLocaleString()} />
        <Kpi label="Error rows" accent="slate" value={(errs.error ?? 0).toLocaleString()} sub={`${errs.warning ?? 0} warnings`} />
      </div>
      {data.status === "VALIDATING" && <Panel className="mt-4"><div className="flex items-center gap-3 text-sm text-slate-300"><span className="h-2 w-2 animate-pulse rounded-full bg-indigo-400" />Validating and normalizing rows… this page refreshes automatically.</div></Panel>}
      <Panel title="Column mapping" className="mt-4">
        <div className="grid gap-2 md:grid-cols-3">{Object.entries(data.mapping ?? {}).map(([h, f]) => <div key={h} className="flex justify-between rounded-lg bg-white/[0.03] px-3 py-1.5 text-xs"><span className="text-slate-300">{h}</span><span className="text-slate-500">→ {String(f)}</span></div>)}</div>
      </Panel>
    </div>
  );
}
