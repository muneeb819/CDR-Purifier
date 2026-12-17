"use client";

import { useState } from "react";
import type { PageProps } from "../Shell";
import { Icon } from "../icons";
import {
  ago, Btn, DECISION_STYLE, DecisionPill, Empty, ErrorBox, fmtPhone, go, HBars, Kpi, label, Legend, n, PageHead, Pager, Panel, Select, Skeleton, StackedBars,
  StatusPill, Tabs, useApi, useCan,
} from "../kit";
import { OverrideModal } from "./Leads";

const CATS = ["internal_dnc", "national_dnc", "state_dnc", "litigator", "reassigned", "line_type", "calling_time", "consent", "ai_automated"];
const CAT_LABEL: Record<string, string> = { internal_dnc: "Internal", national_dnc: "National DNC", state_dnc: "State DNC", litigator: "Litigator", reassigned: "Reassigned", line_type: "Line type", calling_time: "Calling time", consent: "Consent", ai_automated: "AI / ATDS" };
const ST_COLORS: Record<string, string> = { PASS: "#10b981", FAIL: "#f43f5e", WARNING: "#f59e0b", UNKNOWN: "#8b5cf6", ERROR: "#f97316", EXPIRED: "#d946ef", NOT_CHECKED: "#475569", MANUAL_REVIEW_REQUIRED: "#fbbf24" };

export default function Compliance(_: PageProps) {
  const [tab, setTab] = useState("review");
  return (
    <div>
      <PageHead title="Compliance" icon={<Icon name="shield" className="h-5 w-5" />} sub="Operational classifications under your configured policy. They are not legal determinations; have counsel review your rules." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "review", label: "Review queue" }, { id: "blocked", label: "Blocked" }, { id: "summary", label: "Summary" }]} />
      <div className="mt-4">{tab === "summary" ? <Summary /> : <Queue decision={tab === "review" ? "REVIEW_REQUIRED" : "BLOCKED"} />}</div>
    </div>
  );
}

function Summary() {
  const [days, setDays] = useState("30");
  const { data, error } = useApi<any>(`/compliance/summary?days=${days}`, [days]);
  if (error) return <ErrorBox msg={error} />;
  if (!data) return <Skeleton h={300} />;
  const dec = Object.fromEntries((data.decisions as any[]).map((d) => [d.decision, d.n]));
  const statuses = [...new Set((data.categories as any[]).map((c) => c.status))].sort();
  const series = statuses.map((s) => ({ key: s, label: label(s), color: ST_COLORS[s] ?? "#64748b", values: CATS.map((c) => (data.categories as any[]).find((x) => x.category === c && x.status === s)?.n ?? 0) }));
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Select className="!w-40" value={days} onChange={setDays} options={[{ value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }]} /></div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {["ELIGIBLE_UNDER_POLICY", "CONDITIONALLY_ELIGIBLE", "REVIEW_REQUIRED", "BLOCKED", "NOT_EVALUATED"].map((d) => (
          <Kpi key={d} label={DECISION_STYLE[d].label} value={n(dec[d] ?? 0)} accent={{ ELIGIBLE_UNDER_POLICY: "emerald", CONDITIONALLY_ELIGIBLE: "teal", REVIEW_REQUIRED: "amber", BLOCKED: "rose", NOT_EVALUATED: "slate" }[d]} onClick={() => go(`leads?decision=${d}`)} />
        ))}
      </div>
      <Panel title="Check outcomes by category" sub={`Current results, last ${data.days} days. Unknown, error and expired never count as a pass.`}>
        {series.length ? <><StackedBars labels={CATS.map((c) => CAT_LABEL[c])} series={series} height={240} /><div className="mt-3"><Legend items={series.map((s) => ({ label: s.label, color: s.color, value: n(s.values.reduce((a, b) => a + b, 0)) }))} /></div></> : <Empty title="No checks in this period" />}
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Top reasons leads were not eligible">
          {data.topReasons.length ? <HBars rows={data.topReasons.map((r: any) => ({ label: <span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: DECISION_STYLE[r.classification]?.hex }} />{r.summary ?? "—"}</span>, value: r.n, color: DECISION_STYLE[r.classification]?.hex }))} /> : <Empty title="Nothing blocked or held" />}
        </Panel>
        <Panel title="Data sources used">
          {data.providers.length ? <HBars rows={data.providers.map((p: any) => ({ label: <span>{p.provider}{p.test ? <span className="ml-2 text-[10px] text-fuchsia-300">{n(p.test)} test</span> : null}</span>, value: p.n, color: "#22d3ee" }))} /> : <Empty title="No provider checks yet" />}
        </Panel>
      </div>
    </div>
  );
}

function Queue({ decision }: { decision: string }) {
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [review, setReview] = useState<{ id: string; decision: string } | null>(null);
  const can = useCan();
  const { data, error, loading, reload } = useApi<{ rows: any[]; total: number }>(`/compliance/review?decision=${decision}&limit=50&offset=${offset}`, [decision, offset], 15000);
  if (error) return <ErrorBox msg={error} />;
  return (
    <Panel pad={false} title={decision === "REVIEW_REQUIRED" ? "Leads waiting for a human decision" : "Blocked leads"} sub={decision === "REVIEW_REQUIRED" ? "Oldest first. Each shows the checks that did not pass." : "Blocked by policy. Overrides are recorded with your identity and reason."}
      right={<span className="text-sm text-slate-400">{n(data?.total)} lead(s)</span>}>
      {!data && loading ? <div className="p-4"><Skeleton h={200} /></div> : !data?.rows.length ? (
        <Empty title={decision === "REVIEW_REQUIRED" ? "The review queue is empty" : "No blocked leads"} icon={<Icon name="check" className="h-6 w-6" />} />
      ) : (
        <ul className="divide-y divide-white/[0.04]">
          {data.rows.map((r) => (
            <li key={r.id}>
              <div className="flex cursor-pointer flex-wrap items-center gap-3 px-4 py-3 hover:bg-white/[0.02]" onClick={() => setOpen(open === r.id ? null : r.id)}>
                <Icon name={open === r.id ? "check" : "plus"} className="h-3.5 w-3.5 text-slate-500" />
                <div className="min-w-[180px] flex-1">
                  <div className="font-medium text-slate-100">{r.full_name ?? "Unnamed"} <span className="ml-2 font-mono text-xs text-slate-500">{fmtPhone(r.primary_e164)}</span></div>
                  <div className="text-xs text-slate-500">{r.decision_reason}</div>
                </div>
                <div className="flex flex-wrap gap-1">{(r.issues ?? []).slice(0, 4).map((i: any) => <span key={i.category} title={i.explanation}><StatusPill s={i.status} /></span>)}</div>
                <span className="w-16 text-xs text-slate-400">{r.state ?? "—"}</span>
                <span className="w-20 text-right text-xs text-slate-500">{ago(r.decision_at)}</span>
                <div className="flex gap-1.5" onClick={(e) => e.stopPropagation()}>
                  <Btn size="sm" kind="ghost" onClick={() => go(`leads/${r.id}`)}>Open</Btn>
                  {can("compliance.review") && <Btn size="sm" onClick={() => setReview({ id: r.id, decision: r.decision })}>Decide</Btn>}
                </div>
              </div>
              {open === r.id && (
                <div className="bg-black/20 px-4 py-3">
                  {(r.issues ?? []).length ? (
                    <table className="w-full text-sm">
                      <tbody>
                        {r.issues.map((i: any) => (
                          <tr key={i.category} className="border-b border-white/[0.03] last:border-0">
                            <td className="w-40 py-1.5 text-slate-300">{CAT_LABEL[i.category] ?? i.category}</td>
                            <td className="w-40 py-1.5"><StatusPill s={i.status} /></td>
                            <td className="py-1.5 text-xs text-slate-400">{i.explanation}</td>
                            <td className="py-1.5 text-right text-xs text-slate-500">{i.provider ?? ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : <div className="text-sm text-slate-500">No failing checks recorded on the latest assessment. <DecisionPill d={r.decision} /></div>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && <Pager total={data.total} limit={50} offset={offset} onChange={setOffset} />}
      {review && <OverrideModal open onClose={() => setReview(null)} leadId={review.id} current={review.decision} onDone={reload} />}
    </Panel>
  );
}
