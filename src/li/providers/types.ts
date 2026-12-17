import type { CheckCategory, CheckResult, EnrichmentCapability } from "../compliance";

export type Capabilities = {
  checks: CheckCategory[];
  enrichment: EnrichmentCapability[];
  countries: string[];
  methods: string[];
  maxBatch: number;
  ratePerMin: number;
  auth: string;
  timeoutMs: number;
  fields: string[];
  freshness: string;
  costModel: string;
  errorMap: Record<string, string>;
  docs: string[];
  /** contract verified against current official documentation */
  verified: Partial<Record<CheckCategory | EnrichmentCapability, boolean>>;
  /** checks this adapter considers equivalent in strength for fallback */
  strength: Partial<Record<CheckCategory, number>>;
};

export type ProviderErrorKind = "timeout" | "rate_limit" | "unavailable" | "malformed" | "auth" | "invalid_input" | "not_supported";
export class ProviderError extends Error {
  constructor(public kind: ProviderErrorKind, message: string, public httpStatus?: number) {
    super(message);
  }
  get retryable() {
    return this.kind === "timeout" || this.kind === "rate_limit" || this.kind === "unavailable";
  }
}

export type PhoneQuery = {
  e164: string;
  national: string; // 10-digit NANP
  state: string | null;
  zip: string | null;
  consentDate: Date | null;
  leadRef: string;
};

export type RunCtx = {
  config: Record<string, unknown>;
  credentials: Record<string, string>;
  timeoutMs: number;
  orgId: string;
  log: (entry: { capability: string; ok: boolean; latencyMs: number; httpStatus?: number; errorCategory?: string; error?: string; units?: number; responseRef?: Record<string, unknown> }) => Promise<number | null>;
};

export type CheckOutcome = { results: CheckResult[]; requestId: number | null };
export type EnrichmentOutcome = {
  status: "ok" | "no_data" | "error";
  returned: Record<string, unknown>;
  confidence?: number | null;
  units?: number;
  error?: string;
  requestId: number | null;
  /** effect on quality: */
  ownershipMatch?: "match" | "partial" | "no_match" | "unknown";
  disconnected?: boolean | null;
  lineType?: string | null;
};

export interface ProviderAdapter {
  key: string;
  name: string;
  vendor: string;
  description: string;
  isTest: boolean;
  credentialFields: { key: string; label: string; secret: boolean }[];
  configFields: { key: string; label: string; type: "number" | "boolean" | "text"; default: unknown }[];
  capabilities: Capabilities;
  test(ctx: RunCtx): Promise<{ ok: boolean; message: string }>;
  check(q: PhoneQuery, categories: CheckCategory[], ctx: RunCtx): Promise<CheckOutcome>;
  enrich?(q: PhoneQuery, cap: EnrichmentCapability, ctx: RunCtx): Promise<EnrichmentOutcome>;
}
