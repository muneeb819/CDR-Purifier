/** Spec §3: seven roles, fifteen independently grantable permissions. Enforced server-side on every route. */
import type { LiRole } from "@/db/schema-li";

export const PERMISSIONS = [
  "leads.read", "leads.create", "leads.update", "leads.delete", "lists.upload", "jobs.create", "pii.view",
  "compliance.view", "suppression.manage", "consent.manage", "providers.configure", "exports.approve",
  "users.manage", "audit.view", "api_credentials.manage",
  // operational extras used by the console
  "compliance.review", "profiles.manage", "reports.view", "org.manage", "integrations.manage",
] as const;
export type Perm = (typeof PERMISSIONS)[number];

const ALL = [...PERMISSIONS];

export const ROLE_PERMS: Record<LiRole, Perm[]> = {
  super_admin: ALL,
  org_admin: ALL.filter((p) => p !== "providers.configure"),
  ops_manager: [
    "leads.read", "leads.create", "leads.update", "lists.upload", "jobs.create", "pii.view", "compliance.view",
    "exports.approve", "reports.view", "profiles.manage",
  ],
  compliance_officer: [
    "leads.read", "pii.view", "compliance.view", "compliance.review", "suppression.manage", "consent.manage",
    "audit.view", "reports.view",
  ],
  data_analyst: ["leads.read", "compliance.view", "reports.view"],
  api_user: ["leads.read", "leads.create", "lists.upload", "jobs.create", "compliance.view", "pii.view"],
  read_only: ["leads.read", "compliance.view", "reports.view"],
};

export const ROLE_LABELS: Record<LiRole, string> = {
  super_admin: "Super Administrator",
  org_admin: "Organization Administrator",
  ops_manager: "Operations Manager",
  compliance_officer: "Compliance Officer",
  data_analyst: "Data Analyst",
  api_user: "API / Integration User",
  read_only: "Read-Only User",
};

export function permsFor(role: LiRole): Set<Perm> {
  return new Set(ROLE_PERMS[role] ?? []);
}
