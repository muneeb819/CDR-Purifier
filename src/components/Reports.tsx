"use client";

import { useCallback, useEffect, useState } from "react";
import { api, withKey } from "@/lib/client";
import { Btn, Card, Err, Table, inputCls } from "./ui";

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function Reports() {
  const [list, setList] = useState<any[]>([]);
  const [fmts, setFmts] = useState<string[]>(["html", "md", "csv", "json"]);
  const [pastDays, setPastDays] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList((await api("/reports")).reports);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api("/reports/run", {
        method: "POST",
        body: JSON.stringify({ fmt: fmts, filters: pastDays ? { past_days: Number(pastDays) } : {} }),
      });
      await load();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };

  return (
    <div className="space-y-4">
      <Card title="Generate report">
        <div className="flex flex-wrap items-center gap-4 text-sm text-slate-300">
          {["html", "md", "csv", "json"].map((f) => (
            <label key={f} className="flex items-center gap-1.5">
              <input type="checkbox" checked={fmts.includes(f)} onChange={(e) => setFmts(e.target.checked ? [...fmts, f] : fmts.filter((x) => x !== f))} />
              {f.toUpperCase()}
            </label>
          ))}
          <select className={inputCls} value={pastDays} onChange={(e) => setPastDays(e.target.value)}>
            <option value="">All time</option><option value="1">Today</option><option value="7">Past 7 days</option><option value="30">Past 30 days</option>
          </select>
          <Btn onClick={run} disabled={busy || !fmts.length}>{busy ? "Generating…" : "Generate"}</Btn>
        </div>
        <p className="mt-2 text-xs text-slate-500">Reports contain every summary KPI and every breakdown dimension. Files are written to data/reports.</p>
      </Card>
      <Err msg={err} />
      <Card title="Generated reports">
        <Table
          rows={list}
          empty="No reports yet"
          cols={[
            { key: "file", label: "File", render: (r: any) => <a className="text-cyan-400 hover:underline" target="_blank" href={withKey(`/api/reports/download/${r.file}`)}>{r.file}</a> },
            { key: "bytes", label: "Size", render: (r: any) => `${(r.bytes / 1024).toFixed(1)} KB` },
            { key: "created_at", label: "Created", render: (r: any) => new Date(r.created_at).toLocaleString() },
          ]}
        />
      </Card>
    </div>
  );
}
