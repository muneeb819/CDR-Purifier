# CDR Tool

**Scrub · track real-time & historical performance · report · predict answer / success / transfer before API submission.**

A self-contained CDR operations console: flexible field mapping for many CDR dialects, phone-number scrubbing to
10-digit NANP with validation + state/area/type enrichment, de-duplication, quality scoring with quarantine,
real-time and historical analytics, carrier-grade health alerts (ASR/ACD/NER/PDD/FAS/MOS), reports in four
formats, and hierarchical empirical-Bayes prediction *before* you submit a batch to your API user / dialer.

No cloud, no external services. Everything runs in this repo.

## Stack

- **Next.js 16** (App Router) — UI, HTTP API, SSE stream, source runners
- **PostgreSQL + Drizzle ORM** — CDR store (schema: `src/db/schema.ts`)
- **libphonenumber-js** — NANP validation / line type
- **PapaParse** — CSV / TSV dialect parsing
- **Tailwind CSS 4** — UI

> Ported from the original FastAPI + SQLite design: route handlers cannot accept raw TCP-style upgrades, so the
> inbound **WebSocket server (`/ws`)** is replaced by the outbound `websocket` source, `tcp`/`udp` listeners and
> the always-on webhook (`POST /api/ingest/webhook`).

## Quick start

```bash
# 1. database (local postgres)
psql -U postgres -c "CREATE DATABASE app_db;"
cp .env.example .env          # set DATABASE_URL (and optionally CDR_API_KEY)

# 2. schema
npx drizzle-kit push

# 3. install + run
npm install
npm run dev                    # http://localhost:3000
# or production:
npm run build && npm run start
```

Open **http://localhost:3000** → *Scrub & Ingest* → **Load 1,500 sample CDRs** to see everything populated.
API documentation-ish listing is in the UI; endpoints live under `/api/...`.

## Features

| Area | Details |
|---|---|
| **Scrubbing** | `src/lib/fields.ts` alias table (Vicidial/Asterisk/VoIP CSV, JSON, JSONL), 10-digit NANP normalisation, `libphonenumber-js` validation, area code → **state/state_code**, number type, dedupe by `callid` else row hash, every original field kept in `raw` |
| **Quality** | Row score 0–100 + 13 flags (`non_nanp_plan`, `service_code`, `premium_rate`, `test_number`, `answered_zero_duration`, `repeat_dial`, …); low-quality rows are **quarantined** — stored, exportable, excluded from stats by default |
| **Reconciliation** | Every input row accounted for once: unmapped / invalid / in-batch dup / kept / already stored / inserted |
| **Real-time** | Sources: folder, rest/webaddress, dialer, sse, websocket (out), tcp/ip, udp, browser tab. SSE out on `/api/realtime/stream`, recent/feed/stats/rate endpoints |
| **Analytics** | Summary KPIs (ASR, call success, transfer, ACD, NER, short-call share, PDD p50/p90, cost + duration percentiles, calls/sec), 20+ breakdowns, day/hour/minute/weekday series, `past-days` windows, JSON filters |
| **Health** | Two-tier warning/critical thresholds, sample floor, **period-over-period baseline**, FAS (false answer supervision) detection, duration/PDD/outcome/SIP-code buckets — `GET /api/insights` |
| **Prediction** | `POST /api/predict/before-submit` — hierarchical empirical-Bayes `number → area → state → account → global`, α=5, pre-call features only, `confidence` + history depth, `p_transfer` returns `null` with a reason until transfer-labelled CDRs exist |
| **Reports** | HTML + Markdown + CSV + JSON in `data/reports`, plus `GET /api/export/scrubbed.csv?dialect=generic\|asterisk\|vicidial` |

## Key endpoints

```
POST /api/scrub                     scrub only (persist=false)
POST /api/ingest/records|webhook|text   push CDRs
POST /api/ingest/file               multipart CSV/JSON/JSONL
GET  /api/stats | /stats/all | /stats/breakdown/{dim} | /stats/timeseries | /stats/past-days
GET  /api/insights                  health, alerts, baseline, buckets
GET  /api/realtime/stream            SSE live feed
GET  /api/sources · POST /api/sources/{name}/start|stop
POST /api/reports/run · GET /api/reports · GET /api/reports/download/{file}
POST /api/predict/before-submit · GET /api/predict/model
GET  /api/export/scrubbed.csv?dialect=asterisk
```

**Auth:** set `CDR_API_KEY`, then send `X-API-Key` (or `?api_key=` for SSE).
**Filters:** `?filters={"state":"Texas","day_from":"2026-01-01","answered":true,"min_quality":70}`.

## Environment

See `.env.example`: `DATABASE_URL`, `CDR_API_KEY`, `CDR_ALLOW_IPS`, `CDR_TZ_OFFSET_MINUTES`
(naive timestamps → UTC shift), `CDR_REPORT_DIR`, `CDR_SOURCE_FOLDER/REST_URL/WS_URL/SSE_URL/TCP_PORT/UDP_PORT/DIALER_URL`.

## Layout

```
src/lib/fields.ts     field alias table (add your CDR dialect here)
src/lib/scrub.ts      parse + normalise + derive + quality score
src/lib/quality.ts    flags, quarantine, repeat-dial
src/lib/pipeline.ts   scrub → persist → broadcast (+ reconciliation)
src/lib/stats.ts      KPIs, breakdowns, series, baselines, filters
src/lib/insights.ts   thresholds, alert rules, FAS/NER detection
src/lib/predict.ts    empirical-Bayes predictor
src/lib/sources.ts    folder/rest/sse/ws/tcp/udp/dialer source runners
src/lib/reports.ts    HTML/MD/CSV/JSON report writers
src/components/       Overview · Health · Real-time · Sources · Ingest · Predict · Reports
public/browser_source.js   paste into a browser tab to push CDRs
```

## Honest about the data

`answered` is derived from `duration ≥ 1s` unless your CDR provides an explicit `answered` / `disposition` /
`hangup_cause`. `call_success = answered + valid number + not failed disposition`. `billed_duration` is tracked but
never used to infer `answered`. Prediction quality scales with how much history you ingest.
