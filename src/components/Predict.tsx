"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { Btn, Card, Err, Stat, Table, inputCls } from "./ui";
import Papa from "papaparse";

/* eslint-disable @typescript-eslint/no-explicit-any */

const p = (v: any) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(1)}%`);

export default function Predict() {
  const [text, setText] = useState("");
  const [res, setRes] = useState<any>(null);
  const [model, setModel] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api("/predict/model").then(setModel).catch((e) => setErr(e.message));
  }, []);

  const run = async (body: string) => {
    setBusy(true);
    setErr(null);
    try {
      setRes(await api("/predict/before-submit", { method: "POST", body: JSON.stringify({ text: body }) }));
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };

  const fromFile = async () => {
    const f = fileRef.current?.files?.[0];
    if (!f) return setErr("Choose a file first");
    run(await f.text());
  };

  const download = () => {
    const rows = res.predictions.map(({ transfer_reason: _t, ...r }: any) => {
      void _t;
      return r;
    });
    const url = URL.createObjectURL(new Blob([Papa.unparse(rows)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "predictions.csv";
    a.click();
  };

  const b = res?.batch;
  return (
    <div className="space-y-4">
      <Card title="Predict before API submission">
        <p className="mb-3 text-sm text-slate-400">
          Paste or upload the batch you are about to submit. Each number gets <code>p_answer</code>,{" "}
          <code>p_call_success</code>, <code>p_transfer</code> (only when transfer-labelled history exists), and an
          <code> api_submittable</code> check — using pre-call features only, trained on your stored CDR history.
        </p>
        <textarea className={`${inputCls} h-32 w-full font-mono text-xs`} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={"dst,account_id\n(713) 555-0142,acct-1001\n2125550199,acct-1002"} />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Btn onClick={() => run(text)} disabled={busy || !text.trim()}>Predict pasted</Btn>
          <input ref={fileRef} type="file" accept=".csv,.json,.jsonl,.txt" className="text-xs text-slate-300" />
          <Btn kind="ghost" onClick={fromFile} disabled={busy}>Predict file</Btn>
          {res && <Btn kind="ghost" onClick={download}>Download predictions.csv</Btn>}
        </div>
      </Card>
      <Err msg={err} />

      {b && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            <Stat label="Records" value={b.total} />
            <Stat label="API submittable" value={p(b.api_submittable_rate)} sub={`${b.api_submittable_count} numbers`} />
            <Stat label="Predicted answer rate" value={p(b.predicted_answer_rate)} sub={`≈ ${b.predicted_answer_count} answered`} />
            <Stat label="Predicted call success" value={p(b.predicted_call_success_rate)} sub={`≈ ${b.predicted_success_count} successes`} />
            <Stat label="Predicted transfer" value={p(b.predicted_transfer_rate)} sub={b.predicted_transfer_rate === null ? "no transfer-labelled history" : `≈ ${b.predicted_transfer_count}`} />
            <Stat label="Mean confidence" value={p(b.mean_confidence)} sub={`history ${b.history_size} CDRs`} />
          </div>
          {b.transfer_reason && <p className="text-xs text-amber-400">{b.transfer_reason}</p>}
          <Card title={`Per-number predictions (${res.predictions.length})`}>
            <Table
              max="max-h-[30rem]"
              rows={res.predictions.slice(0, 1000)}
              cols={[
                { key: "dst_number", label: "Number" },
                { key: "api_submittable", label: "Submittable", render: (r: any) => (r.api_submittable ? "✓" : "✗") },
                { key: "p_answer", label: "P(answer)", render: (r: any) => p(r.p_answer) },
                { key: "p_call_success", label: "P(success)", render: (r: any) => p(r.p_call_success) },
                { key: "p_transfer", label: "P(transfer)", render: (r: any) => p(r.p_transfer) },
                { key: "confidence", label: "Conf", render: (r: any) => p(r.confidence) },
                { key: "based_on_history_n", label: "Hist n" },
                { key: "level_used", label: "Level" },
                { key: "area_code", label: "Area" },
                { key: "state", label: "State" },
                { key: "number_type", label: "Type" },
              ]}
            />
          </Card>
        </>
      )}

      {model && (
        <Card title="Model">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Training size" value={model.training_size} />
            <Stat label="Prior answer" value={p(model.priors.p_answer)} />
            <Stat label="Prior success" value={p(model.priors.p_call_success)} />
            <Stat label="Prior transfer" value={p(model.priors.p_transfer)} sub={model.transfer_note ?? `${model.transfer_labelled} labelled`} />
            <Stat label="Known groups" value={`${model.known_groups?.numbers ?? 0} nums`} sub={`${model.known_groups?.area_codes ?? 0} area · ${model.known_groups?.states ?? 0} st · ${model.known_groups?.accounts ?? 0} acct`} />
          </div>
          <p className="mt-3 font-mono text-xs text-slate-500">{model.formula} · α={model.alpha} · {model.hierarchy.join(" → ")}</p>
        </Card>
      )}
    </div>
  );
}
