"use client";

import { useEffect, useRef, useState } from "react";
import { api, num, pct, withKey } from "@/lib/client";
import { Card, Stat, Table } from "./ui";

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function Realtime() {
  const [events, setEvents] = useState<any[]>([]);
  const [connected, setConnected] = useState(false);
  const [rt, setRt] = useState<any>(null);
  const count = useRef(0);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    let alive = true;
    api("/realtime/recent?n=30").then((r) => alive && setEvents(r.records ?? [])).catch(() => {});
    const es = new EventSource(withKey("/api/realtime/stream"));
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (m) => {
      try {
        const e = JSON.parse(m.data);
        if (e.type === "cdr") {
          count.current++;
          setTotal(count.current);
          setEvents((prev) => [e.record, ...prev].slice(0, 100));
        }
      } catch {
        /* ignore */
      }
    };
    const poll = async () => {
      try {
        const s = await api("/realtime/stats");
        if (alive) setRt(s);
      } catch {
        /* ignore */
      }
    };
    poll();
    const h = setInterval(poll, 5000);
    return () => {
      alive = false;
      es.close();
      clearInterval(h);
    };
  }, []);

  const lh = rt?.last_hour;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Stream" value={<span className={connected ? "text-emerald-400" : "text-rose-400"}>{connected ? "● live" : "○ offline"}</span>} sub="SSE /api/realtime/stream" />
        <Stat label="Events this session" value={num(total)} />
        <Stat label="Last hour calls" value={num(lh?.total_calls)} sub={`ASR ${pct(lh?.answered_rate)}`} />
        <Stat label="Ingested last minute" value={num(rt?.rate?.ingested_last_minute)} sub={`${num(rt?.rate?.ingested_last_hour)} last hour`} />
        <Stat label="Calls / min (24h)" value={num(rt?.rate?.calls_per_min, 3)} />
      </div>
      <Card title="Live CDR feed">
        <Table
          max="max-h-[34rem]"
          empty="Waiting for CDRs… push to /api/ingest/webhook, start a source, or load sample data."
          rows={events}
          cols={[
            { key: "ts", label: "Time", render: (r: any) => (r.ts ? new Date(r.ts).toISOString().replace("T", " ").slice(0, 19) : "—") },
            { key: "source", label: "Source" },
            { key: "dstNumber", label: "Dst" },
            { key: "stateCode", label: "State" },
            { key: "duration", label: "Dur" },
            { key: "disposition", label: "Disposition" },
            { key: "answered", label: "Answered", render: (r: any) => (r.answered ? "✓" : "—") },
            { key: "success", label: "Success", render: (r: any) => (r.success ? "✓" : "—") },
            { key: "transferred", label: "Xfer", render: (r: any) => (r.transferred === null || r.transferred === undefined ? "n/a" : r.transferred ? "✓" : "—") },
          ]}
        />
      </Card>
    </div>
  );
}
