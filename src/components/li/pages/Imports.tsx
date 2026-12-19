"use client";

import { useEffect, useRef, useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import {
  ago, Btn, DataTable, download, dt, dur, Empty, ErrorBox, Field, go, inputCls, Kpi, label, orgHeader, PageHead, Panel, Pill, Progress, Select, Skeleton,
  useAction, useApi, useCan, useToast, v1,
} from "../kit";
import { useProfiles, useProjects } from "./shared";

const FIELDS = ["phone", "secondary_phone", "first_name", "last_name", "full_name", "email", "address", "city", "state", "zip", "country", "dob", "lead_source", "source_id", "campaign_id", "consent_date", "consent_type", "consent_source", "consent_evidence", "custom", "ignore"];
const IMPORT_LABEL: Record<string, string> = { UPLOADED: "Waiting for column match", VALIDATING: "Checking file", COMPLETED: "File checked", FAILED: "Failed" };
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
      <PageHead title="Upload & scrub" icon={<Icon name="upload" className="h-5 w-5" />} sub="Upload a lead file, scrub it against DNC and litigator lists, then download the clean leads."
        actions={can("lists.upload") && <Btn onClick={() => go("imports/new")}><Icon name="upload" />Upload leads</Btn>} />
      <ErrorBox msg={error} />
      <Panel pad={false}>
        {!data && loading ? <div className="p-4"><Skeleton h={240} /></div> : (
          <DataTable rows={data ?? []} onRow={(r) => go(`imports/${r.id}`)}
            empty={<Empty title="No files uploaded yet" sub="Upload a CSV, Excel, JSON or JSONL file of leads to scrub it." icon={<Icon name="upload" className="h-6 w-6" />} action={can("lists.upload") && <Btn onClick={() => go("imports/new")}>Upload a file</Btn>} />}
            cols={[
              { key: "filename", label: "File", render: (r) => <div><div className="font-medium text-slate-100">{r.filename}</div><div className="text-xs text-slate-500">{(r.format ?? "").toUpperCase()} · {fmtBytes(r.size_bytes)}{r.project_name ? ` · ${r.project_name}` : ""}</div></div> },
              { key: "status", label: "Status", render: (r) => <span className="flex flex-col gap-1"><Pill cls={IMPORT_STYLE[r.status]}>{IMPORT_LABEL[r.status] ?? label(r.status)}</Pill>{r.status === "COMPLETED" && !r.job_id && <span className="text-[11px] text-amber-300">Not scrubbed</span>}</span> },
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
    const r = await run(() => v1<{ importId: string; jobId: string | null }>(`/imports/${staged.id}/commit`, { method: "POST", json: { mapping, projectId: projectId || null, profileId: profileId || null, startJob, jobName, priority: Number(priority) } }), startJob ? "Checking the file, then scrubbing" : "Checking the file (no scrub)");
    if (r) go(`imports/${r.importId}`);
  };

  const hasPhone = Object.values(mapping).includes("phone");
  const dupTargets = Object.values(mapping).filter((v, i, a) => !["custom", "ignore"].includes(v) && a.indexOf(v) !== i);

  return (
    <div>
      <button onClick={() => go("imports")} className="mb-3 flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"><Icon name="arrowLeft" className="h-3.5 w-3.5" />Imports</button>
      <PageHead title="Upload leads" icon={<Icon name="upload" className="h-5 w-5" />} sub="Three steps: upload the file, match its columns, then scrub. Your original file values are always kept." />
      <div className="mb-5 flex items-center gap-2">
        {["Upload file", "Match columns", "Scrub"].map((s, i) => (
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
        <Panel title="Match columns" sub={`${staged.filename} · ${staged.headers.length} columns. We guessed each match from the header names. Only the phone column is required.`}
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
        <Panel title="Scrub" sub="We check the file first (bad and duplicate numbers), then scrub every good lead against your DNC and litigator sources.">
          <ReadinessBox projectId={projectId} onDefault={(id) => !profileId && setProfileId(id)} />
          <details className="mt-4 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2">
            <summary className="cursor-pointer text-sm text-slate-300">More options (profile, job name, priority)</summary>
            <div className="mt-3 grid gap-4 md:grid-cols-3">
              <Field label="Scrub profile" hint="Which checks run. The default is DNC and Litigator Screening.">
                <Select value={profileId} onChange={setProfileId} placeholder="Default profile" options={(profiles ?? []).map((p) => ({ value: p.id, label: `${p.name} (v${p.version})` }))} />
              </Field>
              <Field label="Job name"><input className={inputCls} value={jobName} onChange={(e) => setJobName(e.target.value)} /></Field>
              <Field label="Priority" hint="1 runs first, 9 runs last."><Select value={priority} onChange={setPriority} options={["1", "3", "5", "7", "9"].map((p) => ({ value: p, label: p }))} /></Field>
            </div>
          </details>
          <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
            <Btn kind="ghost" onClick={() => setStep(2)}>Back</Btn>
            <button type="button" disabled={busy} onClick={() => commit(false)} className="text-xs text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline disabled:opacity-50" title="Checks the file for bad and duplicate numbers but does not scrub. You can scrub it later from its page.">Check file only, scrub later</button>
            <Btn disabled={busy} onClick={() => commit(true)}><Icon name="shield" />Scrub leads</Btn>
          </div>
        </Panel>
      )}
    </div>
  );
}

type Readiness = { ready: boolean; partial: boolean; summary: string; fix: string | null; checks: { check: string; label: string; covered: boolean; source: string | null; problem: string | null }[]; defaultProfileId?: string | null };

/** Says, before and after a scrub, whether DNC and litigator checks can actually run, and how to fix it if not. */
function ReadinessBox({ projectId, readiness, onDefault }: { projectId?: string; readiness?: Readiness; onDefault?: (id: string) => void }) {
  const { data } = useApi<Readiness>(readiness ? null : `/scrub-readiness${projectId ? `?projectId=${projectId}` : ""}`, [projectId]);
  const r = readiness ?? data;
  const defaultId = r?.defaultProfileId;
  useEffect(() => {
    if (defaultId && onDefault) onDefault(defaultId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultId]);
  if (!r) return <Skeleton h={60} />;
  const tone = r.ready ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200" : "border-amber-500/40 bg-amber-500/10 text-amber-100";
  return (
    <div className={`rounded-xl border px-4 py-3 text-sm ${tone}`}>
      <div className="flex items-start gap-2"><Icon name={r.ready ? "check" : "alert"} className="mt-0.5 h-4 w-4 shrink-0" /><div className="font-medium">{r.summary}</div></div>
      <ul className="mt-2 grid gap-1 pl-6 text-xs sm:grid-cols-3">
        {r.checks.map((c) => <li key={c.check}><span className={c.covered ? "text-emerald-300" : "text-amber-300"}>{c.covered ? "✓" : "✗"}</span> {c.label}: <span className="opacity-80">{c.covered ? c.source : c.problem}</span></li>)}
      </ul>
      {r.fix && <div className="mt-2 flex flex-wrap items-center gap-2 pl-6 text-xs"><span className="opacity-90">{r.fix}</span><Btn size="sm" kind="ghost" onClick={() => go("providers")}>Open Providers & lists</Btn></div>}
    </div>
  );
}

function ImportDetail({ id }: { id: string }) {
  const { data, error, reload } = useApi<any>(`/imports/${id}`, [id], 3000);
  const job = useApi<any>(data?.jobId ? `/jobs/${data.jobId}` : null, [data?.jobId], 3000);
  const toast = useToast();
  const can = useCan();
  const { run, busy } = useAction();
  if (error) return <ErrorBox msg={error} />;
  if (!data) return <Skeleton h={300} />;
  const errs = Object.fromEntries((data.errorCounts as { severity: string; n: number }[]).map((e) => [e.severity, e.n]));
  const res = data.result ?? { keep: 0, remove: 0, review: 0, waiting: 0, topReasons: [] };
  const j = job.data;
  const jobDone = j && ["COMPLETED", "PARTIALLY_COMPLETED", "CANCELLED", "FAILED"].includes(j.status);
  // One plain step tracker: Uploaded, File checked, Scrubbing, Done.
  const stage = data.status === "FAILED" ? -1 : data.status === "UPLOADED" ? 0 : data.status === "VALIDATING" ? 1 : !data.jobId ? 2 : jobDone ? 4 : 3;
  const steps = ["Uploaded", "File checked", "Scrubbing", "Done"];
  const scrubNow = async () => {
    const r = await run(() => v1(`/imports/${id}/scrub`, { method: "POST", json: {} }), "Scrub started");
    if (r) reload();
  };
  const dl = (decision: string, name: string) => download(`/leads/export.csv?${new URLSearchParams({ importId: id, ...(decision ? { decision } : {}) })}`, name).catch((e) => toast("err", e.message));
  const base = (data.filename ?? "leads").replace(/\.[^.]+$/, "");
  return (
    <div>
      <button onClick={() => go("imports")} className="mb-3 flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"><Icon name="arrowLeft" className="h-3.5 w-3.5" />Upload & scrub</button>
      <PageHead title={data.filename ?? "Upload"} icon={<Icon name="upload" className="h-5 w-5" />} sub={<span>Uploaded {dt(data.createdAt)} by {data.createdBy}{data.durationMs ? ` · checked in ${dur(data.durationMs / 1000)}` : ""}</span>}
        actions={<>
          {data.jobId && <Btn kind="ghost" onClick={() => go(`jobs/${data.jobId}`)}><Icon name="jobs" />Job details</Btn>}
          <Btn kind="ghost" onClick={() => go(`leads?importId=${id}`)}><Icon name="leads" />View leads</Btn>
        </>} />
      {data.error && <ErrorBox msg={data.error} />}

      <Panel>
        <ol className="flex flex-wrap items-center gap-2 text-sm">
          {steps.map((s, i) => {
            const done = stage > i || stage === 4;
            const now = stage === i || (i === 2 && stage === 3);
            return (
              <li key={s} className="flex items-center gap-2">
                <span className={`grid h-6 w-6 place-items-center rounded-full text-[11px] font-semibold ${done ? "bg-emerald-500 text-white" : now ? "bg-indigo-500 text-white" : "bg-slate-800 text-slate-500"}`}>{done ? "✓" : i + 1}</span>
                <span className={done || now ? "text-white" : "text-slate-500"}>{s}</span>
                {i < steps.length - 1 && <span className="mx-1 h-px w-8 bg-white/10" />}
              </li>
            );
          })}
        </ol>
        <div className="mt-3 text-sm text-slate-300">
          {stage === -1 && "The file could not be checked. The reason is shown above; upload it again after fixing it."}
          {stage === 0 && "Columns are not matched yet. Upload the file again to finish."}
          {stage === 1 && <span className="flex items-center gap-2"><span className="h-2 w-2 animate-pulse rounded-full bg-indigo-400" />Checking the file for bad and duplicate numbers… this page updates by itself.</span>}
          {stage === 2 && <span className="flex flex-wrap items-center gap-3"><span className="text-amber-200">This file was checked but not scrubbed yet.</span>{can("jobs.create") && <Btn disabled={busy} onClick={scrubNow}><Icon name="shield" />Scrub these leads now</Btn>}</span>}
          {stage === 3 && <span className="flex items-center gap-2"><span className="h-2 w-2 animate-pulse rounded-full bg-indigo-400" />Scrubbing: {(j?.completed ?? 0).toLocaleString()} of {(j?.total ?? 0).toLocaleString()} leads done. This page updates by itself.</span>}
          {stage === 4 && "Scrub finished. Download your clean leads below."}
        </div>
      </Panel>

      {(stage >= 2 || res.review > 0) && <div className="mt-4"><ReadinessBox readiness={data.readiness} /></div>}

      {stage >= 3 && (
        <Panel className="mt-4" title="Scrub result" sub="Keep = safe to dial under your profile. Remove = matched a DNC, litigator or your own Do-Not-Call list, or the number is bad. Needs review = a check could not run or needs a person to look.">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi label="Keep" accent="emerald" value={res.keep.toLocaleString()} />
            <Kpi label="Remove" accent="rose" value={res.remove.toLocaleString()} />
            <Kpi label="Needs review" accent="amber" value={res.review.toLocaleString()} />
            <Kpi label="Still scrubbing" accent="slate" value={res.waiting.toLocaleString()} />
          </div>
          {res.topReasons?.length > 0 && (
            <div className="mt-4">
              <div className="mb-2 text-xs uppercase tracking-wider text-slate-500">Why leads were removed or need review</div>
              <ul className="space-y-1 text-sm">{res.topReasons.map((r: { decision: string; reason: string; n: number }, i: number) => <li key={i} className="flex gap-3"><span className={`w-16 shrink-0 text-right font-mono ${r.decision === "BLOCKED" ? "text-rose-300" : "text-amber-300"}`}>{r.n.toLocaleString()}</span><span className="text-slate-300">{r.reason}</span></li>)}</ul>
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Btn disabled={!res.keep} onClick={() => dl("ELIGIBLE_UNDER_POLICY,CONDITIONALLY_ELIGIBLE", `${base}-keep.csv`)}><Icon name="download" />Download leads to keep ({res.keep.toLocaleString()})</Btn>
            <Btn kind="ghost" disabled={!res.remove} onClick={() => dl("BLOCKED", `${base}-removed.csv`)}><Icon name="download" />Removed</Btn>
            <Btn kind="ghost" disabled={!res.review} onClick={() => dl("REVIEW_REQUIRED", `${base}-needs-review.csv`)}><Icon name="download" />Needs review</Btn>
            <Btn kind="ghost" onClick={() => dl("", `${base}-all-with-reasons.csv`)}><Icon name="download" />All leads with reasons</Btn>
          </div>
        </Panel>
      )}

      <Panel className="mt-4" title="File check" sub="Bad, missing and duplicate phone numbers are set aside before the scrub.">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Kpi label="Rows read" value={data.total.toLocaleString()} />
          <Kpi label="Good numbers" accent="emerald" value={data.accepted.toLocaleString()} />
          <Kpi label="Bad numbers" accent="rose" value={data.invalid.toLocaleString()} />
          <Kpi label="Missing number" accent="amber" value={data.missingPhone.toLocaleString()} />
          <Kpi label="Duplicates" accent="violet" value={data.duplicates.toLocaleString()} />
          <Kpi label="Problem rows" accent="slate" value={(errs.error ?? 0).toLocaleString()} sub={`${errs.warning ?? 0} warnings`} />
        </div>
        {(errs.error || errs.warning) ? <div className="mt-3"><Btn size="sm" kind="ghost" onClick={() => download(`/imports/${id}/errors.csv`, "errors.csv").catch((e) => toast("err", e.message))}><Icon name="download" />Download problem rows</Btn></div> : null}
      </Panel>

      <details className="mt-4 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3">
        <summary className="cursor-pointer text-sm text-slate-300">Column matches</summary>
        <div className="mt-3 grid gap-2 md:grid-cols-3">{Object.entries(data.mapping ?? {}).map(([h, f]) => <div key={h} className="flex justify-between rounded-lg bg-white/[0.03] px-3 py-1.5 text-xs"><span className="text-slate-300">{h}</span><span className="text-slate-500">→ {String(f)}</span></div>)}</div>
      </details>
    </div>
  );
}
