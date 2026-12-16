/**
 * MMA Lead Intelligence data model (spec §11).
 * Customer data always carries org_id; history tables are append-only (results are never overwritten).
 */
import { sql } from "drizzle-orm";
import {
  bigint, bigserial, boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp,
  uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { users } from "./schema";

const ts = (n: string) => timestamp(n, { mode: "date", withTimezone: true });
const created = () => ts("created_at").notNull().defaultNow();
const pk = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
type J = Record<string, unknown>;

/* ------------------------------------------------------------ identity & tenancy */

export const organizations = pgTable("organizations", {
  id: pk(),
  name: text("name").notNull(),
  status: text("status").notNull().default("active"), // active | suspended
  /** entitlements: { maxRecordsPerMonth, maxUsers, maxApiPerMin, plan } */
  entitlements: jsonb("entitlements").$type<J>().notNull().default({}),
  retentionDays: integer("retention_days"),
  settings: jsonb("settings").$type<J>().notNull().default({}),
  createdAt: created(),
});

export const LI_ROLES = [
  "super_admin", "org_admin", "ops_manager", "compliance_officer", "data_analyst", "api_user", "read_only",
] as const;
export type LiRole = (typeof LI_ROLES)[number];

export const memberships = pgTable(
  "organization_memberships",
  {
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: bigint("user_id", { mode: "number" }).notNull().references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<LiRole>().notNull(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] }), index("memberships_user_idx").on(t.userId)],
);

/* ------------------------------------------------------------ projects & policy */

export const processingProfiles = pgTable(
  "processing_profiles",
  {
    id: pk(),
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    template: text("template"),
    version: integer("version").notNull().default(1),
    config: jsonb("config").$type<J>().notNull(),
    archived: boolean("archived").notNull().default(false),
    createdBy: text("created_by"),
    createdAt: created(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("profiles_org_idx").on(t.orgId)],
);

/** Immutable snapshot of a profile's rules. Every decision references one. */
export const policyVersions = pgTable(
  "policy_versions",
  {
    id: pk(),
    profileId: uuid("profile_id").notNull().references(() => processingProfiles.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    config: jsonb("config").$type<J>().notNull(),
    createdBy: text("created_by"),
    createdAt: created(),
  },
  (t) => [uniqueIndex("policy_profile_version_idx").on(t.profileId, t.version)],
);

export const projects = pgTable(
  "projects",
  {
    id: pk(),
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    leadSource: text("lead_source"),
    campaignId: text("campaign_id"),
    defaultCountry: text("default_country").notNull().default("US"),
    defaultRegion: text("default_region"),
    profileId: uuid("profile_id").references(() => processingProfiles.id, { onDelete: "set null" }),
    exportPermissions: jsonb("export_permissions").$type<J>().notNull().default({}),
    archived: boolean("archived").notNull().default(false),
    createdBy: text("created_by"),
    createdAt: created(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("projects_org_idx").on(t.orgId)],
);

export const scoringModels = pgTable("quality_scoring_models", {
  id: pk(),
  orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  weights: jsonb("weights").$type<J>().notNull(),
  thresholds: jsonb("thresholds").$type<J>().notNull(),
  active: boolean("active").notNull().default(true),
  createdBy: text("created_by"),
  createdAt: created(),
});

/* ------------------------------------------------------------ lead data */

export const imports = pgTable(
  "imports",
  {
    id: pk(),
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    filename: text("filename"),
    format: text("format"), // csv | xlsx | json | jsonl | manual | api
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    storageKey: text("storage_key"),
    status: text("status").notNull().default("UPLOADED"), // UPLOADED | VALIDATING | COMPLETED | FAILED
    headers: jsonb("headers").$type<string[]>(),
    mapping: jsonb("mapping").$type<Record<string, string>>(),
    options: jsonb("options").$type<J>().notNull().default({}),
    total: integer("total").notNull().default(0),
    valid: integer("valid").notNull().default(0),
    invalid: integer("invalid").notNull().default(0),
    duplicates: integer("duplicates").notNull().default(0),
    missingPhone: integer("missing_phone").notNull().default(0),
    accepted: integer("accepted").notNull().default(0),
    rejected: integer("rejected").notNull().default(0),
    durationMs: integer("duration_ms"),
    error: text("error"),
    jobId: uuid("job_id"),
    createdBy: text("created_by"),
    createdAt: created(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("imports_org_idx").on(t.orgId, t.createdAt)],
);

export const importErrors = pgTable(
  "import_errors",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    importId: uuid("import_id").notNull().references(() => imports.id, { onDelete: "cascade" }),
    rowNumber: integer("row_number").notNull(),
    field: text("field"),
    value: text("value"),
    reason: text("reason").notNull(),
    severity: text("severity").notNull().default("rejected"), // rejected | warning | duplicate
  },
  (t) => [index("import_errors_import_idx").on(t.importId, t.rowNumber)],
);

export const leads = pgTable(
  "leads",
  {
    id: pk(),
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    sourceRow: integer("source_row"),
    /** the record exactly as received; never overwritten */
    original: jsonb("original").$type<J>().notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    fullName: text("full_name"),
    email: text("email"),
    address: text("address"),
    city: text("city"),
    state: text("state"),
    zip: text("zip"),
    country: text("country"),
    dob: text("dob"),
    leadSource: text("lead_source"),
    sourceId: text("source_id"),
    campaignId: text("campaign_id"),
    custom: jsonb("custom").$type<J>().notNull().default({}),
    /** field -> { from, to, steps[] } transformation history */
    normalization: jsonb("normalization").$type<J>().notNull().default({}),
    primaryE164: text("primary_e164"),
    duplicateOf: uuid("duplicate_of"),
    status: text("status").notNull().default("NEW"), // NEW | QUEUED | PROCESSING | PROCESSED | DUPLICATE | REJECTED
    qualityScore: integer("quality_score"),
    qualityCategory: text("quality_category"),
    decision: text("decision").notNull().default("NOT_EVALUATED"),
    decisionReason: text("decision_reason"),
    decisionAt: ts("decision_at"),
    lastJobId: uuid("last_job_id"),
    anonymizedAt: ts("anonymized_at"),
    createdAt: created(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("leads_org_created_idx").on(t.orgId, t.createdAt),
    index("leads_org_project_idx").on(t.orgId, t.projectId),
    index("leads_org_phone_idx").on(t.orgId, t.primaryE164),
    index("leads_org_decision_idx").on(t.orgId, t.decision),
    index("leads_import_idx").on(t.importId),
  ],
);

export const leadPhones = pgTable(
  "lead_phones",
  {
    id: pk(),
    leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    orgId: uuid("org_id").notNull(),
    kind: text("kind").notNull().default("primary"), // primary | secondary
    raw: text("raw"),
    e164: text("e164"),
    national: text("national"),
    extension: text("extension"),
    valid: boolean("valid").notNull().default(false),
    numberType: text("number_type"),
    country: text("country"),
    region: text("region"),
    error: text("error"),
  },
  (t) => [index("lead_phones_lead_idx").on(t.leadId), index("lead_phones_org_e164_idx").on(t.orgId, t.e164)],
);

/* ------------------------------------------------------------ processing */

export const jobs = pgTable(
  "processing_jobs",
  {
    id: pk(),
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    importId: uuid("import_id"),
    name: text("name").notNull(),
    source: text("source"),
    profileId: uuid("profile_id").references(() => processingProfiles.id),
    policyVersionId: uuid("policy_version_id").references(() => policyVersions.id),
    status: text("status").notNull().default("CREATED"),
    priority: integer("priority").notNull().default(5),
    total: integer("total").notNull().default(0),
    completed: integer("completed").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    blocked: integer("blocked").notNull().default(0),
    review: integer("review").notNull().default(0),
    eligible: integer("eligible").notNull().default(0),
    error: text("error"),
    createdBy: text("created_by"),
    createdAt: created(),
    startedAt: ts("started_at"),
    completedAt: ts("completed_at"),
  },
  (t) => [index("jobs_org_idx").on(t.orgId, t.createdAt), index("jobs_status_idx").on(t.status)],
);

/** Persistent work queue: one row per (job, lead). Workers claim with FOR UPDATE SKIP LOCKED. */
export const tasks = pgTable(
  "processing_tasks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
    leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    orgId: uuid("org_id").notNull(),
    status: text("status").notNull().default("queued"), // queued | running | done | failed | dead | cancelled
    priority: integer("priority").notNull().default(5),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(4),
    runAfter: ts("run_after").notNull().defaultNow(),
    lockedBy: text("locked_by"),
    lockedAt: ts("locked_at"),
    lastError: text("last_error"),
    outcome: text("outcome"),
    createdAt: created(),
    finishedAt: ts("finished_at"),
  },
  (t) => [
    uniqueIndex("tasks_job_lead_idx").on(t.jobId, t.leadId),
    index("tasks_claim_idx").on(t.status, t.priority, t.runAfter),
    index("tasks_job_status_idx").on(t.jobId, t.status),
  ],
);

export const taskAttempts = pgTable(
  "task_attempts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    taskId: bigint("task_id", { mode: "number" }).notNull().references(() => tasks.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    worker: text("worker"),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
    ok: boolean("ok"),
    error: text("error"),
  },
  (t) => [index("task_attempts_task_idx").on(t.taskId)],
);

/* ------------------------------------------------------------ quality */

export const qualityAssessments = pgTable(
  "quality_assessments",
  {
    id: pk(),
    orgId: uuid("org_id").notNull(),
    leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    jobId: uuid("job_id"),
    score: integer("score").notNull(),
    category: text("category").notNull(),
    modelVersion: integer("model_version").notNull(),
    checks: jsonb("checks").$type<J[]>().notNull(),
    missing: jsonb("missing").$type<string[]>().notNull().default([]),
    failed: jsonb("failed").$type<string[]>().notNull().default([]),
    createdAt: created(),
  },
  (t) => [index("quality_lead_idx").on(t.leadId, t.createdAt), index("quality_org_idx").on(t.orgId, t.createdAt)],
);

/* ------------------------------------------------------------ compliance */

export const complianceAssessments = pgTable(
  "compliance_assessments",
  {
    id: pk(),
    orgId: uuid("org_id").notNull(),
    leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    phoneId: uuid("phone_id"),
    jobId: uuid("job_id"),
    policyVersionId: uuid("policy_version_id"),
    createdAt: created(),
  },
  (t) => [index("compliance_assess_lead_idx").on(t.leadId, t.createdAt)],
);

export const checkResults = pgTable(
  "compliance_check_results",
  {
    id: pk(),
    orgId: uuid("org_id").notNull(),
    assessmentId: uuid("assessment_id").references(() => complianceAssessments.id, { onDelete: "cascade" }),
    leadId: uuid("lead_id"),
    phone: text("phone"),
    category: text("category").notNull(),
    status: text("status").notNull(),
    resultValue: text("result_value"),
    reasonCode: text("reason_code"),
    explanation: text("explanation"),
    dataSource: text("data_source"),
    provider: text("provider"),
    providerRef: text("provider_ref"),
    providerRequestId: bigint("provider_request_id", { mode: "number" }),
    checkedAt: ts("checked_at").notNull().defaultNow(),
    expiresAt: ts("expires_at"),
    consentDateUsed: ts("consent_date_used"),
    jurisdiction: text("jurisdiction"),
    evidenceRef: text("evidence_ref"),
    ruleVersion: text("rule_version"),
    error: text("error"),
    reviewRequired: boolean("review_required").notNull().default(false),
    cachedFrom: uuid("cached_from"),
    isTest: boolean("is_test").notNull().default(false),
    details: jsonb("details").$type<J>(),
  },
  (t) => [
    index("check_results_assess_idx").on(t.assessmentId),
    index("check_results_cache_idx").on(t.orgId, t.phone, t.category, t.checkedAt),
    index("check_results_lead_idx").on(t.leadId, t.checkedAt),
  ],
);

/** Every decision ever made. Overrides are new rows that point at what they supersede. */
export const decisions = pgTable(
  "compliance_decisions",
  {
    id: pk(),
    orgId: uuid("org_id").notNull(),
    leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    jobId: uuid("job_id"),
    assessmentId: uuid("assessment_id"),
    classification: text("classification").notNull(),
    reasons: jsonb("reasons").$type<string[]>().notNull(),
    summary: text("summary"),
    policyVersionId: uuid("policy_version_id"),
    policyVersion: integer("policy_version"),
    kind: text("kind").notNull().default("engine"), // engine | override | export_recheck
    reviewer: text("reviewer"),
    overrideReason: text("override_reason"),
    supersedes: uuid("supersedes"),
    createdAt: created(),
  },
  (t) => [index("decisions_lead_idx").on(t.leadId, t.createdAt), index("decisions_org_idx").on(t.orgId, t.createdAt)],
);

export const suppressionEntries = pgTable(
  "suppression_entries",
  {
    id: pk(),
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id"),
    phone: text("phone").notNull(), // E.164
    scope: text("scope").notNull().default("organization"), // organization | project
    reason: text("reason").notNull(),
    source: text("source").notNull(),
    effectiveFrom: ts("effective_from").notNull().defaultNow(),
    effectiveTo: ts("effective_to"),
    createdBy: text("created_by"),
    createdAt: created(),
    removedAt: ts("removed_at"),
    removedBy: text("removed_by"),
    removalReason: text("removal_reason"),
  },
  (t) => [index("supp_org_phone_idx").on(t.orgId, t.phone), index("supp_org_created_idx").on(t.orgId, t.createdAt)],
);

export const consentRecords = pgTable(
  "consent_records",
  {
    id: pk(),
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id"),
    leadId: uuid("lead_id"),
    phone: text("phone").notNull(),
    consentAt: ts("consent_at").notNull(),
    consentType: text("consent_type").notNull(),
    source: text("source").notNull(),
    purpose: text("purpose"),
    seller: text("seller"),
    disclosureVersion: text("disclosure_version"),
    disclosureText: text("disclosure_text"),
    evidenceRef: text("evidence_ref"),
    evidenceStatus: text("evidence_status").notNull().default("unverified"),
    coversAutomated: boolean("covers_automated").notNull().default(false),
    coversAiVoice: boolean("covers_ai_voice").notNull().default(false),
    expiresAt: ts("expires_at"),
    revokedAt: ts("revoked_at"),
    revokedReason: text("revoked_reason"),
    createdBy: text("created_by"),
    createdAt: created(),
  },
  (t) => [index("consent_org_phone_idx").on(t.orgId, t.phone)],
);

/* ------------------------------------------------------------ providers & enrichment */

export const providers = pgTable(
  "providers",
  {
    id: pk(),
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    adapter: text("adapter").notNull(),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    priority: integer("priority").notNull().default(10),
    /** { timeoutMs, ratePerMin, maxRetries, checks: string[], sandbox, baseUrl } */
    config: jsonb("config").$type<J>().notNull().default({}),
    credentialsEnc: text("credentials_enc"),
    credentialHint: text("credential_hint"),
    credentialRotatedAt: ts("credential_rotated_at"),
    lastSuccessAt: ts("last_success_at"),
    lastErrorAt: ts("last_error_at"),
    lastError: text("last_error"),
    lastTestAt: ts("last_test_at"),
    lastTestOk: boolean("last_test_ok"),
    createdAt: created(),
  },
  (t) => [index("providers_org_idx").on(t.orgId)],
);

export const providerRequests = pgTable(
  "provider_request_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    providerId: uuid("provider_id"),
    adapter: text("adapter").notNull(),
    orgId: uuid("org_id"),
    jobId: uuid("job_id"),
    capability: text("capability").notNull(),
    at: ts("at").notNull().defaultNow(),
    latencyMs: integer("latency_ms"),
    ok: boolean("ok").notNull(),
    httpStatus: integer("http_status"),
    errorCategory: text("error_category"),
    error: text("error"),
    units: integer("units").notNull().default(0),
    requestRef: text("request_ref"),
    responseRef: jsonb("response_ref").$type<J>(),
  },
  (t) => [index("provider_req_at_idx").on(t.at), index("provider_req_provider_idx").on(t.providerId, t.at)],
);

export const enrichmentResults = pgTable(
  "enrichment_results",
  {
    id: pk(),
    orgId: uuid("org_id").notNull(),
    leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    jobId: uuid("job_id"),
    capability: text("capability").notNull(),
    provider: text("provider"),
    providerRequestId: bigint("provider_request_id", { mode: "number" }),
    requested: jsonb("requested").$type<J>(),
    returned: jsonb("returned").$type<J>(),
    status: text("status").notNull(),
    confidence: doublePrecision("confidence"),
    units: integer("units"),
    error: text("error"),
    isTest: boolean("is_test").notNull().default(false),
    createdAt: created(),
    expiresAt: ts("expires_at"),
  },
  (t) => [index("enrichment_lead_idx").on(t.leadId, t.createdAt)],
);

/* ------------------------------------------------------------ exports & integrations */

export const integrations = pgTable("integrations", {
  id: pk(),
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // vicidial | webhook
  name: text("name").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  config: jsonb("config").$type<J>().notNull().default({}),
  secretEnc: text("secret_enc"),
  secretHint: text("secret_hint"),
  lastStatus: text("last_status"),
  lastAt: ts("last_at"),
  createdBy: text("created_by"),
  createdAt: created(),
});

export const exportJobs = pgTable(
  "export_jobs",
  {
    id: pk(),
    orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id"),
    jobId: uuid("job_id"),
    destination: text("destination").notNull(), // csv | vicidial
    integrationId: uuid("integration_id"),
    options: jsonb("options").$type<J>().notNull().default({}),
    status: text("status").notNull().default("PENDING_APPROVAL"),
    requestedBy: text("requested_by"),
    approvedBy: text("approved_by"),
    approvedAt: ts("approved_at"),
    total: integer("total").notNull().default(0),
    exported: integer("exported").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    storageKey: text("storage_key"),
    error: text("error"),
    createdAt: created(),
    completedAt: ts("completed_at"),
  },
  (t) => [index("exports_org_idx").on(t.orgId, t.createdAt)],
);

export const exportRecords = pgTable(
  "export_records",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    exportId: uuid("export_id").notNull().references(() => exportJobs.id, { onDelete: "cascade" }),
    leadId: uuid("lead_id").notNull(),
    orgId: uuid("org_id").notNull(),
    destinationKey: text("destination_key").notNull(),
    status: text("status").notNull(), // exported | skipped | failed
    reason: text("reason"),
    attempts: integer("attempts").notNull().default(0),
    response: jsonb("response").$type<J>(),
    externalId: text("external_id"),
    at: ts("at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("export_records_export_lead_idx").on(t.exportId, t.leadId),
    index("export_records_dest_idx").on(t.orgId, t.destinationKey, t.leadId),
  ],
);

/* ------------------------------------------------------------ audit */

/** Append-only (a trigger rejects UPDATE/DELETE). */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orgId: uuid("org_id"),
    actor: text("actor").notNull(),
    actorKind: text("actor_kind").notNull().default("user"),
    eventType: text("event_type").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    correlationId: text("correlation_id"),
    before: jsonb("before").$type<J>(),
    after: jsonb("after").$type<J>(),
    reason: text("reason"),
    ip: text("ip"),
    at: ts("at").notNull().defaultNow(),
  },
  (t) => [
    index("audit_events_org_at_idx").on(t.orgId, t.at),
    index("audit_events_entity_idx").on(t.entityType, t.entityId),
  ],
);

export const idempotencyKeys = pgTable("idempotency_keys", {
  key: text("key").primaryKey(),
  orgId: uuid("org_id"),
  response: jsonb("response").$type<J>().notNull(),
  createdAt: created(),
});
