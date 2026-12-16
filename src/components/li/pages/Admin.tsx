"use client";

import { useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import {
  ago, Btn, DataTable, dt, Empty, ErrorBox, Field, inputCls, Json, label, Modal, n, PageHead, Pager, Panel, Pill, Select, Skeleton, Tabs, Toggle,
  useAction, useApi, useCan, useMe, v1,
} from "../kit";
import { useProfiles, useProjects } from "./shared";

/* ------------------------------------------------------------ audit */

export function Audit(_: PageProps) {
  const [type, setType] = useState("");
  const [actor, setActor] = useState("");
  const [showAssess, setShowAssess] = useState(false);
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const qs = new URLSearchParams({ limit: "100", offset: String(offset), ...(type ? { type } : {}), ...(actor ? { actor } : {}), hideAssessments: String(!showAssess) });
  const { data, error } = useApi<{ rows: any[]; types: { event_type: string; n: number }[] }>(`/audit?${qs}`, [qs.toString()]);
  return (
    <div>
      <PageHead title="Audit trail" icon={<Icon name="audit" className="h-5 w-5" />} sub="Append-only. The database rejects updates and deletes on this table." />
      <ErrorBox msg={error} />
      <Panel pad={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.05] p-3">
          <Select className="!w-64" value={type} onChange={(v) => { setType(v); setOffset(0); }} placeholder="All event types" options={(data?.types ?? []).map((t) => ({ value: t.event_type, label: `${t.event_type} (${t.n})` }))} />
          <input className={`${inputCls} !w-56`} value={actor} onChange={(e) => { setActor(e.target.value); setOffset(0); }} placeholder="Actor contains…" />
          <Toggle checked={showAssess} onChange={setShowAssess} label="Include per-lead assessment events" />
        </div>
        {!data ? <div className="p-4"><Skeleton h={300} /></div> : (
          <ul className="divide-y divide-white/[0.04]">
            {data.rows.map((e) => (
              <li key={e.id}>
                <button onClick={() => setOpen(open === e.id ? null : e.id)} className="flex w-full flex-wrap items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-white/[0.02]">
                  <span className="w-40 text-xs text-slate-500">{dt(e.at)}</span>
                  <span className="w-56 font-mono text-xs text-indigo-200">{e.event_type}</span>
                  <span className="w-48 truncate text-xs text-slate-300">{e.actor}</span>
                  <span className="flex-1 truncate text-xs text-slate-500">{e.entity_type}{e.entity_id ? ` ${String(e.entity_id).slice(0, 8)}` : ""}{e.reason ? ` — ${e.reason}` : ""}</span>
                  {e.ip && <span className="text-[11px] text-slate-600">{e.ip}</span>}
                </button>
                {open === e.id && (
                  <div className="grid gap-3 bg-black/20 p-4 md:grid-cols-2">
                    <div><div className="mb-1 text-xs text-slate-500">Before</div><Json v={e.before} /></div>
                    <div><div className="mb-1 text-xs text-slate-500">After</div><Json v={e.after} /></div>
                    <div className="text-[11px] text-slate-500 md:col-span-2">Correlation {e.correlation_id ?? "—"} · {e.actor_kind}</div>
                  </div>
                )}
              </li>
            ))}
            {!data.rows.length && <Empty title="No events" />}
          </ul>
        )}
        {data && <Pager total={offset + data.rows.length + (data.rows.length === 100 ? 100 : 0)} limit={100} offset={offset} onChange={setOffset} />}
      </Panel>
    </div>
  );
}

/* ------------------------------------------------------------ integrations & API keys */

export function Integrations(_: PageProps) {
  const [tab, setTab] = useState("integrations");
  const can = useCan();
  return (
    <div>
      <PageHead title="Integrations & API" icon={<Icon name="plug" className="h-5 w-5" />} sub="VICIdial and webhook destinations, API credentials and the REST API reference."
        actions={<Btn kind="ghost" href="/api/v1/openapi.json"><Icon name="report" />OpenAPI spec</Btn>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "integrations", label: "Integrations" }, ...(can("api_credentials.manage") ? [{ id: "keys", label: "API keys" }] : []), { id: "docs", label: "API quick start" }]} />
      <div className="mt-4">{tab === "integrations" ? <IntegrationList /> : tab === "keys" ? <ApiKeys /> : <ApiDocs />}</div>
    </div>
  );
}

function IntegrationList() {
  const { data, error, reload } = useApi<any[]>("/integrations");
  const [add, setAdd] = useState(false);
  const { run, busy } = useAction();
  return (
    <>
      <ErrorBox msg={error} />
      <div className="mb-3 flex justify-end"><Btn onClick={() => setAdd(true)}><Icon name="plus" />Add integration</Btn></div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {(data ?? []).map((i) => (
          <Panel key={i.id} title={<span className="flex items-center gap-2"><Icon name={i.kind === "vicidial" ? "phone" : "plug"} />{i.name}</span>} sub={label(i.kind)} right={<Pill cls={i.enabled ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : undefined}>{i.enabled ? "Enabled" : "Disabled"}</Pill>}>
            <div className="space-y-1 text-xs text-slate-400">
              <div className="truncate">URL: <span className="text-slate-300">{i.config?.url}</span></div>
              {i.kind === "vicidial" && <div>User: <span className="text-slate-300">{i.config?.user ?? "—"}</span> · List: <span className="text-slate-300">{i.config?.listId ?? "—"}</span></div>}
              {i.kind === "webhook" && <div>Events: <span className="text-slate-300">{(i.config?.events ?? ["job.completed"]).join(", ")}</span></div>}
              <div>Secret: {i.hasSecret ? `stored (${i.secretHint})` : "none"}</div>
              <div>Last status: {i.lastStatus ?? "—"} {i.lastAt ? `(${ago(i.lastAt)})` : ""}</div>
            </div>
            <div className="mt-3 flex gap-1.5 border-t border-white/[0.05] pt-3">
              <Btn size="sm" kind="ghost" disabled={busy} onClick={async () => { await run(() => v1<{ ok: boolean; message: string }>(`/integrations/${i.id}/test`, { method: "POST" }), (r) => (r.ok ? `OK: ${r.message}` : `Failed: ${r.message}`)); reload(); }}>Test</Btn>
              <Btn size="sm" kind="ghost" disabled={busy} onClick={async () => { await run(() => v1(`/integrations/${i.id}`, { method: "PATCH", json: { enabled: !i.enabled } }), i.enabled ? "Disabled" : "Enabled"); reload(); }}>{i.enabled ? "Disable" : "Enable"}</Btn>
              <Btn size="sm" kind="subtle" disabled={busy} onClick={async () => { await run(() => v1(`/integrations/${i.id}`, { method: "DELETE" }), "Integration deleted"); reload(); }}>Delete</Btn>
            </div>
          </Panel>
        ))}
      </div>
      {data && !data.length && <Empty title="No integrations" sub="Add your VICIdial server to push eligible leads with add_lead, or a webhook to be notified when jobs finish." icon={<Icon name="plug" className="h-6 w-6" />} />}
      <AddIntegration open={add} onClose={() => setAdd(false)} onDone={reload} />
    </>
  );
}

function AddIntegration({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState("vicidial");
  const [f, setF] = useState<Record<string, string>>({});
  const { run, busy } = useAction();
  const set = (k: string, v: string) => setF({ ...f, [k]: v });
  const submit = async () => {
    const config = kind === "vicidial" ? { url: f.url, user: f.user, listId: f.listId, source: f.source || "MMA-LI", duplicateCheck: f.duplicateCheck || "DUPLIST" } : { url: f.url, events: (f.events || "job.completed,export.completed").split(",").map((s) => s.trim()) };
    const r = await run(() => v1("/integrations", { method: "POST", json: { kind, name: f.name, config, password: f.password, secret: f.secret } }), "Integration added");
    if (r) { setF({}); onClose(); onDone(); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Add integration" wide footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy || !f.url} onClick={submit}>Save</Btn></>}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Type"><Select value={kind} onChange={setKind} options={[{ value: "vicidial", label: "VICIdial (non_agent_api)" }, { value: "webhook", label: "Webhook (HMAC-signed)" }]} /></Field>
        <Field label="Name"><input className={inputCls} value={f.name ?? ""} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label={kind === "vicidial" ? "VICIdial base URL" : "Webhook URL"} hint={kind === "vicidial" ? "e.g. https://dialer.example.com (the /vicidial/non_agent_api.php path is added)" : undefined} className="md:col-span-2"><input className={inputCls} value={f.url ?? ""} onChange={(e) => set("url", e.target.value)} /></Field>
        {kind === "vicidial" ? (
          <>
            <Field label="API user"><input className={inputCls} value={f.user ?? ""} onChange={(e) => set("user", e.target.value)} /></Field>
            <Field label="API password"><input type="password" className={inputCls} value={f.password ?? ""} onChange={(e) => set("password", e.target.value)} /></Field>
            <Field label="Default list ID"><input className={inputCls} value={f.listId ?? ""} onChange={(e) => set("listId", e.target.value)} /></Field>
            <Field label="Duplicate check"><Select value={f.duplicateCheck ?? "DUPLIST"} onChange={(v) => set("duplicateCheck", v)} options={["DUPLIST", "DUPCAMP", "DUPSYS", "DUPLIST30DAY", "NONE"].map((x) => ({ value: x, label: x }))} /></Field>
          </>
        ) : (
          <>
            <Field label="Signing secret" hint="Requests carry x-mma-signature: HMAC-SHA256 of timestamp.body"><input type="password" className={inputCls} value={f.secret ?? ""} onChange={(e) => set("secret", e.target.value)} /></Field>
            <Field label="Events (comma separated)"><input className={inputCls} value={f.events ?? "job.completed,export.completed"} onChange={(e) => set("events", e.target.value)} /></Field>
          </>
        )}
      </div>
    </Modal>
  );
}

function ApiKeys() {
  const { data, reload } = useApi<any[]>("/api-keys");
  const [name, setName] = useState("");
  const [role, setRole] = useState("api_user");
  const [created, setCreated] = useState<string | null>(null);
  const { run, busy } = useAction();
  return (
    <div className="space-y-4">
      <Panel title="Create API key">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Name" className="flex-1"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Web form intake" /></Field>
          <Field label="Role"><Select className="!w-52" value={role} onChange={setRole} options={["api_user", "read_only", "data_analyst", "ops_manager", "compliance_officer"]} /></Field>
          <Btn disabled={busy || !name} onClick={async () => { const r = await run(() => v1<{ key: string }>("/api-keys", { method: "POST", json: { name, role } }), "Key created"); if (r) { setCreated(r.key); setName(""); reload(); } }}>Create</Btn>
        </div>
        {created && <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm"><div className="text-emerald-200">Copy this key now. It is not shown again.</div><code className="mt-1 block break-all font-mono text-xs text-white">{created}</code></div>}
      </Panel>
      <Panel pad={false}>
        <DataTable rows={data ?? []} empty="No API keys"
          cols={[
            { key: "name", label: "Name", render: (k) => <span className="font-medium">{k.name}</span> },
            { key: "prefix", label: "Key", render: (k) => <span className="font-mono text-xs text-slate-400">{k.prefix}…</span> },
            { key: "role", label: "Role", render: (k) => label(k.role ?? "—") },
            { key: "used", label: "Last used", render: (k) => <span className="text-xs text-slate-500">{k.lastUsedAt ? ago(k.lastUsedAt) : "never"}</span> },
            { key: "by", label: "Created", render: (k) => <span className="text-xs text-slate-500">{k.createdBy ?? ""} {dt(k.createdAt)}</span> },
            { key: "st", label: "", align: "right", render: (k) => k.revoked ? <Pill>Revoked</Pill> : <Btn size="sm" kind="subtle" onClick={async () => { await run(() => v1(`/api-keys/${k.id}`, { method: "DELETE" }), "Key revoked"); reload(); }}>Revoke</Btn> },
          ]} />
      </Panel>
    </div>
  );
}

function ApiDocs() {
  const me = useMe();
  const base = typeof window === "undefined" ? "" : window.location.origin;
  const code = `# Submit leads and process them with a profile
curl -X POST ${base}/api/v1/leads \\
  -H "x-api-key: $MMA_KEY" -H "x-org-id: ${me?.org.id}" \\
  -H "content-type: application/json" -H "Idempotency-Key: batch-2026-12-16-001" \\
  -d '{"profileId":"<profile id>","leads":[{"first_name":"Ann","last_name":"Lee","phone":"(555) 201-0144","state":"TX"}]}'

# Upload a file (raw body), then commit the mapping
curl -X POST "${base}/api/v1/imports?filename=leads.csv" -H "x-api-key: $MMA_KEY" --data-binary @leads.csv
curl -X POST ${base}/api/v1/imports/<id>/commit -H "x-api-key: $MMA_KEY" -H "content-type: application/json" \\
  -d '{"mapping":{"Phone":"phone","First":"first_name"},"profileId":"<profile id>"}'

# Poll the job and download results
curl ${base}/api/v1/jobs/<job id> -H "x-api-key: $MMA_KEY"
curl ${base}/api/v1/jobs/<job id>/results.csv -H "x-api-key: $MMA_KEY" -o results.csv`;
  return (
    <Panel title="Quick start" sub="Errors always look like { error: { code, message, correlationId } }. Every response carries x-correlation-id.">
      <pre className="overflow-x-auto rounded-xl bg-black/40 p-4 font-mono text-xs leading-relaxed text-slate-300">{code}</pre>
    </Panel>
  );
}

/* ------------------------------------------------------------ organization & projects */

export function Organization(_: PageProps) {
  const me = useMe();
  const can = useCan();
  const { data: orgs, reload: reloadOrgs } = useApi<any[]>("/organizations");
  const { data: projects, reload } = useProjects();
  const { data: profiles } = useProfiles();
  const [newProj, setNewProj] = useState(false);
  const [newOrg, setNewOrg] = useState("");
  const { run, busy } = useAction();
  const org = orgs?.find((o) => o.id === me?.org.id);
  const [retention, setRetention] = useState<string>("");
  return (
    <div>
      <PageHead title="Organization" icon={<Icon name="org" className="h-5 w-5" />} sub={`${me?.org.name} · your role: ${me?.roleLabel}`} actions={can("org.manage") && <Btn onClick={() => setNewProj(true)}><Icon name="plus" />New project</Btn>} />
      <div className="grid gap-4 xl:grid-cols-3">
        <Panel title="Settings">
          {org ? (
            <div className="space-y-3 text-sm">
              <div className="flex justify-between"><span className="text-slate-400">Status</span><Pill cls={org.status === "active" ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : undefined}>{org.status}</Pill></div>
              <div className="flex justify-between"><span className="text-slate-400">Leads</span><span className="text-slate-200">{n(org.leads)}</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Created</span><span className="text-slate-200">{dt(org.createdAt)}</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Data retention</span><span className="text-slate-200">{org.retentionDays ? `${org.retentionDays} days` : "Not set"}</span></div>
              {can("org.manage") && (
                <div className="flex items-end gap-2 border-t border-white/[0.05] pt-3">
                  <Field label="Retention (days)" hint="Policy setting; confirm with counsel before enforcing." className="flex-1"><input type="number" className={inputCls} value={retention} onChange={(e) => setRetention(e.target.value)} placeholder={String(org.retentionDays ?? "")} /></Field>
                  <Btn kind="ghost" disabled={busy || !retention} onClick={async () => { await run(() => v1(`/organizations/${org.id}`, { method: "PATCH", json: { retentionDays: Number(retention) } }), "Saved"); setRetention(""); reloadOrgs(); }}>Save</Btn>
                </div>
              )}
            </div>
          ) : <Skeleton h={120} />}
        </Panel>
        <Panel title="Projects" sub="Projects group leads and carry a default processing profile." className="xl:col-span-2" pad={false}>
          <DataTable rows={projects ?? []} empty="No projects yet"
            cols={[
              { key: "name", label: "Project", render: (p) => <div><div className="font-medium text-slate-100">{p.name}</div><div className="text-xs text-slate-500">{p.description ?? ""}</div></div> },
              { key: "prof", label: "Default profile", render: (p) => can("org.manage") ? <Select className="!w-48 !py-1 !text-xs" value={p.profile_id ?? ""} placeholder="None" onChange={async (v) => { await run(() => v1(`/projects/${p.id}`, { method: "PATCH", json: { profileId: v || null } }), "Project updated"); reload(); }} options={(profiles ?? []).map((x) => ({ value: x.id, label: x.name }))} /> : p.profile_name ?? "—" },
              { key: "src", label: "Source / campaign", render: (p) => <span className="text-xs text-slate-400">{p.lead_source ?? "—"} · {p.campaign_id ?? "—"}</span> },
              { key: "leads", label: "Leads", align: "right", render: (p) => n(p.leads) },
              { key: "el", label: "Eligible", align: "right", render: (p) => <span className="text-emerald-300">{n(p.eligible)}</span> },
            ]} />
        </Panel>
        {me?.superAdmin && (
          <Panel title="All organizations (super administrator)" className="xl:col-span-3" pad={false}
            right={<div className="flex gap-2"><input className={`${inputCls} !w-56 !py-1`} value={newOrg} onChange={(e) => setNewOrg(e.target.value)} placeholder="New organization name" /><Btn size="sm" disabled={!newOrg || busy} onClick={async () => { await run(() => v1("/organizations", { method: "POST", json: { name: newOrg } }), "Organization created"); setNewOrg(""); reloadOrgs(); }}>Create</Btn></div>}>
            <DataTable rows={orgs ?? []} cols={[
              { key: "name", label: "Name", render: (o) => <span className="font-medium">{o.name}</span> },
              { key: "status", label: "Status", render: (o) => <Pill>{o.status}</Pill> },
              { key: "leads", label: "Leads", align: "right", render: (o) => n(o.leads) },
              { key: "at", label: "Created", align: "right", render: (o) => <span className="text-xs text-slate-500">{dt(o.createdAt)}</span> },
            ]} />
          </Panel>
        )}
      </div>
      <NewProject open={newProj} onClose={() => setNewProj(false)} onDone={reload} />
    </div>
  );
}

function NewProject({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState<Record<string, string>>({ defaultCountry: "US" });
  const { data: profiles } = useProfiles();
  const { run, busy } = useAction();
  const set = (k: string, v: string) => setF({ ...f, [k]: v });
  return (
    <Modal open={open} onClose={onClose} title="New project" footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy || !f.name} onClick={async () => { const r = await run(() => v1("/projects", { method: "POST", json: { ...f, profileId: f.profileId || null } }), "Project created"); if (r) { setF({ defaultCountry: "US" }); onClose(); onDone(); } }}>Create</Btn></>}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Name" className="md:col-span-2"><input className={inputCls} value={f.name ?? ""} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label="Description" className="md:col-span-2"><input className={inputCls} value={f.description ?? ""} onChange={(e) => set("description", e.target.value)} /></Field>
        <Field label="Lead source"><input className={inputCls} value={f.leadSource ?? ""} onChange={(e) => set("leadSource", e.target.value)} /></Field>
        <Field label="VICIdial campaign ID"><input className={inputCls} value={f.campaignId ?? ""} onChange={(e) => set("campaignId", e.target.value)} /></Field>
        <Field label="Default country"><input className={inputCls} value={f.defaultCountry ?? ""} onChange={(e) => set("defaultCountry", e.target.value.toUpperCase().slice(0, 2))} /></Field>
        <Field label="Default profile"><Select value={f.profileId ?? ""} onChange={(v) => set("profileId", v)} placeholder="None" options={(profiles ?? []).map((p) => ({ value: p.id, label: p.name }))} /></Field>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------ users */

export function Users(_: PageProps) {
  const { data, error, reload } = useApi<any[]>("/users");
  const { data: roles } = useApi<{ roles: { role: string; label: string; permissions: string[] }[]; permissions: string[] }>("/roles");
  const [add, setAdd] = useState(false);
  const me = useMe();
  const { run, busy } = useAction();
  const roleOpts = (roles?.roles ?? []).filter((r) => r.role !== "super_admin" || me?.superAdmin).map((r) => ({ value: r.role, label: r.label }));
  return (
    <div>
      <PageHead title="Users & roles" icon={<Icon name="users" className="h-5 w-5" />} sub="Role-based access, enforced by the server on every request." actions={<Btn onClick={() => setAdd(true)}><Icon name="plus" />Add user</Btn>} />
      <ErrorBox msg={error} />
      <Panel pad={false}>
        <DataTable rows={data ?? []} empty="No members"
          cols={[
            { key: "email", label: "User", render: (u) => <span className="font-medium text-slate-100">{u.email}</span> },
            { key: "role", label: "Role", render: (u) => <Select className="!w-52 !py-1 !text-xs" value={u.role} onChange={async (v) => { await run(() => v1(`/users/${u.id}`, { method: "PATCH", json: { role: v } }), "Role changed"); reload(); }} options={roleOpts} /> },
            { key: "st", label: "Account", render: (u) => <Toggle checked={!u.disabled} disabled={busy} onChange={async (v) => { await run(() => v1(`/users/${u.id}`, { method: "PATCH", json: { disabled: !v } }), v ? "Enabled" : "Disabled"); reload(); }} label={u.disabled ? "Disabled" : "Active"} /> },
            { key: "last", label: "Last sign-in", render: (u) => <span className="text-xs text-slate-500">{u.lastLoginAt ? ago(u.lastLoginAt) : "never"}</span> },
            { key: "since", label: "Member since", render: (u) => <span className="text-xs text-slate-500">{dt(u.since)}</span> },
            { key: "rm", label: "", align: "right", render: (u) => <Btn size="sm" kind="subtle" disabled={busy} onClick={async () => { await run(() => v1(`/users/${u.id}`, { method: "DELETE" }), "Member removed"); reload(); }}>Remove</Btn> },
          ]} />
      </Panel>
      {roles && (
        <Panel className="mt-4" title="Permission matrix" pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="border-b border-white/[0.06] text-slate-500"><th className="px-3 py-2 text-left">Permission</th>{roles.roles.map((r) => <th key={r.role} className="px-2 py-2 text-center font-medium">{r.label}</th>)}</tr></thead>
              <tbody>
                {roles.permissions.map((p) => (
                  <tr key={p} className="border-b border-white/[0.03]">
                    <td className="px-3 py-1.5 font-mono text-slate-300">{p}</td>
                    {roles.roles.map((r) => <td key={r.role} className="px-2 py-1.5 text-center">{r.permissions.includes(p) ? <span className="text-emerald-400">●</span> : <span className="text-slate-700">·</span>}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <AddUser open={add} onClose={() => setAdd(false)} onDone={reload} roles={roleOpts} />
    </div>
  );
}

function AddUser({ open, onClose, onDone, roles }: { open: boolean; onClose: () => void; onDone: () => void; roles: { value: string; label: string }[] }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("read_only");
  const [password, setPassword] = useState("");
  const { run, busy } = useAction();
  return (
    <Modal open={open} onClose={onClose} title="Add user" footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy || !email} onClick={async () => { const r = await run(() => v1("/users", { method: "POST", json: { email, role, password } }), "User added"); if (r) { setEmail(""); setPassword(""); onClose(); onDone(); } }}>Add</Btn></>}>
      <div className="space-y-3">
        <Field label="Email"><input className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Role"><Select value={role} onChange={setRole} options={roles} /></Field>
        <Field label="Initial password" hint="Needed only for a new account (12+ characters). Existing accounts just get the membership."><input type="password" className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
