"use client";

import { useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import { DataTable, dt, Empty, ErrorBox, fmtPhone, go, HBars, Kpi, label, n, PageHead, Panel, Pill, Select, Skeleton, TestBadge, useApi } from "../kit";

const CAPS = ["phone_id", "res_or_business", "disconnect", "right_party", "reverse_append"];
const CAP_LABEL: Record<string, string> = { phone_id: "Phone type & carrier", res_or_business: "Residential / business", disconnect: "Disconnect status", right_party: "Right-party match", reverse_append: "Reverse append" };

function summarize(e: any): string {
  const r = e.returned ?? {};
  if (e.error) return e.error;
  const parts = [r.phoneType, r.carrier, r.classification, r.status, r.match].filter((x) => x !== undefined && x !== null && x !== "");
  return parts.length ? parts.map(String).join(" · ") : JSON.stringify(r).slice(0, 120);
}

export default function Enrichment(_: PageProps) {
  const [cap, setCap] = useState("");
  const { data, error, loading } = useApi<{ rows: any[]; summary: any[] }>(`/enrichment?limit=200${cap ? `&capability=${cap}` : ""}`, [cap]);
  if (error) return <ErrorBox msg={error} />;
  const sum = data?.summary ?? [];
  const byCap = CAPS.map((c) => ({ c, ok: sum.filter((s) => s.capability === c && s.status === "ok").reduce((a, b) => a + b.n, 0), all: sum.filter((s) => s.capability === c).reduce((a, b) => a + b.n, 0) })).filter((x) => x.all);
  const units = sum.reduce((a, b) => a + (b.units ?? 0), 0);
  return (
    <div>
      <PageHead title="Phone intelligence" icon={<Icon name="enrich" className="h-5 w-5" />} sub="Line type, carrier, reassigned-number, residential/business and disconnect lookups. Every value shows its provider and time; nothing is inferred."
        actions={<Select className="!w-52" value={cap} onChange={setCap} placeholder="All capabilities" options={CAPS.map((c) => ({ value: c, label: CAP_LABEL[c] }))} />} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Lookups" value={n(sum.reduce((a, b) => a + b.n, 0))} icon={<Icon name="enrich" />} />
        <Kpi label="Successful" accent="emerald" value={n(sum.filter((s) => s.status === "ok").reduce((a, b) => a + b.n, 0))} />
        <Kpi label="Not found / failed" accent="amber" value={n(sum.filter((s) => s.status !== "ok").reduce((a, b) => a + b.n, 0))} />
        <Kpi label="Billable units" accent="violet" value={n(units)} sub="as reported by providers" />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Panel title="Coverage by capability">
          {byCap.length ? <HBars rows={byCap.map((x) => ({ label: CAP_LABEL[x.c], value: x.all, sub: `${n(x.ok)} ok`, color: "#22d3ee" }))} /> : <Empty title="No enrichment yet" sub="Enable lookups in a processing profile and configure a provider that supports them." />}
        </Panel>
        <Panel title="Latest results" className="xl:col-span-2" pad={false}>
          {!data && loading ? <div className="p-4"><Skeleton h={200} /></div> : (
            <DataTable rows={data?.rows ?? []} onRow={(r) => go(`leads/${r.lead_id}`)} empty="No results"
              cols={[
                { key: "lead", label: "Lead", render: (r) => <div><div className="text-slate-200">{r.full_name ?? "—"}</div><div className="font-mono text-xs text-slate-500">{fmtPhone(r.primary_e164)}</div></div> },
                { key: "cap", label: "Capability", render: (r) => <span className="flex items-center gap-1.5">{CAP_LABEL[r.capability] ?? label(r.capability)}{r.is_test && <TestBadge />}</span> },
                { key: "val", label: "Result", render: (r) => <span className="text-xs text-slate-300">{summarize(r)}</span> },
                { key: "st", label: "Status", render: (r) => <Pill cls={r.status === "ok" ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30" : "bg-amber-500/15 text-amber-300 ring-amber-500/30"}>{label(r.status)}</Pill> },
                { key: "prov", label: "Provider", render: (r) => <span className="text-xs text-slate-400">{r.provider}</span> },
                { key: "at", label: "When", align: "right", render: (r) => <span className="text-xs text-slate-500">{dt(r.created_at)}</span> },
              ]} />
          )}
        </Panel>
      </div>
    </div>
  );
}
