"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, num, pct } from "@/lib/client";
import { Btn, Card, Err, Stat, Table, inputCls } from "./ui";

type ListCount = { list: string; numbers: number; last_added: string };
type FileRow = { file: string; bytes: number; created_at: string };
type ScrubRes = {
  total: number; kept: number; removed: number; removed_by_reason: Record<string, number>;
  expected_answers_in_kept: number; expected_contacts_in_kept: number; history_size: number;
  files: { kept: string; removed: string };
};

const REASONS: Record<string, string> = {
  suppressed: "On a DNC / litigator list",
  invalid_number: "Invalid number",
  duplicate_in_file: "Duplicate in file",
  bad_number: "Test, N11 or premium number",
  no_phone_number: "No phone number",
};

export default function Compliance() {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lists, setLists] = useState<ListCount[]>([]);
  const [files, setFiles] = useState<FileRow[]>([]);
  const [res, setRes] = useState<ScrubRes | null>(null);
  const [minP, setMinP] = useState("");
  const [listId, setListId] = useState("");
  const [dropBad, setDropBad] = useState(true);
  const [supList, setSupList] = useState("internal");
  const [supMsg, setSupMsg] = useState<string | null>(null);
  const [lookup, setLookup] = useState("");
  const [lookupRes, setLookupRes] = useState<string | null>(null);
  const leadFile = useRef<HTMLInputElement>(null);
  const supFile = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([api("/suppression"), api("/lists")]);
      setLists(a.lists);
      setFiles(b.files);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const guard = async (fn: () => Promise<void>) => {
    setErr(null);
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const scrubList = () => guard(async () => {
    const f = leadFile.current?.files?.[0];
    if (!f) throw new Error("Choose a lead file first");
    const fd = new FormData();
    fd.append("file", f);
    if (minP) fd.append("min_p_answer", String(Number(minP) / 100));
    if (listId) fd.append("list_id", listId);
    fd.append("drop_quarantined", String(dropBad));
    setRes(await api("/lists/scrub", { method: "POST", body: fd }));
  });

  const uploadSup = () => guard(async () => {
    const f = supFile.current?.files?.[0];
    if (!f) throw new Error("Choose a file of numbers first");
    const fd = new FormData();
    fd.append("file", f);
    fd.append("list", supList);
    const r = await api("/suppression", { method: "POST", body: fd });
    setSupMsg(`${num(r.added)} new numbers added to ${r.list} (${num(r.already_on_list)} were already on it, ${num(r.skipped_lines)} lines skipped).`);
  });

  const doLookup = () => guard(async () => {
    const r = await api(`/suppression?phone=${encodeURIComponent(lookup)}`);
    setLookupRes(r.lists.length ? `${r.phone} is on: ${r.lists.join(", ")}. Do not dial.` : `${r.phone} is not on any suppression list.`);
  });

  const dl = (f: string) => `/api/lists/download/${encodeURIComponent(f)}`;

  return (
    <div className="space-y-4">
      <Err msg={err} />
      <Card title="Scrub a lead list before dialing">
        <p className="mb-3 text-sm text-slate-400">
          Upload a lead CSV. Numbers are cleaned to 10 digits, checked against every suppression list, scored from your call history,
          and split into a <b>kept</b> file ready for the Vicidial list loader and a <b>removed</b> file that says why each lead was dropped.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <input ref={leadFile} type="file" accept=".csv,.txt,.tsv,.json,.jsonl" className="text-sm text-slate-300" />
          <label className="text-xs text-slate-400">
            Min predicted answer %
            <input className={`${inputCls} mt-1 block w-28`} type="number" min={0} max={100} step={0.5} placeholder="keep all" value={minP} onChange={(e) => setMinP(e.target.value)} />
          </label>
          <label className="text-xs text-slate-400">
            Vicidial list_id
            <input className={`${inputCls} mt-1 block w-28`} placeholder="optional" value={listId} onChange={(e) => setListId(e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-400">
            <input type="checkbox" checked={dropBad} onChange={(e) => setDropBad(e.target.checked)} />
            Drop test / N11 / premium numbers
          </label>
          <Btn onClick={scrubList} disabled={busy}>{busy ? "Working…" : "Scrub list"}</Btn>
        </div>
        {res && (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <Stat label="Leads in file" value={num(res.total)} />
              <Stat label="Kept" value={num(res.kept)} sub={pct(res.total ? res.kept / res.total : null)} />
              <Stat label="Removed" value={num(res.removed)} />
              <Stat label="Expected answers" value={num(res.expected_answers_in_kept, 1)} sub="in kept leads" />
              <Stat label="Expected contacts" value={num(res.expected_contacts_in_kept, 1)} sub={`history: ${num(res.history_size)} calls`} />
            </div>
            {res.removed > 0 && (
              <ul className="text-sm text-slate-300">
                {Object.entries(res.removed_by_reason).map(([k, v]) => (
                  <li key={k}>{REASONS[k] ?? k.replace(/_/g, " ")}: <b>{num(v)}</b></li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <Btn href={dl(res.files.kept)}>Download kept leads</Btn>
              <Btn kind="ghost" href={dl(res.files.removed)}>Download removed leads</Btn>
            </div>
          </div>
        )}
      </Card>

      <Card title="Suppression lists (DNC, litigator)">
        <p className="mb-3 text-sm text-slate-400">
          Numbers here are never kept in a scrubbed list and are marked not submittable in predictions. Calls dispositioned DNC are added to
          <b> internal</b> automatically. Files can be plain numbers, CSV, or the FTC &quot;area code, number&quot; download format.
        </p>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <input ref={supFile} type="file" accept=".csv,.txt" className="text-sm text-slate-300" />
          <select className={inputCls} value={supList} onChange={(e) => setSupList(e.target.value)}>
            <option value="internal">internal DNC</option>
            <option value="federal">federal DNC registry</option>
            <option value="state">state DNC</option>
            <option value="litigator">litigator</option>
          </select>
          <Btn onClick={uploadSup} disabled={busy}>Add numbers</Btn>
        </div>
        {supMsg && <p className="mb-3 text-sm text-emerald-300">{supMsg}</p>}
        <Table<ListCount>
          rows={lists}
          empty="No suppression lists yet"
          cols={[
            { key: "list", label: "List", align: "left" },
            { key: "numbers", label: "Numbers", render: (r) => num(r.numbers) },
            { key: "last_added", label: "Last updated", render: (r) => new Date(r.last_added).toLocaleString() },
          ]}
        />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <input className={inputCls} placeholder="check a number" value={lookup} onChange={(e) => setLookup(e.target.value)} />
          <Btn kind="ghost" onClick={doLookup} disabled={busy || !lookup}>Check</Btn>
          {lookupRes && <span className="text-sm text-slate-300">{lookupRes}</span>}
        </div>
      </Card>

      <Card title="Previous list files">
        <Table<FileRow>
          rows={files}
          empty="No scrubbed lists yet"
          cols={[
            { key: "file", label: "File", align: "left", render: (r) => <a className="text-cyan-400 hover:underline" href={dl(r.file)}>{r.file}</a> },
            { key: "bytes", label: "Size", render: (r) => `${num(r.bytes / 1024, 1)} KB` },
            { key: "created_at", label: "Created", render: (r) => new Date(r.created_at).toLocaleString() },
          ]}
        />
      </Card>
    </div>
  );
}
