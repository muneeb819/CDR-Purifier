"use client";

import { useRef, useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import { ageMs, ago, Btn, dt, Empty, ErrorBox, Field, inputCls, label, Modal, n, orgHeader, PageHead, Panel, Pill, Skeleton, TestBadge, Toggle, useAction, useApi, useCan, useMe, useToast, v1 } from "../kit";

const CAT_LABEL: Record<string, string> = { internal_dnc: "Internal", national_dnc: "National DNC", state_dnc: "State DNC", litigator: "Litigator", reassigned: "Reassigned", line_type: "Line type", calling_time: "Calling time", consent: "Consent", ai_automated: "AI / ATDS", phone_id: "Phone ID", res_or_business: "Res/Bus", right_party: "Right party", reverse_append: "Reverse append", disconnect: "Disconnect" };

export default function Providers(_: PageProps) {
  const { data, error, reload } = useApi<any[]>("/providers", [], 20000);
  const can = useCan();
  const me = useMe();
  const [creds, setCreds] = useState<any | null>(null);
  const [cfg, setCfg] = useState<any | null>(null);
  const { run, busy } = useAction();
  const patch = async (id: string, body: unknown, ok: string) => { await run(() => v1(`/providers/${id}`, { method: "PATCH", json: body }), ok); reload(); };
  const test = async (id: string) => {
    await run(() => v1<{ ok: boolean; message: string }>(`/providers/${id}/test`, { method: "POST" }), (r) => (r.ok ? `Connected: ${r.message}` : `Test failed: ${r.message}`));
    reload();
  };
  return (
    <div>
      <PageHead title="Providers & licensed lists" icon={<Icon name="server" className="h-5 w-5" />} sub="Data sources behind every compliance check and lookup. A disabled or failing provider never produces a pass." />
      {!me?.encryptionConfigured && <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">The server has no <code>MMA_ENCRYPTION_KEY</code>, so provider credentials cannot be stored yet. Set it in the server environment and restart.</div>}
      <ErrorBox msg={error} />
      {!data ? <Skeleton h={300} /> : (
        <div className="grid gap-4 xl:grid-cols-3">
          {data.map((p) => {
            const a = p.adapterInfo;
            const s = p.stats;
            const health = !p.enabled ? "Disabled" : p.breaker === "open" ? "Circuit open" : s?.failed && s.failed / Math.max(1, s.requests) > 0.2 ? "Degraded" : "Operational";
            const hc = { Disabled: "bg-slate-500", "Circuit open": "bg-rose-500", Degraded: "bg-amber-400", Operational: "bg-emerald-400" }[health];
            return (
              <Panel key={p.id} title={<span className="flex items-center gap-2">{p.name}{a?.isTest && <TestBadge />}</span>} sub={a ? `${a.vendor} · priority ${p.priority}` : p.adapter}
                right={<span className="flex items-center gap-1.5 text-xs text-slate-300"><span className={`h-2 w-2 rounded-full ${hc}`} />{health}</span>}>
                <p className="mb-3 text-xs text-slate-400">{a?.description}</p>
                <div className="mb-3 flex flex-wrap gap-1">{[...(a?.capabilities.checks ?? []), ...(a?.capabilities.enrichment ?? [])].map((c: string) => <Pill key={c}>{CAT_LABEL[c] ?? c}</Pill>)}</div>
                <div className="grid grid-cols-4 gap-2 rounded-xl bg-black/20 p-3 text-center text-xs">
                  <div><div className="text-slate-500">Requests</div><div className="text-sm font-semibold text-white">{n(s?.requests ?? 0)}</div></div>
                  <div><div className="text-slate-500">Success</div><div className="text-sm font-semibold text-white">{s?.requests ? `${Math.round((s.ok / s.requests) * 100)}%` : "—"}</div></div>
                  <div><div className="text-slate-500">Avg / p95</div><div className="text-sm font-semibold text-white">{s?.avg_ms ? `${s.avg_ms}/${s.p95_ms}` : "—"}</div></div>
                  <div><div className="text-slate-500">Units</div><div className="text-sm font-semibold text-white">{n(s?.units ?? 0)}</div></div>
                </div>
                <div className="mt-3 space-y-1 text-xs text-slate-400">
                  <div className="flex justify-between"><span>Credentials</span><span className={p.credentialStatus === "missing" ? "text-amber-300" : "text-slate-300"}>{p.credentialStatus === "configured" ? `configured (${p.credentialHint ?? "••••"})` : p.credentialStatus}</span></div>
                  <div className="flex justify-between"><span>Last test</span><span>{p.lastTestAt ? `${p.lastTestOk ? "passed" : "failed"} ${ago(p.lastTestAt)}` : "never"}</span></div>
                  <div className="flex justify-between"><span>Last success / error</span><span>{p.lastSuccessAt ? ago(p.lastSuccessAt) : "—"} / {p.lastErrorAt ? ago(p.lastErrorAt) : "—"}</span></div>
                  {p.lastError && <div className="truncate text-rose-300" title={p.lastError}>{p.lastError}</div>}
                </div>
                {can("providers.configure") && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.05] pt-3">
                    <Toggle checked={p.enabled} disabled={busy} onChange={(v) => patch(p.id, { enabled: v }, v ? "Provider enabled" : "Provider disabled")} label={p.enabled ? "Enabled" : "Disabled"} />
                    <div className="flex gap-1.5">
                      {a?.credentialFields.length > 0 && <Btn size="sm" kind="ghost" onClick={() => setCreds(p)}><Icon name="key" className="h-3.5 w-3.5" />{p.credentialStatus === "configured" ? "Rotate" : "Credentials"}</Btn>}
                      <Btn size="sm" kind="ghost" onClick={() => setCfg(p)}>Settings</Btn>
                      <Btn size="sm" kind="ghost" disabled={busy} onClick={() => test(p.id)}>Test</Btn>
                    </div>
                  </div>
                )}
              </Panel>
            );
          })}
        </div>
      )}
      <LicensedLists />
      {creds && <CredModal p={creds} onClose={() => setCreds(null)} onDone={reload} />}
      {cfg && <CfgModal p={cfg} onClose={() => setCfg(null)} onDone={reload} />}
    </div>
  );
}

function CredModal({ p, onClose, onDone }: { p: any; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  const { run, busy } = useAction();
  const fields = p.adapterInfo.credentialFields as { key: string; label: string; secret: boolean }[];
  return (
    <Modal open onClose={onClose} title={`${p.name} credentials`}
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy || fields.some((f) => !v[f.key])} onClick={async () => { const r = await run(() => v1(`/providers/${p.id}/credentials`, { method: "PUT", json: v }), "Credentials stored (encrypted)"); if (r) { onClose(); onDone(); } }}>Save</Btn></>}>
      <p className="mb-4 text-sm text-slate-400">Stored encrypted with AES-256-GCM and never shown again. Use Test afterwards to confirm the account works.</p>
      <div className="space-y-3">{fields.map((f) => <Field key={f.key} label={f.label}><input type={f.secret ? "password" : "text"} autoComplete="off" className={inputCls} value={v[f.key] ?? ""} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} /></Field>)}</div>
    </Modal>
  );
}

function CfgModal({ p, onClose, onDone }: { p: any; onClose: () => void; onDone: () => void }) {
  const fields = (p.adapterInfo?.configFields ?? []) as { key: string; label: string; type: string; default: unknown }[];
  const [c, setC] = useState<Record<string, any>>({ timeoutMs: 15000, ratePerMin: p.adapterInfo?.capabilities.ratePerMin, ...Object.fromEntries(fields.map((f) => [f.key, f.default])), ...p.config });
  const [priority, setPriority] = useState(p.priority);
  const all = [...(p.adapterInfo?.capabilities.checks ?? []), ...(p.adapterInfo?.capabilities.enrichment ?? [])] as string[];
  const checks: string[] = c.checks ?? all;
  const { run, busy } = useAction();
  return (
    <Modal open onClose={onClose} title={`${p.name} settings`} wide
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy} onClick={async () => { const r = await run(() => v1(`/providers/${p.id}`, { method: "PATCH", json: { priority, config: c } }), "Settings saved"); if (r) { onClose(); onDone(); } }}>Save</Btn></>}>
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Priority" hint="Lower runs first."><input type="number" className={inputCls} value={priority} onChange={(e) => setPriority(Number(e.target.value))} /></Field>
        <Field label="Timeout (ms)"><input type="number" className={inputCls} value={c.timeoutMs ?? ""} onChange={(e) => setC({ ...c, timeoutMs: Number(e.target.value) })} /></Field>
        <Field label="Rate limit (requests/min)"><input type="number" className={inputCls} value={c.ratePerMin ?? ""} onChange={(e) => setC({ ...c, ratePerMin: Number(e.target.value) })} /></Field>
        {fields.map((f) => (
          <Field key={f.key} label={f.label}>
            {f.type === "boolean" ? <Toggle checked={!!c[f.key]} onChange={(v) => setC({ ...c, [f.key]: v })} /> : <input type={f.type === "number" ? "number" : "text"} className={inputCls} value={c[f.key] ?? ""} onChange={(e) => setC({ ...c, [f.key]: f.type === "number" ? Number(e.target.value) : e.target.value })} />}
          </Field>
        ))}
        <div className="md:col-span-3">
          <div className="mb-2 text-xs font-medium text-slate-400">Use this provider for</div>
          <div className="flex flex-wrap gap-3">{all.map((k) => <Toggle key={k} checked={checks.includes(k)} onChange={(v) => setC({ ...c, checks: v ? [...new Set([...checks, k])] : checks.filter((x) => x !== k) })} label={CAT_LABEL[k] ?? k} />)}</div>
        </div>
      </div>
    </Modal>
  );
}

function LicensedLists() {
  const { data, reload } = useApi<{ list: string; numbers: number; last_added: string | null }[]>("/licensed-lists");
  const can = useCan();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  const refs = useRef<Record<string, HTMLInputElement | null>>({});
  const upload = async (list: string, file: File) => {
    setBusy(list);
    try {
      const res = await fetch(`/api/v1/licensed-lists/${list}?${new URLSearchParams({ replace: String(replace), source: file.name })}`, { method: "POST", headers: { ...orgHeader(), "content-type": "text/plain" }, body: file, credentials: "same-origin" });
      const d = await res.json();
      if (!res.ok) throw new Error(d?.error?.message ?? `HTTP ${res.status}`);
      toast("ok", `${d.numbers.toLocaleString()} numbers read, ${d.added.toLocaleString()} added, ${d.skipped.toLocaleString()} lines skipped`);
      reload();
    } catch (e) {
      toast("err", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const L: Record<string, [string, string]> = {
    federal: ["National DNC Registry", "FTC data download for your subscribed area codes (SAN account required)"],
    state: ["State DNC lists", "Purchased state registry files (e.g. PA, IN, CO, TX, FL)"],
    litigator: ["Litigator list", "Known TCPA plaintiffs from your licensed source"],
  };
  return (
    <Panel className="mt-6" title="Licensed registry lists" sub="Files you are licensed to use. The Licensed Lists provider checks against them and marks results EXPIRED once a list is older than its maximum age."
      right={can("providers.configure") && <Toggle checked={replace} onChange={setReplace} label="Replace instead of append" />}>
      <div className="grid gap-3 md:grid-cols-3">
        {["federal", "state", "litigator"].map((k) => {
          const row = data?.find((d) => d.list === k);
          const age = row?.last_added ? ageMs(row.last_added) / 86400000 : null;
          return (
            <div key={k} className="rounded-xl border border-white/[0.06] bg-black/20 p-4">
              <div className="flex items-center justify-between"><div className="text-sm font-medium text-slate-100">{L[k][0]}</div>{age === null ? <Pill cls="bg-slate-500/15 text-slate-300 ring-slate-500/30">Empty</Pill> : age > 31 ? <Pill cls="bg-fuchsia-500/15 text-fuchsia-300 ring-fuchsia-500/30">Stale</Pill> : <Pill cls="bg-emerald-500/15 text-emerald-300 ring-emerald-500/30">Current</Pill>}</div>
              <div className="mt-1 text-xs text-slate-500">{L[k][1]}</div>
              <div className="mt-3 text-2xl font-semibold tabular-nums text-white">{n(row?.numbers ?? 0)}</div>
              <div className="text-xs text-slate-500">numbers · updated {row?.last_added ? dt(row.last_added) : "never"}</div>
              {can("providers.configure") && (
                <>
                  <input ref={(el) => { refs.current[k] = el; }} type="file" accept=".txt,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(k, f); e.target.value = ""; }} />
                  <div className="mt-3"><Btn size="sm" kind="ghost" disabled={busy !== null} onClick={() => refs.current[k]?.click()}><Icon name="upload" className="h-3.5 w-3.5" />{busy === k ? "Importing…" : "Import file"}</Btn></div>
                </>
              )}
            </div>
          );
        })}
      </div>
      {!data && <Empty title="Loading lists…" />}
      <p className="mt-3 text-xs text-slate-500">These lists are shared with the CDR analytics scrubber.</p>
    </Panel>
  );
}
