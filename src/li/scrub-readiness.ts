/**
 * Can an upload actually be scrubbed right now? The National DNC, state DNC and litigator checks only work when a
 * source covers them: DNCScrub switched on with its login saved, or licensed list files imported and fresh. With
 * neither, every lead comes back "not checked" and lands in Review, which looks like the scrub did nothing.
 * This answers that question in plain words before the user starts, and on the result page afterwards.
 */
export type ScrubCheck = "national_dnc" | "state_dnc" | "litigator";

export type ProviderRow = { adapter: string; enabled: boolean; hasCredentials: boolean; maxAgeDays?: number | null };
export type ListRow = { list: string; numbers: number; last_added: string | Date | null };

export type CheckCoverage = { check: ScrubCheck; label: string; covered: boolean; source: string | null; problem: string | null };
export type ScrubReadiness = { ready: boolean; partial: boolean; checks: CheckCoverage[]; summary: string; fix: string | null };

const LABEL: Record<ScrubCheck, string> = { national_dnc: "National DNC", state_dnc: "State DNC", litigator: "Litigator" };
const LIST: Record<ScrubCheck, string> = { national_dnc: "federal", state_dnc: "state", litigator: "litigator" };
export const SCRUB_CHECKS: ScrubCheck[] = ["national_dnc", "state_dnc", "litigator"];

export function assessScrubReadiness(providers: ProviderRow[], lists: ListRow[], now: Date = new Date()): ScrubReadiness {
  const dnc = providers.find((p) => p.adapter === "dncscrub");
  const licensed = providers.find((p) => p.adapter === "licensed_lists");
  const dncReady = !!dnc && dnc.enabled && dnc.hasCredentials;
  const maxAgeDays = Number(licensed?.maxAgeDays ?? 31) || 31;

  const checks = SCRUB_CHECKS.map((check): CheckCoverage => {
    const label = LABEL[check];
    if (dncReady) return { check, label, covered: true, source: "DNCScrub", problem: null };
    const row = lists.find((l) => l.list === LIST[check]);
    if (licensed?.enabled && row && row.numbers > 0) {
      const newest = row.last_added ? new Date(row.last_added) : null;
      const ageDays = newest ? Math.floor((now.getTime() - newest.getTime()) / 86_400_000) : Infinity;
      if (ageDays <= maxAgeDays) return { check, label, covered: true, source: `Your ${label} list file (${row.numbers.toLocaleString("en-US")} numbers)`, problem: null };
      return { check, label, covered: false, source: null, problem: `Your ${label} list file is ${Number.isFinite(ageDays) ? `${ageDays} days` : "too"} old (limit ${maxAgeDays} days)` };
    }
    const why = !dnc ? "DNCScrub is not set up" : !dnc.enabled ? "DNCScrub is switched off" : "DNCScrub has no login saved";
    return { check, label, covered: false, source: null, problem: `${why}, and no ${label} list file is loaded` };
  });

  const covered = checks.filter((c) => c.covered).length;
  const ready = covered === checks.length;
  const partial = covered > 0 && !ready;
  const missing = checks.filter((c) => !c.covered).map((c) => c.label);
  const summary = ready
    ? `Ready to scrub: ${[...new Set(checks.map((c) => (c.source?.startsWith("Your") ? "your list files" : c.source)))].join(" and ")}.`
    : `${missing.join(", ")} ${missing.length === 1 ? "check is" : "checks are"} not set up, so leads can't be cleared on ${missing.length === 1 ? "it" : "them"} and will land in Needs review.`;
  const fix = ready
    ? null
    : dnc && !dncReady
      ? "Open Providers & lists, then turn on DNCScrub and save its login, or import your licensed DNC list files there."
      : "Open Providers & lists, then import your licensed National DNC, state DNC and litigator list files, or set up DNCScrub.";
  return { ready, partial, checks, summary, fix };
}
