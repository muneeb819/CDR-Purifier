"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Btn, Card, Err, Table, inputCls } from "./ui";

type User = { id: number; email: string; role: string; disabled: boolean; last_login_at: string | null };
type Key = { id: number; name: string; prefix: string; role: string; revoked: boolean; created_by: string | null; last_used_at: string | null };
type Disp = { code: string; category: string; transfer: boolean; sale: boolean; dnc: boolean; label: string | null };
type Ev = { id: number; at: string; actor: string | null; action: string; detail: Record<string, unknown> | null; ip: string | null };

const when = (s: string | null) => (s ? new Date(s).toLocaleString() : "never");

export default function Access() {
  const [users, setUsers] = useState<User[]>([]);
  const [keys, setKeys] = useState<Key[]>([]);
  const [events, setEvents] = useState<Ev[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [u, setU] = useState({ email: "", password: "", role: "viewer" });
  const [k, setK] = useState({ name: "", role: "ingest" });
  const [disps, setDisps] = useState<Disp[]>([]);
  const [d, setD] = useState({ code: "", category: "human", transfer: false, sale: false, dnc: false, label: "" });

  const load = useCallback(async () => {
    try {
      const [a, b, c, dd] = await Promise.all([api("/admin/users"), api("/admin/keys"), api("/admin/audit?limit=100"), api("/admin/dispositions")]);
      setDisps(dd.custom);
      setUsers(a.users);
      setKeys(b.keys);
      setEvents(c.events);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="space-y-4">
      <Err msg={err} />
      <Card title="Users">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input className={inputCls} placeholder="email" value={u.email} onChange={(e) => setU({ ...u, email: e.target.value })} />
          <input className={inputCls} placeholder="password (12+ chars)" type="password" value={u.password} onChange={(e) => setU({ ...u, password: e.target.value })} />
          <select className={inputCls} value={u.role} onChange={(e) => setU({ ...u, role: e.target.value })}>
            <option value="viewer">viewer (read only)</option>
            <option value="operator">operator (ingest, predict, reports)</option>
            <option value="admin">admin (everything)</option>
          </select>
          <Btn onClick={() => act(async () => { await api("/admin/users", { method: "POST", body: JSON.stringify(u) }); setU({ email: "", password: "", role: "viewer" }); })}>Add user</Btn>
        </div>
        <Table<User>
          rows={users}
          cols={[
            { key: "email", label: "Email", align: "left" },
            { key: "role", label: "Role", align: "left" },
            { key: "last_login_at", label: "Last login", render: (r) => when(r.last_login_at) },
            {
              key: "disabled", label: "",
              render: (r) => (
                <Btn kind={r.disabled ? "ghost" : "danger"} onClick={() => act(() => api(`/admin/users/${r.id}`, { method: "PATCH", body: JSON.stringify({ disabled: !r.disabled }) }))}>
                  {r.disabled ? "Enable" : "Disable"}
                </Btn>
              ),
            },
          ]}
        />
      </Card>

      <Card title="API keys">
        <p className="mb-3 text-xs text-slate-400">
          For dialers, scripts and integrations. Send as the <code>X-API-Key</code> header. <b>ingest</b> keys can only push CDRs and request predictions.
        </p>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input className={inputCls} placeholder="name, e.g. vicidial-main" value={k.name} onChange={(e) => setK({ ...k, name: e.target.value })} />
          <select className={inputCls} value={k.role} onChange={(e) => setK({ ...k, role: e.target.value })}>
            <option value="ingest">ingest</option>
            <option value="viewer">viewer</option>
            <option value="operator">operator</option>
            <option value="admin">admin</option>
          </select>
          <Btn onClick={() => act(async () => { const r = await api("/admin/keys", { method: "POST", body: JSON.stringify(k) }); setNewKey(r.key); setK({ name: "", role: "ingest" }); })}>Create key</Btn>
        </div>
        {newKey && (
          <div className="mb-3 rounded-md border border-amber-700 bg-amber-950/50 px-3 py-2 text-sm text-amber-100">
            New key (copy it now, it won&apos;t be shown again): <code className="select-all break-all">{newKey}</code>
          </div>
        )}
        <Table<Key>
          rows={keys}
          cols={[
            { key: "name", label: "Name", align: "left" },
            { key: "prefix", label: "Starts with", align: "left", render: (r) => <code>{r.prefix}…</code> },
            { key: "role", label: "Role", align: "left" },
            { key: "last_used_at", label: "Last used", render: (r) => when(r.last_used_at) },
            {
              key: "revoked", label: "",
              render: (r) => r.revoked ? <span className="text-slate-500">revoked</span> : (
                <Btn kind="danger" onClick={() => confirm(`Revoke key ${r.name}?`) && act(() => api(`/admin/keys/${r.id}`, { method: "DELETE" }))}>Revoke</Btn>
              ),
            },
          ]}
        />
      </Card>

      <Card title="Custom Vicidial statuses">
        <p className="mb-3 text-xs text-slate-400">
          Standard Vicidial statuses (SALE, XFER, DNC, NA, B, AA, DROP, ADC, ...) are built in. Add your campaign&apos;s custom statuses here so
          contacts, transfers and DNC requests are counted correctly. Applies to CDRs ingested from now on.
        </p>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input className={`${inputCls} w-28`} placeholder="code" value={d.code} onChange={(e) => setD({ ...d, code: e.target.value.toUpperCase() })} />
          <select className={inputCls} value={d.category} onChange={(e) => setD({ ...d, category: e.target.value })}>
            <option value="human">person reached</option>
            <option value="machine">answering machine</option>
            <option value="noanswer">no answer / busy</option>
            <option value="dropped">dropped (no agent)</option>
            <option value="bad">bad number</option>
            <option value="notdialed">not dialed</option>
          </select>
          {(["transfer", "sale", "dnc"] as const).map((f) => (
            <label key={f} className="flex items-center gap-1 text-xs text-slate-300">
              <input type="checkbox" checked={d[f]} onChange={(e) => setD({ ...d, [f]: e.target.checked })} /> {f === "dnc" ? "DNC" : f}
            </label>
          ))}
          <input className={inputCls} placeholder="label (optional)" value={d.label} onChange={(e) => setD({ ...d, label: e.target.value })} />
          <Btn onClick={() => act(async () => { await api("/admin/dispositions", { method: "PUT", body: JSON.stringify(d) }); setD({ code: "", category: "human", transfer: false, sale: false, dnc: false, label: "" }); })}>Save status</Btn>
        </div>
        <Table<Disp>
          rows={disps}
          empty="No custom statuses"
          cols={[
            { key: "code", label: "Code", align: "left" },
            { key: "category", label: "Category", align: "left" },
            { key: "flags", label: "Counts as", align: "left", render: (r) => [r.transfer && "transfer", r.sale && "sale", r.dnc && "DNC"].filter(Boolean).join(", ") || "—" },
            { key: "label", label: "Label", align: "left" },
            { key: "x", label: "", render: (r) => <Btn kind="ghost" onClick={() => act(() => api("/admin/dispositions", { method: "PUT", body: JSON.stringify({ code: r.code, delete: true }) }))}>Remove</Btn> },
          ]}
        />
      </Card>

      <Card title="Audit log (latest 100)">
        <Table<Ev>
          rows={events}
          cols={[
            { key: "at", label: "When", align: "left", render: (r) => when(r.at) },
            { key: "actor", label: "Who", align: "left" },
            { key: "action", label: "Action", align: "left" },
            { key: "detail", label: "Detail", align: "left", render: (r) => <code className="text-xs text-slate-400">{JSON.stringify(r.detail ?? {})}</code> },
            { key: "ip", label: "IP" },
          ]}
        />
      </Card>
    </div>
  );
}
