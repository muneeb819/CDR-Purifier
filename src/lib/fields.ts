// Field alias table: canonical target -> accepted source column names (normalized:
// lower-case, non-alphanumerics collapsed to "_"). Order = priority. Edit to add yours.
export const FIELD_ALIASES: Record<string, string[]> = {
  callid: [
    "callid", "call_id", "uniqueid", "unique_id", "uuid", "call_uuid", "linkedid", "sip_call_id",
    "cdr_id", "record_id", "vicidial_id", "lead_call_id",
  ],
  ts: [
    "ts", "date", "timestamp", "time", "start_time", "starttime", "start", "calldate", "call_date",
    "call_time", "datetime", "date_time", "start_epoch", "answer_time", "created_at", "connect_time",
    "event_time", "setup_time",
  ],
  duration: [
    "billsec", "talk_time", "talk_sec", "talktime", "talk_seconds", "length_in_sec", "call_length",
    "duration", "seconds", "secs", "call_duration", "duration_sec", "duration_seconds", "length",
    "elapsed", "connected_duration",
  ],
  billed_duration: [
    "account_billed_duration", "billed_duration", "billable_duration", "billed_seconds", "billed_sec",
    "billable_seconds", "billed_time",
  ],
  dst_number: [
    "dst_number", "dst", "destination", "called_number", "called", "to", "to_number", "dnis",
    "b_number", "bnumber", "callee", "phone_number", "phone", "dialed", "dialed_number", "destination_number",
    "called_party", "cld", "number_dialed", "dst_num",
  ],
  src_number: [
    "src_number", "src", "source_number", "caller", "caller_id", "callerid", "from", "from_number", "ani",
    "cli", "a_number", "anumber", "calling_number", "caller_number", "calling_party", "cld_src", "src_num",
    "clid",
  ],
  billed_number: ["billed_number", "billing_number", "bill_number", "billed_to", "account_number", "did"],
  account: [
    "account_id", "account", "customer_id", "customer", "acct", "acct_id", "accountcode", "account_code",
    "client", "client_id",
  ],
  campaign: ["campaign_id", "campaign", "campaign_name", "group_id", "campaign_group"],
  agent: ["user", "agent", "agent_id", "agent_user", "username", "user_id", "agent_name"],
  list_id: ["list_id", "list", "lead_list", "list_name"],
  lead_id: ["lead_id", "vendor_lead_code", "lead"],
  src_ip: [
    "src_ip", "remote_ip", "source_ip", "ip", "ip_address", "client_ip", "caller_ip", "from_ip", "peer_ip",
    "sip_ip",
  ],
  jurisdiction: [
    "account_jurisdiction", "jurisdiction", "call_type", "calltype", "type_of_call", "route_type",
  ],
  rate: ["account_rate", "rate", "rate_per_min", "price_per_min", "per_minute_rate"],
  cost: [
    "account_cost", "cost", "price", "amount", "charge", "billed_amount", "total_cost", "billing_cost",
  ],
  disposition: ["disposition", "call_disposition", "dispo", "call_status", "status", "result", "call_result", "hangup_cause", "hangup_reason", "sip_status", "sip_code", "q850"],
  answered: ["answered", "is_answered", "was_answered", "connected"],
  direction: ["direction", "call_direction", "dir"],
  source: ["source", "cdr_source", "origin", "trunk", "carrier", "channel"],
  transferred: [
    "transferred", "transfer", "transfer_status", "is_transferred", "blind_transfer", "attended_transfer",
    "xfer", "xferred", "transfer_flag", "was_transferred", "call_transferred",
  ],
  src_state: ["src_state", "caller_state", "ani_state", "from_state"],
  // --- routing / quality extensions (per-trunk reporting) ---
  trunk: [
    "trunk", "trunk_group", "trunkname", "route", "route_id", "routing", "carrier", "carrier_id", "gateway",
    "peer", "peer_name", "interconnect", "provider", "vendor", "nip", "nap", "server_group",
  ],
  pdd: [
    "pdd", "post_dial_delay", "pdd_ms", "pdd_sec", "wait_time", "ring_time", "setup_delay", "setup_time",
    "delay", "time_to_ring", "ttr", "dial_delay",
  ],
  mos: ["mos", "mos_score", "voice_quality_mos", "mean_opinion_score"],
  jitter: ["jitter", "jitter_ms", "ip_jitter", "media_jitter"],
  latency: ["latency", "latency_ms", "one_way_latency", "owd", "round_trip_time", "rtt", "delay_ms"],
  packet_loss: ["packet_loss", "packet_loss_pct", "loss", "loss_pct", "ip_loss", "media_loss"],
  sip_code: [
    "sip_code", "sip_status_code", "sip_response", "response_code", "hangup_code", "disconnect_code",
    "cause_code", "q850", "q850_cause", "reason_code",
  ],
};

export const CANONICAL_FIELDS = Object.keys(FIELD_ALIASES);

export function normKey(k: string): string {
  return k
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

export type FieldMapResult = {
  values: Record<string, unknown>;
  used: Record<string, string>; // canonical -> original key
};

/** Map a raw record's keys onto canonical fields using FIELD_ALIASES. */
export function mapFields(row: Record<string, unknown>): FieldMapResult {
  const byNorm = new Map<string, string>();
  for (const k of Object.keys(row)) {
    const n = normKey(k);
    if (!byNorm.has(n) && !isEmpty(row[k])) byNorm.set(n, k);
  }
  const values: Record<string, unknown> = {};
  const used: Record<string, string> = {};
  for (const [canon, aliases] of Object.entries(FIELD_ALIASES)) {
    for (const a of aliases) {
      const orig = byNorm.get(a);
      if (orig !== undefined) {
        values[canon] = row[orig];
        used[canon] = orig;
        break;
      }
    }
  }
  return { values, used };
}
