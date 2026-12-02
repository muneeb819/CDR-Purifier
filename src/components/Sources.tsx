"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Btn, Card, Err, inputCls } from "./ui";

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function Sources() {
  const [kinds, setKinds] = useState<Record<string, any>>({});
  const [list, setList] = useState<any[]>([]);
  const [kind, setKind] = useState("folder");
  const [name, setName] = useState("inbox");
  const [config, setConfig] = useState('{"path":"data/inbox"}');
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [k, s] = await Promise.all([api("/sources/kinds"), api("/sources")]);
      setKinds(k.kinds);
      setList(s.sources);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const h = setInterval(load, 4000);
    return () => clearInterval(h);
  }, [load]);

  const pick = (k: string) => {
    setKind(k);
    setName(k.replace(/[^a-z0-9]/gi, "_"));
    const c: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(kinds[k]?.config ?? {})) {
      if (key === "headers") continue;
      const s = String(v);
      c[key] = /^\d+/.test(s) && key !== "path" ? Number(s.split(" ")[0]) : s;
    }
    setConfig(JSON.stringify(c));
  };

  const start = async (n = name, k = kind, cfg: unknown = null) => {
    try {
      setErr(null);
      await api(`/sources/${encodeURIComponent(n)}/start`, {
        method: "POST",
        body: JSON.stringify({ kind: k, config: cfg ?? JSON.parse(config || "{}") }),
      });
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const stop = async (n: string) => {
    await api(`/sources/${encodeURIComponent(n)}/stop`, { method: "POST" });
    load();
  };

  return (
    <div className="space-y-4">
      <Card title="Start a real-time source">
        <div className="flex flex-wrap items-end gap-3 text-xs text-slate-400">
          <label className="flex flex-col gap-1">Kind
            <select className={inputCls} value={kind} onChange={(e) => pick(e.target.value)}>
              {Object.keys(kinds).map((k) => <option key={k}>{k}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">Name<input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="flex min-w-72 flex-1 flex-col gap-1">Config (JSON)<input className={`${inputCls} font-mono`} value={config} onChange={(e) => setConfig(e.target.value)} /></label>
          <Btn onClick={() => start()} disabled={!kinds[kind]?.live}>Start</Btn>
        </div>
        <p className="mt-3 text-sm text-slate-400">{kinds[kind]?.description}</p>
        {kinds[kind] && !kinds[kind].live && <p className="mt-1 text-xs text-amber-400">This kind is push-only / informational — nothing to start.</p>}
      </Card>
      <Err msg={err} />
      <Card title="Sources">
        {list.length === 0 && <p className="py-4 text-center text-sm text-slate-500">No sources configured.</p>}
        <div className="space-y-2">
          {list.map((s) => (
            <div key={s.name} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-sm">
              <div>
                <div className="font-medium text-slate-100">
                  <span className={s.running ? "text-emerald-400" : "text-slate-500"}>●</span> {s.name}{" "}
                  <span className="text-xs text-slate-500">({s.kind})</span>
                </div>
                <div className="font-mono text-xs text-slate-500">{JSON.stringify(s.config)}</div>
                {s.last_error && <div className="text-xs text-rose-400">last error: {s.last_error}</div>}
              </div>
              <div className="flex items-center gap-4 text-xs text-slate-400">
                <span>recv {s.received}</span><span>new {s.inserted}</span><span>dup {s.duplicates}</span><span>err {s.errors}</span>
                {s.running ? <Btn kind="ghost" onClick={() => stop(s.name)}>Stop</Btn> : <Btn kind="ghost" onClick={() => start(s.name, s.kind, s.config)}>Start</Btn>}
              </div>
            </div>
          ))}
        </div>
      </Card>
      <Card title="Push endpoints (always on)">
        <ul className="space-y-1 font-mono text-xs text-slate-300">
          <li>POST /api/ingest/webhook — JSON / JSONL / CSV / text</li>
          <li>POST /api/ingest/records · /api/ingest/text · /api/ingest/file (multipart)</li>
          <li>GET /api/realtime/stream — SSE out</li>
          <li>/browser_source.js — paste into a browser tab to push CDRs</li>
        </ul>
        <p className="mt-2 text-xs text-slate-500">
          Note: a raw WebSocket <i>server</i> at /ws isn&apos;t possible inside Next.js route handlers. Use the outbound
          <b> websocket</b> source, <b>tcp</b>, or the webhook instead.
        </p>
      </Card>
    </div>
  );
}
