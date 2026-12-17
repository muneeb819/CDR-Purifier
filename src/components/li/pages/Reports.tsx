"use client";

import { useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import { Btn, download, dt, Empty, ErrorBox, label, PageHead, Panel, Select, Skeleton, useApi, useToast } from "../kit";

type Report = { key: string; title: string; organization: string; generatedAt: string; periodDays: number; sections: { title: string; columns: string[]; rows: Record<string, unknown>[] }[] };

export default function Reports({ segs }: PageProps) {
  const { data: list } = useApi<{ key: string; title: string; description: string }[]>("/reports");
  const [kind, setKind] = useState(segs[0] ?? "processing");
  const [days, setDays] = useState("30");
  const { data, error, loading } = useApi<Report>(`/reports/${kind}?days=${days}`, [kind, days]);
  const toast = useToast();
  const dl = (fmt: string) => download(`/reports/${kind}?days=${days}&format=${fmt}`, `${kind}-report.${fmt}`).catch((e) => toast("err", e.message));
  return (
    <div>
      <PageHead title="Reports" icon={<Icon name="report" className="h-5 w-5" />} sub="Every figure is computed from stored records at the time you run the report."
        actions={<>
          <Select className="!w-40" value={days} onChange={setDays} options={[{ value: "1", label: "Last 24 hours" }, { value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }, { value: "365", label: "Last 12 months" }]} />
          <Btn kind="ghost" onClick={() => dl("csv")}><Icon name="download" />CSV</Btn>
          <Btn kind="ghost" onClick={() => dl("xlsx")}><Icon name="download" />Excel</Btn>
          <Btn kind="ghost" onClick={() => window.print()}><Icon name="report" />Print / PDF</Btn>
        </>} />
      <div className="mb-4 grid gap-3 md:grid-cols-4 print:hidden">
        {(list ?? []).map((r) => (
          <button key={r.key} onClick={() => setKind(r.key)} className={`rounded-2xl border p-4 text-left transition ${kind === r.key ? "border-indigo-400/50 bg-indigo-500/10" : "border-white/[0.06] bg-slate-900/50 hover:border-white/15"}`}>
            <div className="text-sm font-semibold text-slate-100">{r.title}</div>
            <div className="mt-1 text-xs text-slate-500">{r.description}</div>
          </button>
        ))}
      </div>
      <ErrorBox msg={error} />
      {!data && loading ? <Skeleton h={300} /> : data ? (
        <div className="space-y-4">
          <div className="rounded-2xl border border-white/[0.06] bg-gradient-to-r from-slate-900 to-indigo-950/40 p-5">
            <div className="text-lg font-semibold text-white">{data.title}</div>
            <div className="text-sm text-slate-400">{data.organization} · last {data.periodDays} day(s) · generated {dt(data.generatedAt)}</div>
          </div>
          {data.sections.map((s) => (
            <Panel key={s.title} title={s.title} pad={false}>
              {s.rows.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr className="border-b border-white/[0.06] text-left text-[11px] uppercase tracking-wider text-slate-500">{s.columns.map((c) => <th key={c} className={`px-4 py-2 ${s.rows.some((r) => typeof r[c] === "number") ? "text-right" : ""}`}>{label(c)}</th>)}</tr></thead>
                    <tbody>
                      {s.rows.map((r, i) => (
                        <tr key={i} className="border-b border-white/[0.03]">
                          {s.columns.map((c) => {
                            const v = r[c];
                            const num = typeof v === "number";
                            return <td key={c} className={`px-4 py-2 ${num ? "text-right tabular-nums text-slate-100" : "text-slate-300"}`}>{v === null || v === undefined ? "—" : num ? (v as number).toLocaleString() : String(v)}</td>;
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty title="No data in this period" />}
            </Panel>
          ))}
        </div>
      ) : null}
    </div>
  );
}
