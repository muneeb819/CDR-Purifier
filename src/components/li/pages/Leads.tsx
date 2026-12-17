"use client";

import { useEffect, useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import {
  ago, Btn, DataTable, DecisionPill, download, dt, Empty, ErrorBox, Field, fmtPhone, go, hashQuery, inputCls, Json, KV, label, Modal, PageHead, Pager, Panel,
  Pill, QualityPill, Select, Skeleton, StatusPill, Tabs, TestBadge, useAction, useApi, useCan, useToast, v1, Gauge, QUALITY_STYLE, DECISION_STYLE,
} from "../kit";
import { ExportModal, ReprocessModal, useProfiles, useProjects } from "./shared";

type LeadRow = Record<string, any>;
const DECISIONS = ["ELIGIBLE_UNDER_POLICY", "CONDITIONALLY_ELIGIBLE", "REVIEW_REQUIRED", "BLOCKED", "PENDING", "NOT_EVALUATED"];
const QUALITY = ["EXCELLENT", "GOOD", "FAIR", "POOR", "INVALID", "INSUFFICIENT_DATA"];
const STATUSES = ["NEW", "QUEUED", "PROCESSING", "PROCESSED", "DUPLICATE", "REJECTED"];

export default function Leads({ segs }: PageProps) {
  if (segs[0]) return <LeadDetail id={segs[0]} />;
  return <LeadList />;
}

function LeadList() {
  const init = hashQuery();
  const [f, setF] = useState<Record<string, string>>(() => Object.fromEntries(["q", "decision", "quality", "status", "projectId", "importId", "jobId", "state", "duplicate"].map((k) => [k, init.get(k) ?? ""])));
  const [q, setQ] = useState(f.q);
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "created", dir: "desc" });
  const [offset, setOffset] = useState(0);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [modal, setModal] = useState<"" | "reprocess" | "export" | "new">("");
  const { data: projects } = useProjects();
  const can = useCan();
  const toast = useToast();
  const limit = 50;
  const params = new URLSearchParams(Object.entries({ ...f, sort: sort.key, dir: sort.dir, limit: String(limit), offset: String(offset) }).filter(([, v]) => v));
  const { data, error, loading, reload } = useApi<{ rows: LeadRow[]; total: number }>(`/leads?${params}`, [params.toString()]);

  useEffect(() => {
    const h = setTimeout(() => { setF((x) => ({ ...x, q })); setOffset(0); }, 350);
    return () => clearTimeout(h);
  }, [q]);
  const set = (k: string, v: string) => { setF((x) => ({ ...x, [k]: v })); setOffset(0); setSel(new Set()); };
  const activeFilters = Object.entries(f).filter(([k, v]) => v && k !== "q");

  return (
    <div>
      <PageHead title="Leads" icon={<Icon name="leads" className="h-5 w-5" />} sub="Search, filter and inspect every lead with its original data, quality, compliance evidence and decision history."
        actions={<>
          {can("exports.approve") && <Btn kind="ghost" onClick={() => download(`/leads/export.csv?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`, "leads.csv").catch((e) => toast("err", e.message))}><Icon name="download" />CSV</Btn>}
          {can("leads.create") && <Btn kind="ghost" onClick={() => setModal("new")}><Icon name="plus" />Add lead</Btn>}
          {can("lists.upload") && <Btn onClick={() => go("imports/new")}><Icon name="upload" />Upload file</Btn>}
        </>} />
      <Panel pad={false}>
        <div className="flex flex-wrap items-end gap-2 border-b border-white/[0.05] p-3">
          <div className="relative min-w-[220px] flex-1">
            <span className="pointer-events-none absolute left-3 top-2.5 text-slate-500"><Icon name="search" /></span>
            <input className={`${inputCls} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Phone (last 4+ digits), name, email or source ID" />
          </div>
          <Select className="!w-44" value={f.decision} onChange={(v) => set("decision", v)} placeholder="Any decision" options={DECISIONS.map((d) => ({ value: d, label: DECISION_STYLE[d].label }))} />
          <Select className="!w-40" value={f.quality} onChange={(v) => set("quality", v)} placeholder="Any quality" options={QUALITY} />
          <Select className="!w-36" value={f.status} onChange={(v) => set("status", v)} placeholder="Any status" options={STATUSES} />
          <Select className="!w-44" value={f.projectId} onChange={(v) => set("projectId", v)} placeholder="All projects" options={(projects ?? []).map((p) => ({ value: p.id, label: p.name }))} />
          <input className={`${inputCls} !w-20`} value={f.state} onChange={(e) => set("state", e.target.value.toUpperCase().slice(0, 2))} placeholder="State" />
          <Btn kind="subtle" onClick={() => reload()} title="Refresh"><Icon name="refresh" /></Btn>
        </div>
        {(activeFilters.length > 0 || sel.size > 0) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.05] bg-white/[0.015] px-3 py-2 text-xs">
            {activeFilters.map(([k, v]) => (
              <button key={k} onClick={() => set(k, "")} className="flex items-center gap-1 rounded-full bg-indigo-500/15 px-2 py-0.5 text-indigo-200 ring-1 ring-indigo-400/20">
                {label(k)}: {k.endsWith("Id") ? v.slice(0, 8) : label(v)} <Icon name="x" className="h-3 w-3" />
              </button>
            ))}
            {sel.size > 0 && (
              <span className="ml-auto flex items-center gap-2">
                <span className="text-slate-400">{sel.size} selected</span>
                {can("jobs.create") && <Btn size="sm" kind="ghost" onClick={() => setModal("reprocess")}>Re-evaluate</Btn>}
                <Btn size="sm" kind="ghost" onClick={() => setModal("export")}>Export</Btn>
                <Btn size="sm" kind="subtle" onClick={() => setSel(new Set())}>Clear</Btn>
              </span>
            )}
          </div>
        )}
        <ErrorBox msg={error} />
        {!data && loading ? <div className="p-4"><Skeleton h={300} /></div> : (
          <DataTable<LeadRow>
            rows={data?.rows ?? []}
            selectable selected={sel} onSelect={setSel}
            sort={sort} onSort={(k) => setSort((s) => ({ key: k, dir: s.key === k && s.dir === "desc" ? "asc" : "desc" }))}
            onRow={(r) => go(`leads/${r.id}`)}
            empty={<Empty title="No leads match" sub="Change the filters, or upload a file to get started." icon={<Icon name="leads" className="h-6 w-6" />} />}
            cols={[
              { key: "name", label: "Lead", sort: "name", render: (r) => <div><div className="font-medium text-slate-100">{r.full_name || [r.first_name, r.last_name].filter(Boolean).join(" ") || <span className="text-slate-500">Unnamed</span>}</div><div className="text-xs text-slate-500">{r.email ?? ""}</div></div> },
              { key: "phone", label: "Phone", render: (r) => <span className="font-mono text-xs text-slate-300">{fmtPhone(r.primary_e164)}</span> },
              { key: "state", label: "State", sort: "state", render: (r) => r.state ?? "—" },
              { key: "project", label: "Project", render: (r) => <span className="text-xs text-slate-400">{r.project_name ?? "—"}</span> },
              { key: "status", label: "Status", render: (r) => <Pill>{label(r.duplicate_of ? "DUPLICATE" : r.status)}</Pill> },
              { key: "score", label: "Quality", sort: "score", render: (r) => <QualityPill q={r.quality_category} score={r.quality_score} /> },
              { key: "decision", label: "Decision", sort: "decision", render: (r) => <div title={r.decision_reason ?? ""}><DecisionPill d={r.decision} /></div> },
              { key: "created", label: "Added", sort: "created", align: "right", render: (r) => <span className="text-xs text-slate-500">{ago(r.created_at)}</span> },
            ]}
          />
        )}
        {data && <Pager total={data.total} limit={limit} offset={offset} onChange={setOffset} />}
      </Panel>
      <ReprocessModal open={modal === "reprocess"} onClose={() => setModal("")} leadIds={[...sel]} />
      <ExportModal open={modal === "export"} onClose={() => setModal("")} leadIds={[...sel]} />
      <NewLeadModal open={modal === "new"} onClose={() => setModal("")} onDone={reload} />
    </div>
  );
}

function NewLeadModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const { data: profiles } = useProfiles();
  const { data: projects } = useProjects();
  const [l, setL] = useState<Record<string, string>>({});
  const [profileId, setProfileId] = useState("");
  const [projectId, setProjectId] = useState("");
  const { run, busy } = useAction();
  const fields: [string, string][] = [["first_name", "First name"], ["last_name", "Last name"], ["phone", "Phone *"], ["email", "Email"], ["address", "Address"], ["city", "City"], ["state", "State"], ["zip", "ZIP"], ["lead_source", "Lead source"], ["consent_date", "Consent date"], ["consent_source", "Consent source / URL"], ["consent_evidence", "Consent evidence (certificate URL)"]];
  const submit = async () => {
    const r = await run(() => v1<{ jobId: string | null }>("/leads", { method: "POST", json: { lead: l, profileId: profileId || undefined, projectId: projectId || undefined } }), "Lead submitted");
    if (r) {
      onClose();
      setL({});
      onDone();
      if (r.jobId) go(`jobs/${r.jobId}`);
    }
  };
  return (
    <Modal open={open} onClose={onClose} wide title="Add a lead manually"
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy || !l.phone} onClick={submit}>{profileId ? "Submit and process" : "Submit"}</Btn></>}>
      <div className="grid gap-3 md:grid-cols-3">
        {fields.map(([k, lab]) => (
          <Field key={k} label={lab}><input className={inputCls} value={l[k] ?? ""} onChange={(e) => setL({ ...l, [k]: e.target.value })} /></Field>
        ))}
        <Field label="Project"><Select value={projectId} onChange={setProjectId} placeholder="None" options={(projects ?? []).map((p) => ({ value: p.id, label: p.name }))} /></Field>
        <Field label="Process with profile" hint="Leave empty to only store and validate."><Select value={profileId} onChange={setProfileId} placeholder="Do not process now" options={(profiles ?? []).map((p) => ({ value: p.id, label: p.name }))} /></Field>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------ detail */

const CAT_LABEL: Record<string, string> = {
  internal_dnc: "Internal suppression", national_dnc: "National DNC", state_dnc: "State DNC", litigator: "Litigator / TCPA risk", reassigned: "Reassigned number",
  line_type: "Line type", calling_time: "Calling time", consent: "Consent", ai_automated: "AI / automated calling",
};

function LeadDetail({ id }: { id: string }) {
  const { data, error, reload } = useApi<any>(`/leads/${id}`, [id]);
  const [tab, setTab] = useState("summary");
  const [modal, setModal] = useState<"" | "override" | "anonymize" | "reprocess" | "suppress">("");
  const can = useCan();
  if (error) return <ErrorBox msg={error} />;
  if (!data) return <Skeleton h={400} />;
  const l = data.lead;
  const lastQ = data.quality[0];
  const lastDec = data.decisions[0];
  const latestAssessment = data.assessments[0];
  const currentChecks = (data.checks as any[]).filter((c) => !latestAssessment || c.assessmentId === latestAssessment.id);
  const anyTest = currentChecks.some((c) => c.isTest) || (data.enrichment as any[]).some((e) => e.isTest);
  const name = l.fullName || [l.firstName, l.lastName].filter(Boolean).join(" ") || "Unnamed lead";

  return (
    <div>
      <button onClick={() => go("leads")} className="mb-3 flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"><Icon name="arrowLeft" className="h-3.5 w-3.5" />All leads</button>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-white/[0.06] bg-gradient-to-r from-slate-900 via-slate-900/80 to-indigo-950/40 p-5">
        <div className="flex items-center gap-4">
          <div className="grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-indigo-500/40 to-cyan-500/30 text-lg font-semibold uppercase text-white ring-1 ring-white/10">{name.slice(0, 2)}</div>
          <div>
            <div className="flex flex-wrap items-center gap-2"><h1 className="text-xl font-semibold text-white">{name}</h1>{anyTest && <TestBadge />}</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-400">
              <span className="font-mono">{fmtPhone(l.primaryE164)}</span>
              {l.email && <span>{l.email}</span>}
              {(l.city || l.state) && <span>{[l.city, l.state, l.zip].filter(Boolean).join(", ")}</span>}
              <span className="text-xs text-slate-500">Added {dt(l.createdAt)}</span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-5">
          <div className="text-center">
            <Gauge value={l.qualityScore ?? 0} size={84} color={QUALITY_STYLE[l.qualityCategory ?? "NOT_ASSESSED"]?.hex} />
            <div className="mt-1 text-[11px] text-slate-500">{l.qualityCategory ? label(l.qualityCategory) : "Not assessed"}</div>
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Decision</div>
            <DecisionPill d={l.decision} />
            <div className="max-w-xs text-xs text-slate-400">{l.decisionReason}</div>
          </div>
        </div>
        <div className="flex w-full flex-wrap gap-2 border-t border-white/[0.05] pt-3">
          {can("jobs.create") && <Btn size="sm" kind="ghost" onClick={() => setModal("reprocess")}><Icon name="refresh" className="h-3.5 w-3.5" />Re-evaluate</Btn>}
          {can("compliance.review") && lastDec && <Btn size="sm" kind="ghost" onClick={() => setModal("override")}><Icon name="shield" className="h-3.5 w-3.5" />Review decision</Btn>}
          {can("suppression.manage") && l.primaryE164 && !String(l.primaryE164).includes("•") && <Btn size="sm" kind="ghost" onClick={() => setModal("suppress")}><Icon name="ban" className="h-3.5 w-3.5" />Suppress number</Btn>}
          {can("leads.delete") && <Btn size="sm" kind="subtle" onClick={() => setModal("anonymize")}>Anonymize</Btn>}
        </div>
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[
        { id: "summary", label: "Data" }, { id: "compliance", label: "Compliance", count: currentChecks.length }, { id: "quality", label: "Quality" },
        { id: "decisions", label: "Decisions", count: data.decisions.length }, { id: "consent", label: "Consent & suppression", count: data.consent.length + data.suppression.length },
        { id: "enrichment", label: "Phone intelligence", count: data.enrichment.length }, { id: "timeline", label: "Timeline", count: data.timeline.length },
      ]} />
      <div className="mt-4">
        {tab === "summary" && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Normalized record" sub={data.import ? `From ${data.import.filename}, row ${l.sourceRow}` : "Created through the API or manual entry"}>
              <KV rows={[["First name", l.firstName ?? "—"], ["Last name", l.lastName ?? "—"], ["Email", l.email ?? "—"], ["Address", l.address ?? "—"], ["City / State / ZIP", [l.city, l.state, l.zip].filter(Boolean).join(" · ") || "—"], ["Country", l.country ?? "—"], ["Lead source", l.leadSource ?? "—"], ["Source ID", l.sourceId ?? "—"], ["Campaign", l.campaignId ?? "—"], ["Status", <Pill key="s">{label(l.status)}</Pill>], ["Duplicate of", l.duplicateOf ? <button key="d" className="text-indigo-300 hover:underline" onClick={() => go(`leads/${l.duplicateOf}`)}>{String(l.duplicateOf).slice(0, 8)}</button> : "—"]]} />
            </Panel>
            <Panel title="Telephone numbers">
              <div className="space-y-2">
                {(data.phones as any[]).map((p) => (
                  <div key={p.id} className="flex items-center justify-between rounded-lg bg-white/[0.03] px-3 py-2 text-sm">
                    <div><div className="font-mono text-slate-200">{fmtPhone(p.e164) || p.raw}</div><div className="text-xs text-slate-500">{label(p.kind)} · raw “{p.raw ?? "—"}”{p.error ? ` · ${p.error}` : ""}</div></div>
                    <div className="flex gap-1.5">{p.valid ? <Pill cls="bg-emerald-500/15 text-emerald-300 ring-emerald-500/30">Valid</Pill> : <Pill cls="bg-rose-500/15 text-rose-300 ring-rose-500/30">Invalid</Pill>}{p.numberType && <Pill>{label(p.numberType)}</Pill>}{p.region && <Pill>{p.region}</Pill>}</div>
                  </div>
                ))}
                {!data.phones.length && <Empty title="No telephone number" />}
              </div>
            </Panel>
            <Panel title="Original data (as received, never changed)"><Json v={l.original} /></Panel>
            <Panel title="Normalization history" sub="What was changed and why"><Json v={l.normalization} /></Panel>
          </div>
        )}
        {tab === "compliance" && (
          <Panel title="Compliance checks" sub={latestAssessment ? `Assessment of ${dt(latestAssessment.createdAt)}. Provider responses are kept as returned.` : "Not assessed yet"} pad={false}>
            {!can("compliance.view") ? <Empty title="You need the compliance.view permission to see check evidence" /> : (
              <DataTable rows={currentChecks} empty="No checks recorded"
                cols={[
                  { key: "category", label: "Check", render: (c) => <span className="font-medium text-slate-200">{CAT_LABEL[c.category] ?? c.category}</span> },
                  { key: "status", label: "Result", render: (c) => <div className="flex gap-1"><StatusPill s={c.status} />{c.isTest && <TestBadge />}</div> },
                  { key: "explanation", label: "Explanation", render: (c) => <span className="text-xs text-slate-400">{c.explanation}{c.reasonCode ? ` [${c.reasonCode}]` : ""}</span> },
                  { key: "provider", label: "Source", render: (c) => <span className="text-xs text-slate-400">{c.provider ?? c.dataSource ?? "—"}{c.jurisdiction ? ` · ${c.jurisdiction}` : ""}</span> },
                  { key: "checkedAt", label: "Checked", render: (c) => <span className="text-xs text-slate-500">{dt(c.checkedAt)}</span> },
                  { key: "expiresAt", label: "Fresh until", render: (c) => <span className="text-xs text-slate-500">{c.expiresAt ? dt(c.expiresAt) : "—"}</span> },
                ]} />
            )}
          </Panel>
        )}
        {tab === "quality" && (
          lastQ ? (
            <Panel title={`Quality ${lastQ.score}/100 · ${label(lastQ.category)}`} sub={`Scoring model v${lastQ.modelVersion}, ${dt(lastQ.createdAt)}. Unevaluated attributes are excluded from the score.`}>
              <div className="grid gap-2 md:grid-cols-2">
                {(lastQ.checks as any[]).map((c) => (
                  <div key={c.id} className="flex items-start gap-3 rounded-lg bg-white/[0.03] px-3 py-2.5">
                    <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full ${c.status === "pass" ? "bg-emerald-500/20 text-emerald-300" : c.status === "fail" ? "bg-rose-500/20 text-rose-300" : c.status === "warn" ? "bg-amber-500/20 text-amber-300" : "bg-slate-500/20 text-slate-400"}`}><Icon name={c.status === "pass" ? "check" : c.status === "fail" ? "x" : "alert"} className="h-3 w-3" /></span>
                    <div><div className="text-sm text-slate-200">{c.label}</div><div className="text-xs text-slate-500">{c.detail}</div></div>
                  </div>
                ))}
              </div>
            </Panel>
          ) : <Empty title="No quality assessment yet" />
        )}
        {tab === "decisions" && (
          <div className="space-y-3">
            {(data.decisions as any[]).map((d) => (
              <Panel key={d.id} title={<span className="flex items-center gap-2"><DecisionPill d={d.classification} /><span className="text-xs font-normal text-slate-500">{d.kind === "override" ? `Reviewer override by ${d.reviewer}` : d.kind === "export_recheck" ? "Export re-check" : "Engine decision"} · policy v{d.policyVersion ?? "?"}</span></span>} right={<span className="text-xs text-slate-500">{dt(d.createdAt)}</span>}>
                <ul className="list-disc space-y-1 pl-5 text-sm text-slate-300">{(d.reasons as string[]).map((r, i) => <li key={i}>{r}</li>)}</ul>
              </Panel>
            ))}
            {!data.decisions.length && <Empty title="No decisions yet" />}
          </div>
        )}
        {tab === "consent" && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Consent records" pad={false}>
              <DataTable rows={data.consent} empty="No consent on file for this number"
                cols={[
                  { key: "type", label: "Type", render: (c) => label(c.consentType) },
                  { key: "at", label: "Obtained", render: (c) => <span className="text-xs">{dt(c.consentAt)}</span> },
                  { key: "ev", label: "Evidence", render: (c) => <Pill cls={c.evidenceStatus === "verified" ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : undefined}>{c.evidenceStatus}</Pill> },
                  { key: "st", label: "State", render: (c) => c.revokedAt ? <Pill cls="bg-rose-500/15 text-rose-300 ring-rose-500/30">Revoked</Pill> : <Pill cls="bg-emerald-500/15 text-emerald-300 ring-emerald-500/30">Active</Pill> },
                ]} />
            </Panel>
            <Panel title="Suppression history" pad={false}>
              <DataTable rows={data.suppression} empty="Never suppressed"
                cols={[
                  { key: "reason", label: "Reason", render: (s) => <span className="text-sm">{s.reason}</span> },
                  { key: "scope", label: "Scope", render: (s) => label(s.scope) },
                  { key: "at", label: "Added", render: (s) => <span className="text-xs">{dt(s.createdAt)}</span> },
                  { key: "st", label: "State", render: (s) => s.removedAt ? <span className="text-xs text-slate-500">Removed by {s.removedBy}</span> : <Pill cls="bg-rose-500/15 text-rose-300 ring-rose-500/30">Active</Pill> },
                ]} />
            </Panel>
          </div>
        )}
        {tab === "enrichment" && (
          <div className="grid gap-3 md:grid-cols-2">
            {(data.enrichment as any[]).map((e) => (
              <Panel key={e.id} title={<span className="flex items-center gap-2">{label(e.capability)} {e.isTest && <TestBadge />}</span>} right={<StatusPill s={e.status === "ok" ? "PASS" : e.status === "no_data" ? "UNKNOWN" : "ERROR"} />}>
                <div className="mb-2 text-xs text-slate-500">{e.provider} · {dt(e.createdAt)}{e.error ? ` · ${e.error}` : ""}</div>
                <Json v={e.returned} />
              </Panel>
            ))}
            {!data.enrichment.length && <Empty title="No enrichment performed" sub="Enable carrier / line-type lookups in the processing profile and configure a provider." />}
          </div>
        )}
        {tab === "timeline" && (
          <Panel pad={false}>
            <ol className="relative ml-6 border-l border-white/10 py-3">
              {(data.timeline as any[]).map((t, i) => (
                <li key={i} className="mb-3 ml-4">
                  <span className="absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-slate-950" style={{ background: { import: "#38bdf8", quality: "#84cc16", provider: "#a78bfa", decision: "#6366f1", override: "#f59e0b", export: "#10b981", suppression: "#f43f5e", audit: "#64748b" }[t.kind as string] ?? "#64748b" }} />
                  <div className="text-sm text-slate-200">{t.text}</div>
                  <div className="text-xs text-slate-500">{label(t.kind)} · {dt(t.at)}</div>
                </li>
              ))}
            </ol>
          </Panel>
        )}
      </div>

      <OverrideModal open={modal === "override"} onClose={() => setModal("")} leadId={id} current={l.decision} onDone={reload} />
      <ReprocessModal open={modal === "reprocess"} onClose={() => setModal("")} leadIds={[id]} />
      <ReasonModal open={modal === "anonymize"} onClose={() => setModal("")} title="Anonymize personal data" danger
        text="Names, email, address, date of birth and raw input are erased. Assessments, decisions and audit history are kept, as the spec requires."
        action={(reason) => v1(`/leads/${id}/anonymize`, { method: "POST", json: { reason } })} ok="Lead anonymized" onDone={() => go("leads")} />
      <ReasonModal open={modal === "suppress"} onClose={() => setModal("")} title="Add number to internal suppression"
        text="The number will be blocked in every future evaluation and export for this organization."
        action={(reason) => v1("/suppression", { method: "POST", json: { phone: l.primaryE164, reason, source: "lead profile" } })} ok="Number suppressed" onDone={reload} />
    </div>
  );
}

export function OverrideModal({ open, onClose, leadId, current, onDone }: { open: boolean; onClose: () => void; leadId: string; current: string; onDone: () => void }) {
  const [classification, setC] = useState("REVIEW_REQUIRED");
  const [reason, setReason] = useState("");
  const { run, busy } = useAction();
  const submit = async () => {
    const r = await run(() => v1(`/decisions/${leadId}/override`, { method: "POST", json: { classification, reason } }), "Review decision recorded");
    if (r) { onClose(); setReason(""); onDone(); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Record a review decision"
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy || reason.trim().length < 10} onClick={submit}>Save decision</Btn></>}>
      <div className="space-y-4">
        <p className="text-sm text-slate-400">Current: <DecisionPill d={current} />. Provider results are never changed; your decision is added as a new record with your identity and reason. A number on internal suppression cannot be made eligible here.</p>
        <Field label="New classification">
          <Select value={classification} onChange={setC} options={["ELIGIBLE_UNDER_POLICY", "CONDITIONALLY_ELIGIBLE", "REVIEW_REQUIRED", "BLOCKED"].map((d) => ({ value: d, label: DECISION_STYLE[d].label }))} />
        </Field>
        <Field label="Reason (required, at least 10 characters)"><textarea className={`${inputCls} h-24`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Verified written consent certificate on file; DNC registration predates…" /></Field>
      </div>
    </Modal>
  );
}

export function ReasonModal({ open, onClose, title, text, action, ok, onDone, danger, min = 10 }: { open: boolean; onClose: () => void; title: string; text: string; action: (reason: string) => Promise<unknown>; ok: string; onDone: () => void; danger?: boolean; min?: number }) {
  const [reason, setReason] = useState("");
  const { run, busy } = useAction();
  return (
    <Modal open={open} onClose={onClose} title={title}
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn kind={danger ? "danger" : "primary"} disabled={busy || reason.trim().length < min} onClick={async () => { const r = await run(() => action(reason), ok); if (r) { onClose(); setReason(""); onDone(); } }}>Confirm</Btn></>}>
      <p className="mb-3 text-sm text-slate-400">{text}</p>
      <Field label={`Reason (at least ${min} characters)`}><textarea className={`${inputCls} h-24`} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}
