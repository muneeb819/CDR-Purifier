"use client";

import { useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import { Btn, DataTable, dt, Empty, ErrorBox, Field, inputCls, label, Modal, PageHead, Panel, Pill, Select, Skeleton, Toggle, useAction, useApi, useCan, v1 } from "../kit";
import { useProfiles, type Profile } from "./shared";

type Meta = { templates: { key: string; name: string; description: string }[]; checks: { key: string; label: string }[]; enrichment: { key: string; label: string }[] };
const MODE_STYLE: Record<string, string> = { required: "bg-indigo-500 text-white", optional: "bg-slate-600 text-white", off: "bg-slate-800 text-slate-400" };
const FAIL_STYLE: Record<string, string> = { block: "bg-rose-600 text-white", review: "bg-amber-600 text-white", warn: "bg-slate-600 text-white" };

function Seg({ value, options, onChange, styles, disabled }: { value: string; options: string[]; onChange: (v: string) => void; styles: Record<string, string>; disabled?: boolean }) {
  return (
    <div className="inline-flex overflow-hidden rounded-lg border border-white/10">
      {options.map((o) => (
        <button key={o} type="button" disabled={disabled} onClick={() => onChange(o)} className={`px-2.5 py-1 text-xs capitalize transition ${value === o ? styles[o] : "text-slate-400 hover:bg-white/5"} disabled:cursor-not-allowed`}>{o}</button>
      ))}
    </div>
  );
}

export default function Profiles(_: PageProps) {
  const { data: profiles, error, reload } = useProfiles();
  const { data: meta } = useApi<Meta>("/profiles/meta");
  const [sel, setSel] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  const can = useCan();
  const current = profiles?.find((p) => p.id === sel) ?? profiles?.[0];
  return (
    <div>
      <PageHead title="Processing profiles" icon={<Icon name="profile" className="h-5 w-5" />} sub="A profile decides which checks run, which are required, how failures are handled and how fresh results must be."
        actions={can("profiles.manage") && <Btn onClick={() => setCreate(true)}><Icon name="plus" />New profile</Btn>} />
      <ErrorBox msg={error} />
      <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
        <Panel pad={false} title="Profiles">
          <ul className="divide-y divide-white/[0.04]">
            {(profiles ?? []).map((p) => (
              <li key={p.id}>
                <button onClick={() => setSel(p.id)} className={`w-full px-4 py-3 text-left transition ${current?.id === p.id ? "bg-indigo-500/10" : "hover:bg-white/[0.02]"}`}>
                  <div className="flex items-center justify-between"><span className="text-sm font-medium text-slate-100">{p.name}</span><Pill>v{p.version}</Pill></div>
                  <div className="mt-0.5 line-clamp-2 text-xs text-slate-500">{p.description}</div>
                  <div className="mt-1 text-[11px] text-slate-600">{label(p.config?.contactMode)}</div>
                </button>
              </li>
            ))}
          </ul>
          {!profiles && <div className="p-4"><Skeleton h={200} /></div>}
        </Panel>
        {current && meta ? <Editor key={current.id + current.version} profile={current} meta={meta} onSaved={reload} readOnly={!can("profiles.manage")} /> : <Empty title="Choose a profile" />}
      </div>
      {meta && <CreateModal open={create} onClose={() => setCreate(false)} meta={meta} onDone={(id) => { reload(); setSel(id); }} />}
    </div>
  );
}

function Editor({ profile, meta, onSaved, readOnly }: { profile: Profile; meta: Meta; onSaved: () => void; readOnly: boolean }) {
  const [cfg, setCfg] = useState<Record<string, any>>(() => structuredClone(profile.config));
  const [name, setName] = useState(profile.name);
  const [description, setDescription] = useState(profile.description ?? "");
  const [reason, setReason] = useState("");
  const { data: versions } = useApi<any[]>(`/profiles/${profile.id}/versions`, [profile.id, profile.version]);
  const { run, busy } = useAction();
  const dirty = JSON.stringify(cfg) !== JSON.stringify(profile.config) || name !== profile.name || description !== (profile.description ?? "");
  const set = (path: string[], v: unknown) => setCfg((c) => {
    const n = structuredClone(c);
    let o = n;
    path.slice(0, -1).forEach((k) => (o = o[k] ??= {}));
    o[path[path.length - 1]] = v;
    return n;
  });
  const save = async () => {
    const r = await run(() => v1(`/profiles/${profile.id}`, { method: "PUT", json: { name, description, config: cfg, reason } }), (p: any) => `Saved as version ${p.version}`);
    if (r) { setReason(""); onSaved(); }
  };
  return (
    <div className="space-y-4">
      <Panel title={readOnly ? profile.name : "Profile"} sub={`Version ${profile.version}, updated ${dt(profile.updatedAt)}. Saving creates a new version; past decisions keep the version they used.`}
        right={!readOnly && <Btn disabled={!dirty || busy} onClick={save}>Save new version</Btn>}>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Name"><input disabled={readOnly} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Contact method" hint="ATDS and AI modes add line-type and consent requirements.">
            <Select value={cfg.contactMode} onChange={(v) => set(["contactMode"], v)} options={[{ value: "live_agent", label: "Live agent, manual dial" }, { value: "atds", label: "Autodialer / predictive (ATDS)" }, { value: "ai_prerecorded", label: "AI voice / prerecorded" }]} />
          </Field>
          <Field label="Minimum quality to be eligible"><Select value={cfg.minQuality ?? ""} onChange={(v) => set(["minQuality"], v || null)} placeholder="No minimum" options={["EXCELLENT", "GOOD", "FAIR", "POOR"]} /></Field>
          <Field label="Description" className="md:col-span-3"><input disabled={readOnly} className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        </div>
      </Panel>
      <Panel title="Checks" sub="Required checks must pass. If a required check is unknown, times out or the provider is down, the lead is never treated as a pass." pad={false}>
        <table className="w-full text-sm">
          <thead><tr className="border-b border-white/[0.06] text-left text-[11px] uppercase tracking-wider text-slate-500"><th className="px-4 py-2">Check</th><th className="px-4 py-2">Mode</th><th className="px-4 py-2">On failure</th><th className="px-4 py-2">Fresh for (days)</th></tr></thead>
          <tbody>
            {meta.checks.map((c) => (
              <tr key={c.key} className="border-b border-white/[0.03]">
                <td className="px-4 py-2.5 text-slate-200">{c.label}{c.key === "internal_dnc" && <span className="ml-2 text-[10px] text-slate-500">always on</span>}</td>
                <td className="px-4 py-2.5"><Seg disabled={readOnly} value={cfg.checks?.[c.key] ?? "off"} options={c.key === "internal_dnc" ? ["required"] : ["required", "optional", "off"]} styles={MODE_STYLE} onChange={(v) => set(["checks", c.key], v)} /></td>
                <td className="px-4 py-2.5"><Seg disabled={readOnly || cfg.checks?.[c.key] === "off"} value={cfg.onFail?.[c.key] ?? "block"} options={["block", "review", "warn"]} styles={FAIL_STYLE} onChange={(v) => set(["onFail", c.key], v)} /></td>
                <td className="px-4 py-2.5"><input disabled={readOnly} type="number" min={0} className={`${inputCls} !w-24 !py-1`} value={cfg.freshnessDays?.[c.key] ?? ""} placeholder="—" onChange={(e) => set(["freshnessDays", c.key], e.target.value === "" ? undefined : Number(e.target.value))} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Phone intelligence lookups" sub="Each lookup may be billed by the provider.">
          <div className="space-y-2.5">
            {meta.enrichment.map((e) => <div key={e.key}><Toggle disabled={readOnly} checked={!!cfg.enrichment?.[e.key]} onChange={(v) => set(["enrichment", e.key], v)} label={e.label} /></div>)}
          </div>
        </Panel>
        <Panel title="Behaviour">
          <div className="space-y-2.5">
            <Toggle disabled={readOnly} checked={!!cfg.allowFallback} onChange={(v) => set(["allowFallback"], v)} label="Fall back to another provider of equal or greater strength" />
            <Toggle disabled={readOnly} checked={!!cfg.skipDuplicates} onChange={(v) => set(["skipDuplicates"], v)} label="Skip duplicates within the organization" />
            <Toggle disabled={readOnly} checked={!!cfg.consentOverridesDnc} onChange={(v) => set(["consentOverridesDnc"], v)} label="Verified written consent may satisfy a DNC listing (policy decision)" />
            <Toggle disabled={readOnly} checked={!!cfg.export?.allowConditional} onChange={(v) => set(["export", "allowConditional"], v)} label="Allow exporting conditionally eligible leads" />
            <Toggle disabled={readOnly} checked={!!cfg.export?.requireFreshChecks} onChange={(v) => set(["export", "requireFreshChecks"], v)} label="Block export when checks are older than their freshness window" />
            <div className="grid grid-cols-3 gap-3 pt-2">
              <Field label="Max attempts"><input disabled={readOnly} type="number" className={inputCls} value={cfg.retry?.maxAttempts ?? 4} onChange={(e) => set(["retry", "maxAttempts"], Number(e.target.value))} /></Field>
              <Field label="Retry base (ms)"><input disabled={readOnly} type="number" className={inputCls} value={cfg.retry?.baseDelayMs ?? 2000} onChange={(e) => set(["retry", "baseDelayMs"], Number(e.target.value))} /></Field>
              <Field label="Timeout (ms)"><input disabled={readOnly} type="number" className={inputCls} value={cfg.timeoutMs ?? 15000} onChange={(e) => set(["timeoutMs"], Number(e.target.value))} /></Field>
            </div>
          </div>
        </Panel>
      </div>
      {!readOnly && dirty && (
        <Panel>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Change note (kept in the audit trail)" className="flex-1"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            <Btn kind="ghost" onClick={() => { setCfg(structuredClone(profile.config)); setName(profile.name); setDescription(profile.description ?? ""); }}>Discard</Btn>
            <Btn disabled={busy} onClick={save}>Save new version</Btn>
          </div>
        </Panel>
      )}
      <Panel title="Policy versions used by decisions" pad={false}>
        <DataTable rows={versions ?? []} empty="Not used by any decision yet"
          cols={[
            { key: "v", label: "Policy version", render: (v) => <span className="font-medium">v{v.version}</span> },
            { key: "mode", label: "Contact method", render: (v) => label(v.config?.contactMode) },
            { key: "by", label: "Snapshotted by", render: (v) => <span className="text-xs text-slate-400">{v.createdBy ?? "—"}</span> },
            { key: "at", label: "Created", align: "right", render: (v) => <span className="text-xs text-slate-500">{dt(v.createdAt)}</span> },
          ]} />
      </Panel>
    </div>
  );
}

function CreateModal({ open, onClose, meta, onDone }: { open: boolean; onClose: () => void; meta: Meta; onDone: (id: string) => void }) {
  const [template, setTemplate] = useState(meta.templates[0]?.key ?? "");
  const [name, setName] = useState("");
  const { run, busy } = useAction();
  const t = meta.templates.find((x) => x.key === template);
  return (
    <Modal open={open} onClose={onClose} title="New processing profile"
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy} onClick={async () => { const r = await run(() => v1<Profile>("/profiles", { method: "POST", json: { template, name: name || undefined } }), "Profile created"); if (r) { onClose(); setName(""); onDone(r.id); } }}>Create</Btn></>}>
      <div className="space-y-4">
        <div className="grid gap-2">
          {meta.templates.map((x) => (
            <button key={x.key} onClick={() => setTemplate(x.key)} className={`rounded-xl border p-3 text-left transition ${template === x.key ? "border-indigo-400/60 bg-indigo-500/10" : "border-white/10 hover:border-white/20"}`}>
              <div className="text-sm font-medium text-slate-100">{x.name}</div><div className="text-xs text-slate-500">{x.description}</div>
            </button>
          ))}
        </div>
        <Field label="Name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={t?.name} /></Field>
      </div>
    </Modal>
  );
}
