"use client";

import { useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import { ago, Btn, DataTable, download, dt, Empty, ErrorBox, HBars, label, n, PageHead, Panel, Pill, Progress, Skeleton, useAction, useApi, useCan, useToast, v1 } from "../kit";
import { ReasonModal } from "./Leads";
import { ExportModal } from "./shared";

const ST: Record<string, string> = {
  PENDING_APPROVAL: "bg-amber-500/15 text-amber-300 ring-amber-500/30", RUNNING: "bg-indigo-500/15 text-indigo-300 ring-indigo-500/30", COMPLETED: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  PARTIALLY_COMPLETED: "bg-teal-500/15 text-teal-300 ring-teal-500/30", FAILED: "bg-rose-500/15 text-rose-300 ring-rose-500/30", REJECTED: "bg-slate-500/15 text-slate-400 ring-slate-500/30",
};

export default function Exports({ segs }: PageProps) {
  const { data, error, loading, reload } = useApi<any[]>("/exports?limit=100", [], 5000);
  const [open, setOpen] = useState<string | null>(segs[0] ?? null);
  const [req, setReq] = useState(false);
  const [reject, setReject] = useState<string | null>(null);
  const can = useCan();
  const toast = useToast();
  const { run, busy } = useAction();
  const act = async (id: string, a: string, ok: string) => { await run(() => v1(`/exports/${id}/${a}`, { method: "POST" }), ok); reload(); };
  return (
    <div>
      <PageHead title="Exports" icon={<Icon name="export" className="h-5 w-5" />} sub="Two-person flow: a request, then an approval. Every record is re-verified when the export runs; skipped records keep their reason."
        actions={<Btn onClick={() => setReq(true)}><Icon name="plus" />New export</Btn>} />
      <ErrorBox msg={error} />
      <Panel pad={false}>
        {!data && loading ? <div className="p-4"><Skeleton h={200} /></div> : !data?.length ? <Empty title="No exports yet" sub="Request an export from a completed job, a selection of leads, or here." icon={<Icon name="export" className="h-6 w-6" />} /> : (
          <ul className="divide-y divide-white/[0.04]">
            {data.map((e) => (
              <li key={e.id}>
                <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <button onClick={() => setOpen(open === e.id ? null : e.id)} className="flex min-w-[220px] flex-1 items-center gap-3 text-left">
                    <span className="grid h-9 w-9 place-items-center rounded-lg bg-white/[0.04] text-slate-300"><Icon name={e.destination === "vicidial" ? "phone" : "download"} /></span>
                    <span>
                      <span className="block text-sm font-medium text-slate-100">{e.destination === "vicidial" ? `VICIdial · ${e.integration_name ?? "integration"}` : "CSV file"}{e.options?.listId ? ` · list ${e.options.listId}` : ""}</span>
                      <span className="block text-xs text-slate-500">Requested by {e.requested_by} {ago(e.created_at)}{e.approved_by ? ` · approved by ${e.approved_by}` : ""}{e.options?.testMode ? " · test mode" : ""}</span>
                    </span>
                  </button>
                  <Pill cls={ST[e.status]}>{label(e.status)}</Pill>
                  <div className="w-44">
                    {e.total > 0 ? <><Progress total={e.total} segments={[{ value: e.exported, color: "#10b981", label: "Exported" }, { value: e.skipped, color: "#f59e0b", label: "Skipped" }, { value: e.failed, color: "#f43f5e", label: "Failed" }]} /><div className="mt-1 text-[11px] text-slate-500">{n(e.exported)} sent · {n(e.skipped)} skipped · {n(e.failed)} failed</div></> : <span className="text-xs text-slate-500">—</span>}
                  </div>
                  <div className="flex gap-1.5">
                    {e.status === "PENDING_APPROVAL" && can("exports.approve") && <><Btn size="sm" kind="success" disabled={busy} onClick={() => act(e.id, "approve", "Approved; export running")}>Approve</Btn><Btn size="sm" kind="ghost" onClick={() => setReject(e.id)}>Reject</Btn></>}
                    {["PARTIALLY_COMPLETED", "FAILED"].includes(e.status) && e.failed > 0 && can("exports.approve") && <Btn size="sm" kind="ghost" disabled={busy} onClick={() => act(e.id, "retry", "Retrying failed records")}>Retry failed</Btn>}
                    {e.destination === "csv" && e.storage_key && can("exports.approve") && <Btn size="sm" kind="ghost" onClick={() => download(`/exports/${e.id}/download`, "export.csv").catch((x) => toast("err", x.message))}><Icon name="download" className="h-3.5 w-3.5" />CSV</Btn>}
                  </div>
                </div>
                {e.error && <div className="px-4 pb-2 text-xs text-rose-300">{e.error}</div>}
                {open === e.id && <Records id={e.id} />}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <ExportModal open={req} onClose={() => setReq(false)} />
      <ReasonModal open={!!reject} onClose={() => setReject(null)} title="Reject export" min={3} text="The request is closed and nothing is exported." action={(reason) => v1(`/exports/${reject}/cancel`, { method: "POST", json: { reason } })} ok="Export rejected" onDone={reload} />
    </div>
  );
}

function Records({ id }: { id: string }) {
  const { data } = useApi<{ rows: any[]; reasons: any[] }>(`/exports/${id}/records?limit=100`, [id]);
  if (!data) return <div className="px-4 pb-4"><Skeleton h={80} /></div>;
  return (
    <div className="grid gap-4 bg-black/20 p-4 lg:grid-cols-[320px_1fr]">
      <div>
        <div className="mb-2 text-xs font-medium uppercase tracking-wider text-slate-500">Outcomes</div>
        {data.reasons.length ? <HBars rows={data.reasons.map((r) => ({ label: `${label(r.status)}${r.reason ? `: ${r.reason}` : ""}`, value: r.n, color: r.status === "exported" ? "#10b981" : r.status === "skipped" ? "#f59e0b" : "#f43f5e" }))} /> : <span className="text-sm text-slate-500">Not run yet</span>}
      </div>
      <DataTable rows={data.rows} dense empty="No records yet"
        cols={[
          { key: "lead", label: "Lead", render: (r) => r.full_name ?? String(r.lead_id).slice(0, 8) },
          { key: "st", label: "Status", render: (r) => <Pill cls={r.status === "exported" ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : r.status === "skipped" ? "bg-amber-500/15 text-amber-300 ring-amber-500/30" : "bg-rose-500/15 text-rose-300 ring-rose-500/30"}>{r.status}</Pill> },
          { key: "reason", label: "Reason", render: (r) => <span className="text-xs text-slate-400">{r.reason ?? "—"}</span> },
          { key: "ext", label: "External ID", render: (r) => <span className="font-mono text-xs text-slate-500">{r.external_id ?? "—"}</span> },
          { key: "at", label: "At", align: "right", render: (r) => <span className="text-xs text-slate-500">{dt(r.at)}</span> },
        ]} />
    </div>
  );
}
