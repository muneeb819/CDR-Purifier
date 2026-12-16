# MMA Lead Intelligence

Implementation of the *MMA Lead Intelligence Master Development Specification* on top of the existing
CDR Purifier stack (Next.js 16, PostgreSQL, Drizzle). Everything runs in one Node process next to the
CDR console; the job queue lives in PostgreSQL.

## Principles that the code enforces

| Rule from the spec | Where it is enforced |
| --- | --- |
| No fabricated data | Every dashboard and report figure is a live SQL query. ETA and throughput come from measured task completions. The test fixture provider marks every result `isTest` and the UI shows a **TEST DATA** badge; exports refuse test results unless the export is explicitly in test mode. |
| Fail closed | `src/li/compliance.ts` `decide()`: a required check that is UNKNOWN, ERROR, EXPIRED, NOT_CHECKED or timed out never counts as a pass. Provider outage after retries ⇒ `REVIEW_REQUIRED`, never eligible. |
| Quality ≠ compliance | `src/li/quality.ts` scores data quality only. A perfect score cannot make a lead callable. |
| History is never overwritten | Original row kept in `leads.original`; every assessment, check result and decision is a new row; overrides point at what they supersede; suppression removals are soft with who/when/why. |
| Audit everything | `audit_events` is append-only (database trigger rejects UPDATE/DELETE/TRUNCATE). |
| RBAC on the server | 7 roles × 21 permissions (`src/li/permissions.ts`); each API route declares its permission; PII is masked without `pii.view`. |
| Providers behind adapters | `src/li/providers/*`: DNCScrub, licensed list files, test fixture. Fallback only to an adapter of equal or greater strength; per-provider rate limit and circuit breaker. |
| VICIdial stays the telephony authority | The platform screens and exports; it never dials. Calling-time results are re-checkable at dial time. |
| Operational, not legal | Labels say "eligible under policy", and the UI states that classifications are not legal determinations. |

## Processing flow

1. **Import** (`POST /api/v1/imports` raw body, CSV/XLSX/JSON/JSONL, streamed to disk) → header preview and suggested mapping.
2. **Commit** (`POST /imports/:id/commit`) → background validation and normalization (libphonenumber, E.164, states, emails, dates), duplicate detection, error report CSV.
3. **Job** → one task per lead in `processing_tasks`; workers claim with `FOR UPDATE SKIP LOCKED`, retry with backoff, dead-letter after max attempts, recover tasks left running by a crashed worker.
4. **Per lead** (`src/li/orchestrator.ts`): internal suppression → consent evaluation (EBR 18 months / inquiry 3 months, revocation wins, AI-voice consent separate) → cached results within freshness → external checks via providers → line-type policy for ATDS / AI → calling-time window (IANA zone by state and area code, federal 8–21, stricter state windows, holidays) → enrichment → quality → decision with a policy-version snapshot.
5. **Review** → reviewer overrides are new decisions with identity and reason; a suppressed number cannot be overridden to eligible.
6. **Export** → request, then approval (`exports.approve`); each record re-verified at run time (suppression, freshness, test data, re-export) and written to CSV (VICIdial list-loader layout) or sent with VICIdial `non_agent_api.php?function=add_lead`.

## Providers

| Adapter | Status | Needs |
| --- | --- | --- |
| `dncscrub` | Implemented against the documented DNCScrub endpoints (scrub RPC v8, litigator, RND reassigned, IDPremium, ResOrBusiness, RealTimeDisconnect, Auth/Validate). Disabled until configured. | DNCScrub account: **loginId**, project id, optional campaign id. |
| `licensed_lists` | Implemented. Checks the federal / state / litigator lists you import under *Providers & lists*. Results become EXPIRED when a list is older than its max age (31 days default). | Your licensed list files (FTC SAN download, state lists, litigator list). |
| `test_fixture` | Deterministic QA data, always labelled TEST DATA. Disabled by default. | Nothing. Never use for real calls. |

Not built (no adapter, so these checks report NOT_CHECKED and fail closed when required): direct FCC Reassigned
Numbers Database access, right-party verification and reverse append from a data vendor.

## API

`/api/v1/*` — session cookie or `x-api-key`. Select an organization with `x-org-id`. POST accepts
`Idempotency-Key`. Errors are `{ error: { code, message, correlationId } }`. The full description is served at
`/api/v1/openapi.json` (generated from the route table). Webhooks are signed: `x-mma-signature` =
HMAC-SHA256(secret, `timestamp.body`).

## Configuration

| Variable | Purpose |
| --- | --- |
| `MMA_ENCRYPTION_KEY` | Required to store provider credentials and integration secrets. Keep it stable. |
| `MMA_STORAGE_DIR` | Local disk for uploads and export files (default `data/li`). |
| `MMA_WORKER_CONCURRENCY` | Worker slots per process (default 4). `MMA_WORKERS=0` disables workers. |
| `MMA_TASK_STALE_MINUTES` | Re-queue tasks stuck in `running` after a crash (default 5). |
| `MMA_MAX_IMPORT_MB` | Import size cap (default 200). |

## Decisions taken where the spec left them open (§24)

These are defaults, all changeable per profile, and should be confirmed by the business and counsel:

- Queue: PostgreSQL instead of Redis/BullMQ (one small server; no extra service).
- Storage: local disk instead of S3.
- Freshness: national/state DNC 31 days, litigator and reassigned 30 days, line type 90 days.
- Calling-time rule set `calling-time/2026.12-default`; multi-zone states must be inside the window in every zone.
- Verified written consent overriding a DNC listing is **off** by default.
- Retention is a setting only; nothing is purged automatically.
