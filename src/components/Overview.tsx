"use client";

import { useCallback, useEffect, useState } from "react";
import { api, money, num, pct, secs } from "@/lib/client";
import { Btn, Card, Chart, Err, Stat, Table, inputCls } from "./ui";


const DIMS = [
  "state", "state_code", "area_code", "src_state", "account", "jurisdiction", "number_type", "dst_number",
  "src_number", "billed_number", "hour", "weekday", "day", "src_ip", "source", "direction", "disposition",
  "flags", "quality_bucket", "quarantined",
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function Overview() {
  const [pastDays, setPastDays] = useState("7");
  const [stateCode, setStateCode] = useState("");
  const [account, setAccount] = useState("");
  const [answered, setAnswered] = useState("");
  const [minDur, setMinDur] = useState("");
  const [dayFrom, setDayFrom] = useState("");
  const [dayTo, setDayTo] = useState("");
  const [includeQuarantined, setIncludeQuarantined] = useState(false);
  const [minQuality, setMinQuality] = useState("");
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [bucket, setBucket] = useState<"day" | "hour" | "minute" | "weekday">("day");
  const [dim, setDim] = useState("state");
  const [auto, setAuto] = useState(false);

  const filters = useCallback(() => {
    const f: Record<string, unknown> = {};
    if (pastDays) f.past_days = Number(pastDays);
    if (stateCode) f.state_code = stateCode.toUpperCase();
    if (account) f.account = account;
    if (answered) f.answered = answered === "true";
    if (minDur) f.min_duration = Number(minDur);
    if (dayFrom) f.day_from = dayFrom;
    if (dayTo) f.day_to = dayTo;
    if (includeQuarantined) f.include_quarantined = true;
    if (minQuality) f.min_quality = Number(minQuality);
    return f;
  }, [pastDays, stateCode, account, answered, minDur, dayFrom, dayTo, includeQuarantined, minQuality]);

  // Only what's on screen: summary + the selected breakdown + the selected time bucket
  // (the full /stats/all bundle runs ~35 scans and is reserved for reports).
  const load = useCallback(async () => {
    try {
      setErr(null);
      const q = `filters=${encodeURIComponent(JSON.stringify(filters()))}`;
      const limits: Record<string, number> = { day: 400, hour: 336, minute: 240, weekday: 7 };
      const [summary, br, ts] = await Promise.all([
        api(`/stats?${q}`),
        api(`/stats/breakdown/${encodeURIComponent(dim)}?limit=50&${q}`),
        api(`/stats/timeseries?bucket=${bucket}&limit=${limits[bucket]}&${q}`),
      ]);
      setData({ summary, breakdowns: { [dim]: br.rows }, timeseries: { [bucket]: ts.rows } });
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [filters, dim, bucket]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);
  useEffect(() => {
    if (!auto) return;
    const h = setInterval(load, 5000);
    return () => clearInterval(h);
  }, [auto, load]);

  const s = data?.summary;
  const series = (data?.timeseries?.[bucket] ?? []) as any[];
  const rows = (data?.breakdowns?.[dim] ?? []) as any[];
  const exportUrl = (`/api/export/scrubbed.csv?filters=${encodeURIComponent(JSON.stringify(filters()))}`);

  return (
    <div className="space-y-4">
      <Card
        title="Window & filters"
        right={
          <label className="flex items-center gap-2 text-xs text-slate-400">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> auto-refresh 5s
          </label>
        }
      >
        <div className="flex flex-wrap items-end gap-3 text-xs text-slate-400">
          <label className="flex flex-col gap-1">Window
            <select className={inputCls} value={pastDays} onChange={(e) => setPastDays(e.target.value)}>
              <option value="">All time</option><option value="1">Today</option><option value="3">Past 3 days</option>
              <option value="7">Past 7 days</option><option value="30">Past 30 days</option><option value="90">Past 90 days</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">Day from<input type="date" className={inputCls} value={dayFrom} onChange={(e) => setDayFrom(e.target.value)} /></label>
          <label className="flex flex-col gap-1">Day to<input type="date" className={inputCls} value={dayTo} onChange={(e) => setDayTo(e.target.value)} /></label>
          <label className="flex flex-col gap-1">State code<input className={`${inputCls} w-20`} placeholder="TX" value={stateCode} onChange={(e) => setStateCode(e.target.value)} /></label>
          <label className="flex flex-col gap-1">Account<input className={`${inputCls} w-32`} value={account} onChange={(e) => setAccount(e.target.value)} /></label>
          <label className="flex flex-col gap-1">Answered
            <select className={inputCls} value={answered} onChange={(e) => setAnswered(e.target.value)}>
              <option value="">Any</option><option value="true">Yes</option><option value="false">No</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">Min duration (s)<input className={`${inputCls} w-24`} value={minDur} onChange={(e) => setMinDur(e.target.value)} /></label>
          <label className="flex flex-col gap-1">Min quality
            <select className={inputCls} value={minQuality} onChange={(e) => setMinQuality(e.target.value)}>
              <option value="">any</option><option value="50">≥ 50</option><option value="70">≥ 70</option><option value="90">≥ 90</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 pb-2 text-xs text-slate-400">
            <input type="checkbox" checked={includeQuarantined} onChange={(e) => setIncludeQuarantined(e.target.checked)} /> include quarantined
          </label>
          <Btn onClick={load}>Refresh</Btn>
          <Btn kind="ghost" href={exportUrl}>Export scrubbed.csv</Btn>
        </div>
      </Card>
      <Err msg={err} />

      {s && s.total_calls === 0 && (
        <Card><p className="py-6 text-center text-slate-400">No CDRs match. Go to <b>Ingest</b> to upload a file or load sample data.</p></Card>
      )}

      {s && s.total_calls > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            <Stat label="Total calls" value={num(s.total_calls)} sub={`${s.first_day ?? "—"} → ${s.last_day ?? "—"}`} />
            <Stat label="Answered (ASR)" value={pct(s.answered_rate)} sub={`${num(s.answered_calls)} calls`} />
            <Stat label="Call success" value={pct(s.call_success_rate)} sub={`${num(s.successful_calls)} calls`} />
            <Stat label="Transfer rate" value={pct(s.transfer_rate)} sub={s.transfer_rate === null ? "no transfer labels" : `${num(s.transferred_calls)} / ${num(s.transfer_labelled)} labelled`} />
            <Stat label="Unique src / dst" value={`${num(s.unique_src_numbers)} / ${num(s.unique_dst_numbers)}`} />
            <Stat label="Dst valid rate" value={pct(s.dst_valid_rate)} />
            <Stat label="Total duration" value={secs(s.total_duration)} sub={`billed ${secs(s.total_billed_duration)}`} />
            <Stat label="Avg duration" value={secs(s.avg_duration)} />
            <Stat label="ACD (answered)" value={secs(s.acd)} />
            <Stat label="Total cost" value={money(s.total_cost)} sub={`avg ${money(s.avg_cost)}/call`} />
            <Stat label="Cost / minute" value={money(s.cost_per_minute)} />
            <Stat label="Calls / min" value={num(s.calls_per_min, 3)} sub={`${num(s.calls_per_sec, 4)} / sec · span ${num(s.span_hours, 1)} h`} />
            <Stat label="Duration p50 / p90" value={`${secs(s.duration_p50)} / ${secs(s.duration_p90)}`} />
            <Stat label="Duration p95 / p99" value={`${secs(s.duration_p95)} / ${secs(s.duration_p99)}`} sub={`max ${secs(s.max_duration)}`} />
            <Stat label="Cost p50 / p90" value={`${money(s.cost_p50)} / ${money(s.cost_p90)}`} />
            <Stat label="Cost p95 / p99" value={`${money(s.cost_p95)} / ${money(s.cost_p99)}`} sub={`max ${money(s.max_cost)}`} />
            <Stat label="Data quality (avg)" value={`${num(s.avg_quality, 1)}/100`} sub={`clean rows ${num(s.avg_quality_clean, 1)}`} />
            <Stat label="Quarantined" value={num(s.quarantined_calls)} sub="excluded unless toggled" />
            <Stat label="Quality &lt; 70" value={num(s.low_quality_calls)} />
          </div>

          <Card
            title="Time series"
            right={
              <div className="flex gap-1">
                {(["day", "hour", "minute", "weekday"] as const).map((b) => (
                  <button key={b} onClick={() => setBucket(b)} className={`rounded px-2 py-1 text-xs ${bucket === b ? "bg-cyan-600 text-white" : "bg-slate-800 text-slate-300"}`}>{b}</button>
                ))}
              </div>
            }
          >
            <Chart points={series.map((r) => ({
              label: bucket === "weekday" ? WEEKDAYS[Number(r.bucket)] ?? r.bucket : String(r.bucket),
              calls: r.calls, rate: r.answer_rate, rate2: r.success_rate,
            }))} />
            <p className="mt-1 text-xs text-slate-500">Bars: calls · <span className="text-cyan-400">answer rate</span> · <span className="text-amber-400">success rate</span></p>
          </Card>

          <Card
            title="Breakdown"
            right={
              <select className={inputCls} value={dim} onChange={(e) => setDim(e.target.value)}>
                {DIMS.map((d) => <option key={d}>{d}</option>)}
              </select>
            }
          >
            <p className="mb-2 text-xs text-slate-500">
              {dim === "flags" && "Data-quality flags found per row (quarantined rows included)."}
              {dim === "quality_bucket" && "0–24 · 25–49 · 50–74 · 75–99 · 100 buckets."}
              {dim === "quarantined" && "Rows held back from stats by default — still stored and exportable."}
            </p>
            <Table
              max="max-h-[28rem]"
              rows={rows}
              cols={[
                { key: "key", label: dim, render: (r: any) => (dim === "weekday" ? WEEKDAYS[Number(r.key)] ?? r.key : r.key ?? "(none)") },
                { key: "calls", label: "Calls", render: (r: any) => num(r.calls) },
                { key: "answer_rate", label: "Answer", render: (r: any) => pct(r.answer_rate) },
                { key: "success_rate", label: "Success", render: (r: any) => pct(r.success_rate) },
                { key: "transfer_rate", label: "Transfer", render: (r: any) => pct(r.transfer_rate) },
                { key: "avg_duration", label: "Avg dur", render: (r: any) => secs(r.avg_duration) },
                { key: "total_duration", label: "Total dur", render: (r: any) => secs(r.total_duration) },
                { key: "total_cost", label: "Cost", render: (r: any) => money(r.total_cost) },
              ]}
            />
          </Card>
        </>
      )}
    </div>
  );
}
