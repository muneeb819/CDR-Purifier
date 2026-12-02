"use client";

import { useCallback, useEffect, useState } from "react";
import { api, num, pct } from "@/lib/client";
import { Btn, Card, Err, Stat, Table, inputCls } from "./ui";

/* eslint-disable @typescript-eslint/no-explicit-any */

const p1 = (v: any) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);
const s1 = (v: any, unit = "s") => (v === null || v === undefined ? "—" : `${Number(v).toFixed(1)}${unit}`);
const delta = (v: any, unit: string, pp = false) => {
  if (v === null || v === undefined) return "no baseline";
  const n = Number(v);
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(pp ? 1 : 0)}${unit} vs prev period`;
};

export default function Health() {
  const [pastDays, setPastDays] = useState("7");
  const [floor, setFloor] = useState("50");
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [auto, setAuto] = useState(false);

  const load = useCallback(async () => {
    try {
      setErr(null);
      const f = pastDays ? { past_days: Number(pastDays) } : {};
      setData(await api(`/insights?floor=${floor}&filters=${encodeURIComponent(JSON.stringify(f))}`));
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [pastDays, floor]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    if (!auto) return;
    const h = setInterval(load, 15000);
    return () => clearInterval(h);
  }, [load, auto]);

  const k = data?.kpis;
  const c = k?.current;
  const b = k?.baseline;
  const alerts: any[] = data?.alerts ?? [];
  const crit = alerts.filter((a) => a.level === "critical").length;
  const warn = alerts.filter((a) => a.level === "warning").length;
  const T = data?.thresholds ?? {};

  return (
    <div className="space-y-4">
      <Card
        title="Health & anomalies"
        right={
          <label className="flex items-center gap-2 text-xs text-slate-400">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> auto-refresh 15s
          </label>
        }
      >
        <div className="flex flex-wrap items-end gap-3 text-xs text-slate-400">
          <label className="flex flex-col gap-1">Window
            <select className={inputCls} value={pastDays} onChange={(e) => setPastDays(e.target.value)}>
              <option value="1">Today vs yesterday</option>
              <option value="3">Past 3 days</option>
              <option value="7">Past 7 days</option>
              <option value="30">Past 30 days</option>
              <option value="">All time (no baseline)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">Sample floor
            <select className={inputCls} value={floor} onChange={(e) => setFloor(e.target.value)}>
              <option value="10">10 attempts</option><option value="50">50 attempts</option><option value="300">300 attempts</option>
            </select>
          </label>
          <Btn onClick={load}>Refresh</Btn>
          <span className="pb-1.5 text-slate-500">
            Alerts need ≥ {floor} attempts in the window — a 3-call ASR is an observation, not a trend.
          </span>
        </div>
      </Card>
      <Err msg={err} />

      {c && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
          <Stat label="Attempts" value={num(c.total_calls)} sub={k?.deltas?.calls >= 0 ? `+${num(k.deltas.calls)} vs prev` : `${num(k.deltas.calls)} vs prev`} />
          <Stat label="ASR" value={p1(c.answer_rate)} sub={delta(k?.deltas?.asr_pp, "pp", true)} />
          <Stat label="ACD (answered)" value={s1(c.acd)} sub={delta(k?.deltas?.acd_s, "s")} />
          <Stat label="NER (network)" value={p1(c.ner_rate)} sub={delta(k?.deltas?.ner_pp, "pp", true)} />
          <Stat label="Short-call share" value={p1(c.short_call_share)} sub={`${num(c.short_calls)} calls &lt; 5s`} />
          <Stat label="Transfer rate" value={p1(c.transfer_rate)} sub={c.transfer_rate === null ? "no transfer labels" : `${num(c.transfer_labelled)} labelled`} />
          <Stat label="PDD p50 / p90" value={`${s1(c.pdd_p50)} / ${s1(c.pdd_p90)}`} sub="post-dial delay" />
          <Stat label="MOS avg" value={s1(c.mos_avg, "")} sub={c.mos_avg == null ? "no mos fields" : "warn <4.0 · crit <3.5"} />
          <Stat label="Jitter avg" value={s1(c.jitter_avg, "ms")} sub={c.jitter_avg == null ? "no jitter fields" : "warn >20 · crit >50"} />
          <Stat label="Latency avg" value={s1(c.latency_avg, "ms")} sub={c.latency_avg == null ? "no latency fields" : "warn >100 · crit >150"} />
          <Stat label="Packet loss avg" value={s1(c.packet_loss_avg, "%")} sub={c.packet_loss_avg == null ? "no loss fields" : "warn >0.5 · crit >1.0"} />
          <Stat label="Data quality" value={`${num(c.avg_quality, 1)}/100`} sub={`${num(c.quarantined_calls)} quarantined`} />
        </div>
      )}

      <Card
        title={`Alerts (${crit} critical · ${warn} warning)`}
        right={<span className="text-xs text-slate-500">baseline: {data?.baseline_filters ? `${data.baseline_filters.day_from} → ${data.baseline_filters.day_to}` : "none (all-time window)"}</span>}
      >
        {alerts.length === 0 ? (
          <p className="py-6 text-center text-sm text-emerald-400">
            {c ? "No metric breached its warning threshold in this window." : "No data yet."}
          </p>
        ) : (
          <div className="space-y-2">
            {alerts.slice(0, 40).map((a, i) => (
              <div
                key={i}
                className={`rounded-lg border p-3 text-sm ${
                  a.level === "critical" ? "border-rose-800 bg-rose-950/40" : "border-amber-800 bg-amber-950/30"
                }`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className={`font-semibold ${a.level === "critical" ? "text-rose-300" : "text-amber-300"}`}>
                    {a.level === "critical" ? "CRITICAL" : "WARNING"} · {a.metric}
                    <span className="ml-2 font-normal text-slate-300">{a.dimension} = {a.key}</span>
                  </span>
                  <span className="font-mono text-xs text-slate-400">
                    {num(a.attempts)} attempts{a.baseline !== null ? ` · baseline ${a.baseline}` : ""}
                  </span>
                </div>
                <p className="mt-1 text-slate-300">{a.message}</p>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Duration distribution (not just the average)">
          <Table
            rows={data?.duration_buckets ?? []}
            empty="No data"
            cols={[
              { key: "key", label: "Bucket" },
              { key: "calls", label: "Calls" },
              { key: "answer_rate", label: "Answer", render: (r: any) => p1(r.answer_rate) },
              { key: "acd", label: "ACD", render: (r: any) => s1(r.acd) },
              { key: "short_call_share", label: "Short", render: (r: any) => p1(r.short_call_share) },
            ]}
          />
        </Card>
        <Card title="Outcomes (NER components)">
          <Table
            rows={data?.outcomes ?? []}
            empty="No data"
            cols={[
              { key: "key", label: "Outcome" },
              { key: "calls", label: "Calls" },
              { key: "answer_rate", label: "Answer", render: (r: any) => p1(r.answer_rate) },
              { key: "total_duration", label: "Duration", render: (r: any) => `${num(r.total_duration)}s` },
            ]}
          />
          <p className="mt-2 text-xs text-slate-500">
            NER counts busy / no-answer / cancelled as <i>delivered</i> — only <code>failed</code> is a network failure.
          </p>
        </Card>
        <Card title="Post-dial delay distribution">
          <Table
            rows={data?.pdd_buckets ?? []}
            empty="No PDD fields found in this CDR dialect"
            cols={[
              { key: "key", label: "PDD" },
              { key: "calls", label: "Calls" },
              { key: "answer_rate", label: "Answer", render: (r: any) => p1(r.answer_rate) },
              { key: "acd", label: "ACD", render: (r: any) => s1(r.acd) },
            ]}
          />
        </Card>
        <Card title="Final SIP / cause codes">
          <Table
            rows={data?.sip_codes ?? []}
            empty="No SIP/cause codes found"
            cols={[
              { key: "key", label: "Code" },
              { key: "calls", label: "Calls" },
              { key: "answer_rate", label: "Answer", render: (r: any) => p1(r.answer_rate) },
              { key: "total_duration", label: "Duration", render: (r: any) => `${num(r.total_duration)}s` },
            ]}
          />
        </Card>
      </div>

      <Card title="Thresholds (two tiers, per metric)">
        <div className="overflow-auto">
          <table className="w-full text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr><th className="px-2 py-1 text-left">Metric</th><th className="px-2 py-1 text-right">Warning</th><th className="px-2 py-1 text-right">Critical</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {Object.entries(T).map(([name, t]: [string, any]) => (
                <tr key={name}>
                  <td className="px-2 py-1 text-slate-200">{name}</td>
                  <td className="px-2 py-1 text-right text-amber-400">{t.dir === "below" ? "< " : "> "}{t.warn}</td>
                  <td className="px-2 py-1 text-right text-rose-400">{t.dir === "below" ? "< " : "> "}{t.crit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Sources: carrier route-quality practice — alert on deviation from your own previous period with a sample floor,
          never on a single absolute number.
        </p>
      </Card>
    </div>
  );
}
