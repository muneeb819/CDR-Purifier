"use client";

import { useRef, useState } from "react";
import { api, getApiKey } from "@/lib/client";
import { Btn, Card, Err, Stat, Table, inputCls } from "./ui";

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function Ingest() {
  const [text, setText] = useState("");
  const [persist, setPersist] = useState(true);
  const [dropInvalid, setDropInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [apiKey, setKey] = useState(getApiKey);
  const fileRef = useRef<HTMLInputElement>(null);

  const run = async (fn: () => Promise<any>) => {
    setBusy(true);
    setErr(null);
    try {
      setRes(await fn());
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };

  const submitText = () =>
    run(() => api(`/scrub?persist=${persist}&drop_invalid=${dropInvalid}`, { method: "POST", body: JSON.stringify({ text, persist, drop_invalid: dropInvalid }) }));

  const submitFile = () =>
    run(async () => {
      const f = fileRef.current?.files?.[0];
      if (!f) throw new Error("Choose a file first");
      const fd = new FormData();
      fd.append("file", f);
      fd.append("persist", String(persist));
      fd.append("drop_invalid", String(dropInvalid));
      return api("/ingest/file", { method: "POST", body: fd });
    });

  const sample = () => run(() => api("/sample?count=1500&days=7", { method: "POST" }));

  const clear = async (source?: string) => {
    if (!confirm(source ? `Delete all '${source}' CDRs?` : "Delete ALL stored CDRs?")) return;
    run(() => api(`/data${source ? `?source=${source}` : ""}`, { method: "DELETE" }));
  };

  const stats = res?.stats;
  return (
    <div className="space-y-4">
      <Card title="Scrub & ingest">
        <p className="mb-3 text-sm text-slate-400">
          Upload CSV / JSON / JSONL, or paste text. Numbers are normalised to 10-digit NANP, validated, enriched with
          area code / state / type, de-duplicated (callid, else row hash), and every original field is kept.
        </p>
        <textarea
          className={`${inputCls} h-40 w-full font-mono text-xs`}
          placeholder={'date,duration,src,dst,account_id\n2026-11-12 10:01:02,45,(212) 555-0101,+1 (713) 555-0199,acct-1'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-slate-300">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={persist} onChange={(e) => setPersist(e.target.checked)} /> Persist to database</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={dropInvalid} onChange={(e) => setDropInvalid(e.target.checked)} /> Drop invalid numbers</label>
          <Btn onClick={submitText} disabled={busy || !text.trim()}>{persist ? "Scrub + ingest text" : "Scrub preview"}</Btn>
          <input ref={fileRef} type="file" accept=".csv,.json,.jsonl,.ndjson,.txt,.tsv" className="text-xs" />
          <Btn onClick={submitFile} disabled={busy}>Upload file</Btn>
        </div>
      </Card>

      <Card title="Sample data & maintenance">
        <div className="flex flex-wrap items-center gap-3">
          <Btn kind="ghost" onClick={sample} disabled={busy}>Load 1,500 sample CDRs (7 days, with dupes + junk)</Btn>
          <Btn kind="ghost" onClick={() => clear("sample")} disabled={busy}>Remove sample data</Btn>
          <Btn kind="danger" onClick={() => clear()} disabled={busy}>Delete all CDRs</Btn>
        </div>
        <div className="mt-4 flex items-center gap-2 text-xs text-slate-400">
          API key (only if CDR_API_KEY is set on the server):
          <input className={`${inputCls} w-56`} type="password" value={apiKey} onChange={(e) => { setKey(e.target.value); localStorage.setItem("cdr_api_key", e.target.value); }} />
        </div>
      </Card>

      <Err msg={err} />
      {res && (
        <Card title="Result">
          {res.deleted !== undefined && <p className="text-sm text-slate-300">Deleted {res.deleted} records.</p>}
          {stats && (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
              <Stat label="Received" value={stats.received} />
              <Stat label="Scrubbed" value={stats.scrubbed} />
              <Stat label="Inserted" value={res.persisted ? res.inserted : "—"} />
              <Stat label="Dupes removed" value={stats.duplicates_removed + (res.duplicates_in_db ?? 0)} sub="in batch + already stored" />
              <Stat label="Invalid dropped" value={stats.invalid_dropped} />
              <Stat label="Scrubbed out" value={stats.scrubbed_out} sub="unmappable rows" />
              <Stat label="Quarantined" value={stats.quarantined} sub="low quality, kept" />
            </div>
          )}
          {res.reconciliation && (
            <p className={`mt-3 font-mono text-xs ${res.reconciliation.balanced ? "text-emerald-400" : "text-rose-400"}`}>
              reconciliation: {res.reconciliation.balanced ? "ok" : "MISMATCH"} — input {res.reconciliation.input} = unmapped{" "}
              {res.reconciliation.unmapped} + invalid {res.reconciliation.invalid} + in-batch dupes{" "}
              {res.reconciliation.in_batch_duplicates} + kept {res.reconciliation.kept}; already stored{" "}
              {res.reconciliation.already_stored}; inserted {res.reconciliation.inserted}
            </p>
          )}
          {res.records && (
            <div className="mt-4">
              <Table
                max="max-h-80"
                rows={res.records.slice(0, 200)}
                cols={[
                  { key: "ts", label: "Time" },
                  { key: "srcNumber", label: "Src" },
                  { key: "dstNumber", label: "Dst" },
                  { key: "areaCode", label: "Area" },
                  { key: "stateCode", label: "St" },
                  { key: "numberType", label: "Type" },
                  { key: "valid", label: "Valid", render: (r: any) => (r.valid ? "✓" : "✗") },
                  { key: "duration", label: "Dur" },
                  { key: "answered", label: "Ans", render: (r: any) => (r.answered ? "✓" : "—") },
                  { key: "success", label: "OK", render: (r: any) => (r.success ? "✓" : "—") },
                ]}
              />
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
