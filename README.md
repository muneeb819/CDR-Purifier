# CDR Purifier

Scrub call detail records, track real-time and historical dialer performance, keep DNC and litigator numbers
out of your lists, and predict answer / contact / transfer rates **before** a list goes to Vicidial.

Built for Vicidial contact centers; any CSV / JSON CDR dialect also works.

**New: MMA Lead Intelligence.** The home page is now the Lead Intelligence console (lead quality, compliance screening,
phone intelligence, review queue, approved exports to VICIdial, REST API v1). The original CDR console is still
available under *CDR analytics* in the sidebar and at `/cdr`. See [docs/LEAD_INTELLIGENCE.md](docs/LEAD_INTELLIGENCE.md).

## What it does

| Area | Details |
| --- | --- |
| **CDR scrubbing** | Field alias table for Vicidial, Asterisk and generic CSV/JSON/JSONL; numbers normalised to 10-digit NANP with state, area code and line type; de-duplication by call id or row hash; quality score with quarantine; every original field kept |
| **Vicidial** | Built-in status table (SALE, XFER, DNC, NA, B, A/AA/AM/AL, DROP, ADC, ...) plus your custom statuses; campaign, agent, list and lead tracked separately; read-only pull straight from `vicidial_log` / `vicidial_closer_log` |
| **Compliance** | Suppression lists: internal DNC (DNC dispositions are added automatically), federal and state DNC files, litigator lists, custom lists |
| **Lead-list scrub** | Upload a lead file → invalid, duplicate, suppressed, test/N11/premium and low-scoring leads removed → Vicidial-ready `kept.csv` plus `removed.csv` with a reason per lead |
| **Prediction** | Hierarchical empirical-Bayes `number → area → state → campaign → global`: p(answer), p(contact), p(transfer) with confidence; suppressed numbers are never submittable |
| **Analytics** | ASR, contact, transfer, ACD, NER, PDD, cost and duration percentiles; 25+ breakdowns incl. campaign / agent / list; day / hour / minute series; health alerts with baselines |
| **Real-time** | Sources: Vicidial MySQL, folder, REST / dialer URL, SSE, WebSocket, TCP, UDP, webhook; live SSE feed |
| **Reports** | HTML, Markdown, CSV and JSON |
| **Access** | Sign-in with viewer / operator / admin roles, hashed API keys for integrations, audit log |

## Run locally

```bash
cp .env.example .env              # set DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD
npm install
npm run db:migrate
npm run dev                       # http://localhost:3000, sign in with ADMIN_EMAIL / ADMIN_PASSWORD
```

Or with Docker and a bundled database:

```bash
cp .env.example .env              # DATABASE_URL=postgresql://cdr:change-me@db:5432/cdr, DOMAIN=localhost
docker compose --profile localdb up -d --build
```

## Deploy

Production runs as one Docker container behind Caddy (automatic HTTPS) with PostgreSQL 16.
AWS (EC2 + RDS) step by step: [`deploy/aws/README.md`](deploy/aws/README.md).

## Roles

| Role | Can |
| --- | --- |
| `viewer` | See dashboards, reports, sources, suppression counts |
| `operator` | + ingest CDRs, predict, scrub lead lists, add numbers to suppression lists, run reports |
| `admin` | + users, API keys, sources, custom statuses, delete data or suppression lists, audit log |
| API key `ingest` | Push CDRs and request predictions only |

API clients send `X-API-Key: <key>`. Create keys under **Access**; each key is shown once.

## Key endpoints

```
POST /api/ingest/webhook | records | text | file       push CDRs (ingest)
POST /api/predict/before-submit                         score numbers before dialing (ingest)
POST /api/lists/scrub                                   lead file → kept/removed CSVs (operator)
GET  /api/suppression[?phone=]  · POST /api/suppression  DNC / litigator lists (operator)
GET  /api/stats | /stats/all | /stats/breakdown/{dim} | /stats/timeseries | /insights
GET  /api/realtime/stream                               live SSE feed
GET  /api/sources · POST /api/sources/{name}/start|stop  (admin)
POST /api/reports/run · GET /api/reports/download/{file}
GET  /api/health                                        public liveness + DB check
```

Filters: `?filters={"campaign":"CAMP1","day_from":"2026-01-01","answered":true,"min_quality":70}`.

## Configuration

All settings are environment variables; see [`.env.example`](.env.example). The important ones:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | First admin, created on first start when no users exist |
| `CDR_SOURCE_ALLOW_HOSTS` | Hosts/IPs/CIDRs sources may connect to (private addresses must be listed) |
| `CDR_VICIDIAL_DB_PASSWORD` | Password for the Vicidial read-only MySQL user |
| `CDR_TZ_OFFSET_MINUTES` | UTC offset of naive timestamps (Vicidial server time), e.g. `-300` for US Eastern |
| `CDR_INBOX_ROOT`, `CDR_LISTEN_PORTS`, `CDR_ALLOW_IPS` | Limits for folder and tcp/udp sources |
| `CDR_MAX_UPLOAD_MB` | Upload size cap (default 50) |
| `MMA_ENCRYPTION_KEY` | Required to store provider credentials / integration secrets (AES-256-GCM) |
| `MMA_STORAGE_DIR` | Disk location for uploaded lead files and exports (default `data/li`) |
| `MMA_WORKER_CONCURRENCY` | Queue worker slots per process (default 4; `MMA_WORKERS=0` disables) |

## Development

```bash
npm run lint && npm run typecheck
DATABASE_URL=postgresql://.../cdr_test npm run db:migrate && npm test
npm run db:generate                # after changing src/db/schema.ts
```

CI (GitHub Actions) runs lint, typecheck, migrations, tests against PostgreSQL, the Next.js build and the Docker build.

## Notes on the data

`answered` comes from the Vicidial status when there is one, else from an explicit field, else duration ≥ 1 s.
`call_success` means a person was reached on a valid number. Predictions improve with history: ingest at least a few
weeks of calls before relying on per-number scores.
