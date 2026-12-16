"use client";

import { useState } from "react";
import { Btn, Field, go, inputCls, Modal, Select, Toggle, useAction, useApi, v1 } from "../kit";

export type Profile = { id: string; name: string; description: string | null; template: string; version: number; config: Record<string, any>; updatedAt: string; createdAt: string };
export type Project = { id: string; name: string; description: string | null; profile_id: string | null; profile_name: string | null; leads: number; eligible: number; archived: boolean; lead_source: string | null; campaign_id: string | null; default_country: string | null; created_at: string };

export const useProfiles = () => useApi<Profile[]>("/profiles");
export const useProjects = () => useApi<Project[]>("/projects");

export function ReprocessModal({ open, onClose, leadIds }: { open: boolean; onClose: () => void; leadIds: string[] }) {
  const { data: profiles } = useProfiles();
  const [profileId, setProfileId] = useState("");
  const { run, busy } = useAction();
  const submit = async () => {
    const r = await run(() => v1<{ jobId: string; queued: number }>("/leads/reprocess", { method: "POST", json: { leadIds, profileId } }), (r) => `Job created, ${r.queued} lead(s) queued`);
    if (r) {
      onClose();
      go(`jobs/${r.jobId}`);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={`Re-evaluate ${leadIds.length} lead(s)`}
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={!profileId || busy} onClick={submit}>Create job</Btn></>}>
      <p className="mb-4 text-sm text-slate-400">A new job runs every selected lead through the chosen profile again. Earlier assessments and decisions stay in the history.</p>
      <Field label="Processing profile">
        <Select value={profileId} onChange={setProfileId} placeholder="Choose a profile…" options={(profiles ?? []).map((p) => ({ value: p.id, label: `${p.name} (v${p.version})` }))} />
      </Field>
    </Modal>
  );
}

export function ExportModal({ open, onClose, leadIds, jobId, projectId }: { open: boolean; onClose: () => void; leadIds?: string[]; jobId?: string; projectId?: string }) {
  const { data: integrations } = useApi<{ id: string; name: string; kind: string; enabled: boolean }[]>(open ? "/integrations" : null, [open]);
  const [destination, setDestination] = useState("csv");
  const [integrationId, setIntegrationId] = useState("");
  const [listId, setListId] = useState("");
  const [includeConditional, setIncl] = useState(false);
  const [allowReexport, setRe] = useState(false);
  const [testMode, setTest] = useState(false);
  const { run, busy } = useAction();
  const vici = (integrations ?? []).filter((i) => i.kind === "vicidial" && i.enabled);
  const submit = async () => {
    const r = await run(() => v1("/exports", { method: "POST", json: { destination, integrationId: destination === "vicidial" ? integrationId : null, listId: listId || undefined, leadIds, jobId, projectId, includeConditional, allowReexport, testMode } }), "Export requested; it waits for approval");
    if (r) {
      onClose();
      go("exports");
    }
  };
  const scope = leadIds ? `${leadIds.length} selected lead(s)` : jobId ? "this job's leads" : projectId ? "this project's leads" : "all eligible leads";
  return (
    <Modal open={open} onClose={onClose} title="Request an export"
      footer={<><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn disabled={busy || (destination === "vicidial" && !integrationId)} onClick={submit}>Request export</Btn></>}>
      <div className="space-y-4">
        <p className="text-sm text-slate-400">Scope: <span className="text-slate-200">{scope}</span>. Only leads eligible under policy are exported; every record is re-checked against suppression and freshness when the export runs. An approver must release it.</p>
        <Field label="Destination">
          <Select value={destination} onChange={setDestination} options={[{ value: "csv", label: "CSV file (VICIdial list loader format)" }, { value: "vicidial", label: "VICIdial direct (non_agent_api add_lead)" }]} />
        </Field>
        {destination === "vicidial" && (
          <Field label="VICIdial integration" hint={vici.length ? undefined : "Add a VICIdial integration under Integrations & API first."}>
            <Select value={integrationId} onChange={setIntegrationId} placeholder="Choose…" options={vici.map((i) => ({ value: i.id, label: i.name }))} />
          </Field>
        )}
        <Field label="VICIdial list ID (optional)"><input className={inputCls} value={listId} onChange={(e) => setListId(e.target.value)} placeholder="e.g. 1001" /></Field>
        <div className="space-y-2">
          <Toggle checked={includeConditional} onChange={setIncl} label="Include conditionally eligible leads (if the profile allows it)" />
          <Toggle checked={allowReexport} onChange={setRe} label="Allow re-export of leads already sent to this destination" />
          <Toggle checked={testMode} onChange={setTest} label="Test mode (allows leads checked with the test fixture provider)" />
        </div>
      </div>
    </Modal>
  );
}
