import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const cdrs = pgTable(
  "cdrs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    dedupeKey: text("dedupe_key").notNull(),
    callid: text("callid"),
    ts: timestamp("ts", { mode: "date" }),
    day: text("day"),
    hour: integer("hour"),
    weekday: integer("weekday"),
    duration: integer("duration").notNull().default(0),
    billedDuration: integer("billed_duration"),
    srcNumber: text("src_number"),
    dstNumber: text("dst_number"),
    billedNumber: text("billed_number"),
    areaCode: text("area_code"),
    state: text("state"),
    stateCode: text("state_code"),
    srcState: text("src_state"),
    numberType: text("number_type"),
    valid: boolean("valid").notNull().default(false),
    account: text("account"),
    campaign: text("campaign"),
    agent: text("agent"),
    listId: text("list_id"),
    leadId: text("lead_id"),
    statusCategory: text("status_category"),
    sale: boolean("sale"),
    jurisdiction: text("jurisdiction"),
    srcIp: text("src_ip"),
    source: text("source"),
    direction: text("direction"),
    disposition: text("disposition"),
    answered: boolean("answered").notNull().default(false),
    success: boolean("success").notNull().default(false),
    transferred: boolean("transferred"),
    rate: doublePrecision("rate"),
    cost: doublePrecision("cost"),
    trunk: text("trunk"),
    outcome: text("outcome"),
    sip_code: integer("sip_code"),
    pdd: doublePrecision("pdd"),
    mos: doublePrecision("mos"),
    jitter: doublePrecision("jitter"),
    latency: doublePrecision("latency"),
    packetLoss: doublePrecision("packet_loss"),
    quality: integer("quality").notNull().default(100),
    flags: text("flags").array().notNull().default(sql`'{}'`),
    quarantined: boolean("quarantined").notNull().default(false),
    raw: jsonb("raw").$type<Record<string, unknown>>(),
    ingestedAt: timestamp("ingested_at", { mode: "date" }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cdrs_dedupe_idx").on(t.dedupeKey),
    index("cdrs_ts_idx").on(t.ts),
    index("cdrs_day_idx").on(t.day),
    index("cdrs_dst_idx").on(t.dstNumber),
    index("cdrs_area_idx").on(t.areaCode),
    index("cdrs_state_idx").on(t.stateCode),
    index("cdrs_account_idx").on(t.account),
    index("cdrs_campaign_idx").on(t.campaign),
  ],
);

export type CdrRow = typeof cdrs.$inferSelect;
export type CdrInsert = typeof cdrs.$inferInsert;

export const sources = pgTable("sources", {
  name: text("name").primaryKey(),
  kind: text("kind").notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  desired: boolean("desired").notNull().default(true),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/* ------------------------------------------------------------ access control */

export const ROLES = ["viewer", "operator", "admin"] as const;
export type Role = (typeof ROLES)[number];
export const KEY_ROLES = ["ingest", "viewer", "operator", "admin"] as const;
export type KeyRole = (typeof KEY_ROLES)[number];

export const users = pgTable(
  "users",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").$type<Role>().notNull().default("viewer"),
    disabled: boolean("disabled").notNull().default(false),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
    lastLoginAt: timestamp("last_login_at", { mode: "date" }),
  },
  (t) => [uniqueIndex("users_email_idx").on(sql`lower(${t.email})`)],
);

export const sessions = pgTable(
  "sessions",
  {
    /** sha256 of the cookie token; the token itself is never stored */
    id: text("id").primaryKey(),
    userId: bigint("user_id", { mode: "number" }).notNull().references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
    ip: text("ip"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    /** sha256 of the key; shown to the creator once */
    keyHash: text("key_hash").notNull(),
    prefix: text("prefix").notNull(),
    role: text("role").$type<KeyRole>().notNull().default("ingest"),
    revoked: boolean("revoked").notNull().default(false),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
    createdBy: text("created_by"),
    lastUsedAt: timestamp("last_used_at", { mode: "date" }),
    /** Lead Intelligence: the organization this key acts for, and its role there */
    orgId: text("org_id"),
    liRole: text("li_role"),
  },
  (t) => [uniqueIndex("api_keys_hash_idx").on(t.keyHash)],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { mode: "date" }).notNull().defaultNow(),
    actor: text("actor"),
    action: text("action").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    ip: text("ip"),
  },
  (t) => [index("audit_at_idx").on(t.at)],
);

/* ------------------------------------------------------------ compliance */

/** Numbers that must not be dialed. One row per (phone, list). */
export const suppression = pgTable(
  "suppression",
  {
    phone: text("phone").notNull(),
    /** internal | federal | state | litigator | <custom> */
    list: text("list").notNull(),
    reason: text("reason"),
    source: text("source"),
    addedAt: timestamp("added_at", { mode: "date" }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("suppression_phone_list_idx").on(t.phone, t.list), index("suppression_list_idx").on(t.list)],
);

/** Custom Vicidial status codes (override / extend the built-in table). */
export const dispositions = pgTable("dispositions", {
  code: text("code").primaryKey(),
  category: text("category").notNull(),
  transfer: boolean("transfer").notNull().default(false),
  sale: boolean("sale").notNull().default(false),
  dnc: boolean("dnc").notNull().default(false),
  label: text("label"),
});

/** Resume point for pull-based sources (e.g. last call_date read from Vicidial). */
export const sourceState = pgTable("source_state", {
  name: text("name").primaryKey(),
  cursor: jsonb("cursor").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});
