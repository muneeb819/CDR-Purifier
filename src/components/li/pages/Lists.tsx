"use client";

import { useEffect, useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import { Btn, DataTable, dt, Empty, ErrorBox, Field, fmtPhone, inputCls, Kpi, label, Modal, n, PageHead, Panel, Pill, Select, Skeleton, Toggle, useAction, useApi, useCan, v1 } from "../kit";
import { ReasonModal } from "./Leads";
import { useProjects } from "./shared";

function useDebounced(v: string, ms = 350) {
  const [d, setD] = useState(v);
  useEffect(() => { const h = setTimeout(() => setD(v), ms); return () => clearTimeout(h); }, [v, ms]);
  return d;
}

/* ------------------------------------------------------------ suppression */

export function Suppression(_: PageProps) {
  const [q, setQ] = useState("");
  const [inc, setInc] = useState(false);
  const dq = useDebounced(q);
  const { data, error, loading, reload } = useApi<{ rows: any[]; counts: any }>(`/suppression?limit=200${dq ? `&q=${encodeURIComponent(dq)}` : ""}${inc ? "&includeRemoved=true" : ""}`, [dq, inc]);
  const [add, setAdd] = useState(false);
  const [remove, setRemove] = useState<string | null>(null);
  const can = useCan();
  return (
    <div>
      <PageHead title="Internal suppression" icon={<Icon name="ban" className="h-5 w-5" />} sub="Organization and project do-not-call entries. Always enforced; cannot be turned off in any profile."
        actions={can("suppression.manage") && <Btn onClick={() => setAdd(true)}><Icon name="plus" />Add numbers</Btn>} />
      <div className="mb-4 grid grid-cols-3 gap-3">
        <Kpi label="Active entries" accent="rose" value={n(data?.counts?.active)} />
        <Kpi label="Added last 7 days" accent="amber" value={n(data?.counts?.last7)} />
        <Kpi label="Removed (kept in history)" accent="slate" value={n(data?.counts?.removed)} />
      </div>
      <ErrorBox msg={error} />
      <Panel pad={false}>
        <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.05] p-3">
          <input className={`${inputCls} max-w-sm`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by phone digits" />
          <Toggle checked={inc} onChange={setInc} label="Show removed entries" />
        </div>
        {!data && loading ? <div className="p-4"><Skeleton h={200} /></div> : (
          <DataTable rows={data?.rows ?? []} empty={<Empty title="No suppression entries" icon={<Icon name="ban" className="h-6 w-6" />} />}
            cols={[
              { key: "phone", label: "Number", render: (s) => <span className="font-mono text-slate-200">{fmtPhone(s.phone)}</span> },
              { key: "reason", label: "Reason", render: (s) => s.reason },
              { key: "source", label: "Source", render: (s) => <span className="text-xs text-slate-400">{s.source}</span> },
              { key: "scope", label: "Scope", render: (s) => <Pill>{s.scope === "project" ? `Project: ${s.project_name ?? "—"}` : "Organization"}</Pill> },
              { key: "eff", label: "Effective", render: (s) => <span className="text-xs text-slate-400">{dt(s.effective_from)}{s.effective_to ? ` → ${dt(s.effective_to)}` : ""}</span> },
              { key: "by", label: "Added by", render: (s) => <span className="text-xs text-slate-500">{s.created_by} · {dt(s.created_at)}</span> },
              { key: "st", label: "", align: "right", render: (s) => s.removed_at ? <span className="text-xs text-slate-500" title={s.removal_reason}>Removed by {s.removed_by}</span> : can("suppression.manage") && <Btn size="sm" kind="subtle" onClick={() => setRemove(s.id)}>Remove</Btn> },
            ]} />
        )}
      </Panel>
      <AddSuppression open={add} onClose={() => setAdd(false)} onDone={reload} />
      <ReasonModal open={!!remove} onClose={() => setRemove(null)} title="Authorized removal" danger
        text="The entry is kept in history with who removed it, when and why. Leads with this number become eligible only after re-evaluation."
        action={(reason) => v1(`/suppression/${remove}/remove`, { method: "POST", json: { reason } })} ok="Entry removed" onDone={reload} />
    </div>
  );
}

function AddSuppression({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState("");
  const [reason, setReason] = useState("Consumer opt-out request");
  const [source, setSource] = useState("");
  const [scope, setScope] = useState("organization");
  const [projectId, setProjectId] = useState("");
  const { data: projects } = useProjects();
  const { run, busy } = useAction();
  const count = text.split(/[\s,;]+/).filter(Boolean).length;
  const submit = async () => {
    const r = await run(() => v1<any>("/suppression", { method: "POST", json: { text, reason, source: source || undefined, scope, projectId: scope === "project" ? projectId : undefined } }),
      (r: any) => `${r.added} added, ${r.alreadySuppressed} already suppressed, ${r.invalid} invalid`);
    if (r) { setText(""); onClose(); onDone(); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Add numbers to suppression" wide
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy || !count || (scope === "project" && !projectId)} onClick={submit}>Add {count || ""} number(s)</Btn></>}>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Numbers" hint="One per line, or separated by commas. Any common format is accepted." className="md:col-span-2"><textarea className={`${inputCls} h-40 font-mono`} value={text} onChange={(e) => setText(e.target.value)} placeholder={"(555) 201-0144\n+1 555 201 0199"} /></Field>
        <Field label="Reason"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label="Source" hint="e.g. inbound call, email, VICIdial DNC disposition"><input className={inputCls} value={source} onChange={(e) => setSource(e.target.value)} /></Field>
        <Field label="Scope"><Select value={scope} onChange={setScope} options={[{ value: "organization", label: "Whole organization" }, { value: "project", label: "One project" }]} /></Field>
        {scope === "project" && <Field label="Project"><Select value={projectId} onChange={setProjectId} placeholder="Choose…" options={(projects ?? []).map((p) => ({ value: p.id, label: p.name }))} /></Field>}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------ consent */

const CONSENT_TYPES = ["express_written", "express", "ebr_purchase", "ebr_inquiry", "verbal", "other"];

export function Consent(_: PageProps) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const dq = useDebounced(q);
  const { data, error, loading, reload } = useApi<{ rows: any[]; counts: any }>(`/consent?limit=200${dq ? `&q=${encodeURIComponent(dq)}` : ""}${status ? `&status=${status}` : ""}`, [dq, status]);
  const [add, setAdd] = useState(false);
  const [revoke, setRevoke] = useState<string | null>(null);
  const can = useCan();
  const { run } = useAction();
  const evidence = async (id: string, st: string) => { await run(() => v1(`/consent/${id}/evidence`, { method: "POST", json: { status: st } }), `Evidence marked ${st}`); reload(); };
  return (
    <div>
      <PageHead title="Consent records" icon={<Icon name="consent" className="h-5 w-5" />} sub="Prior express (written) consent and established business relationships, with evidence and revocation history."
        actions={can("consent.manage") && <Btn onClick={() => setAdd(true)}><Icon name="plus" />Record consent</Btn>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Active" accent="emerald" value={n(data?.counts?.active)} onClick={() => setStatus("active")} />
        <Kpi label="Evidence verified" accent="teal" value={n(data?.counts?.verified)} />
        <Kpi label="Awaiting verification" accent="amber" value={n(data?.counts?.unverified)} onClick={() => setStatus("unverified")} />
        <Kpi label="Revoked" accent="rose" value={n(data?.counts?.revoked)} onClick={() => setStatus("revoked")} />
      </div>
      <ErrorBox msg={error} />
      <Panel pad={false}>
        <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.05] p-3">
          <input className={`${inputCls} max-w-sm`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by phone digits" />
          <Select className="!w-48" value={status} onChange={setStatus} placeholder="All records" options={[{ value: "active", label: "Active" }, { value: "unverified", label: "Awaiting verification" }, { value: "revoked", label: "Revoked" }]} />
        </div>
        {!data && loading ? <div className="p-4"><Skeleton h={200} /></div> : (
          <DataTable rows={data?.rows ?? []} empty={<Empty title="No consent records" icon={<Icon name="consent" className="h-6 w-6" />} />}
            cols={[
              { key: "phone", label: "Number", render: (c) => <span className="font-mono text-slate-200">{fmtPhone(c.phone)}</span> },
              { key: "type", label: "Type", render: (c) => <div><div>{label(c.consent_type)}</div><div className="text-[11px] text-slate-500">{[c.covers_automated && "automated", c.covers_ai_voice && "AI voice"].filter(Boolean).join(" · ") || "live calls"}</div></div> },
              { key: "at", label: "Obtained", render: (c) => <span className="text-xs">{dt(c.consent_at)}</span> },
              { key: "src", label: "Source", render: (c) => <span className="text-xs text-slate-400">{c.source}{c.seller ? ` · seller ${c.seller}` : ""}</span> },
              { key: "ev", label: "Evidence", render: (c) => (
                <div className="flex items-center gap-1.5">
                  <Pill cls={c.evidence_status === "verified" ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : c.evidence_status === "rejected" ? "bg-rose-500/15 text-rose-300 ring-rose-500/30" : "bg-amber-500/15 text-amber-300 ring-amber-500/30"}>{c.evidence_status}</Pill>
                  {c.evidence_ref && <a href={/^https?:/.test(c.evidence_ref) ? c.evidence_ref : undefined} target="_blank" rel="noreferrer" className="text-[11px] text-indigo-300 hover:underline" title={c.evidence_ref}>ref</a>}
                </div>
              ) },
              { key: "st", label: "State", render: (c) => c.revoked_at ? <span className="text-xs text-rose-300" title={c.revoked_reason}>Revoked {dt(c.revoked_at)}</span> : <span className="text-xs text-emerald-300">Active{c.expires_at ? ` until ${dt(c.expires_at)}` : ""}</span> },
              { key: "act", label: "", align: "right", render: (c) => can("consent.manage") && !c.revoked_at && (
                <div className="flex justify-end gap-1">
                  {c.evidence_status !== "verified" && c.evidence_ref && <Btn size="sm" kind="subtle" onClick={() => evidence(c.id, "verified")}>Verify</Btn>}
                  {c.evidence_status === "unverified" && <Btn size="sm" kind="subtle" onClick={() => evidence(c.id, "rejected")}>Reject</Btn>}
                  <Btn size="sm" kind="subtle" onClick={() => setRevoke(c.id)}>Revoke</Btn>
                </div>
              ) },
            ]} />
        )}
      </Panel>
      <AddConsent open={add} onClose={() => setAdd(false)} onDone={reload} />
      <ReasonModal open={!!revoke} onClose={() => setRevoke(null)} title="Record revocation" min={3}
        text="Revocation always takes precedence over the consent. The number is also added to internal suppression."
        action={(reason) => v1(`/consent/${revoke}/revoke`, { method: "POST", json: { reason, suppress: true } })} ok="Consent revoked and number suppressed" onDone={reload} />
    </div>
  );
}

function AddConsent({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [c, setC] = useState<Record<string, any>>({ consentType: "express_written" });
  const { run, busy } = useAction();
  const set = (k: string, v: unknown) => setC({ ...c, [k]: v });
  const submit = async () => {
    const r = await run(() => v1("/consent", { method: "POST", json: c }), "Consent recorded (evidence awaiting verification)");
    if (r) { setC({ consentType: "express_written" }); onClose(); onDone(); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Record consent" wide
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy || !c.phone || !c.consentAt || !c.source} onClick={submit}>Save</Btn></>}>
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Phone *"><input className={inputCls} value={c.phone ?? ""} onChange={(e) => set("phone", e.target.value)} /></Field>
        <Field label="Obtained at *"><input type="datetime-local" className={inputCls} value={c.consentAt ?? ""} onChange={(e) => set("consentAt", e.target.value)} /></Field>
        <Field label="Type *"><Select value={c.consentType} onChange={(v) => set("consentType", v)} options={CONSENT_TYPES} /></Field>
        <Field label="Source * (form URL, call, store)" className="md:col-span-2"><input className={inputCls} value={c.source ?? ""} onChange={(e) => set("source", e.target.value)} /></Field>
        <Field label="Seller / brand"><input className={inputCls} value={c.seller ?? ""} onChange={(e) => set("seller", e.target.value)} /></Field>
        <Field label="Purpose"><input className={inputCls} value={c.purpose ?? ""} onChange={(e) => set("purpose", e.target.value)} /></Field>
        <Field label="Disclosure version"><input className={inputCls} value={c.disclosureVersion ?? ""} onChange={(e) => set("disclosureVersion", e.target.value)} /></Field>
        <Field label="Expires at"><input type="date" className={inputCls} value={c.expiresAt ?? ""} onChange={(e) => set("expiresAt", e.target.value)} /></Field>
        <Field label="Evidence reference (certificate URL, recording ID)" className="md:col-span-3"><input className={inputCls} value={c.evidenceRef ?? ""} onChange={(e) => set("evidenceRef", e.target.value)} /></Field>
        <Field label="Disclosure text shown to the consumer" className="md:col-span-3"><textarea className={`${inputCls} h-20`} value={c.disclosureText ?? ""} onChange={(e) => set("disclosureText", e.target.value)} /></Field>
        <div className="flex flex-col gap-2 md:col-span-3">
          <Toggle checked={!!c.coversAutomated} onChange={(v) => set("coversAutomated", v)} label="Covers autodialed / prerecorded calls" />
          <Toggle checked={!!c.coversAiVoice} onChange={(v) => set("coversAiVoice", v)} label="Covers AI-generated voice calls (recorded separately, per spec)" />
        </div>
      </div>
    </Modal>
  );
}
