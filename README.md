# Klinik Berkat Insani — PrimeCare Clinic Reimagined

[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-blue?logo=typescript)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Tests](https://img.shields.io/badge/Tests-381%20passing-yellow)](#testing)

A production-hardened, full-stack TypeScript platform that runs both the public face and the daily operations of **Klinik Berkat Insani**, a healthcare clinic in Kotabaru, Kalimantan Selatan, Indonesia. A single codebase serves the marketing website, online appointment booking with layered anti-spam defenses, a WhatsApp follow-up workflow for staff, a waiting-room patient queue display, patient records management, and a complete admin CMS — all exposed through a type-safe tRPC API, persisted in Neon Postgres, shipped as one Node binary, and supervised in production by systemd units covering encrypted backups, restore drills, boot self-checks, and uptime watchdogs.

## Table of Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Architecture](#architecture)
- [Getting Started](#getting-started)
- [Project Structure](#project-structure)
- [API Reference](#api-reference)
- [Database Schema](#database-schema)
- [Security](#security)
- [Testing](#testing)
- [Deployment](#deployment)
- [SWOT Analysis](#swot-analysis)
- [Fact Verification & System Integrity](#fact-verification--system-integrity)
- [Adversarial & Threat Review](#adversarial--threat-review)
- [Recent Changes](#recent-changes)
- [Contributing](#contributing)
- [License](#license)

## Features

- **Public Landing Page** — Editorial clinic website with service showcase, visit preparation guide, Instagram embeds, and WhatsApp contact
- **Online Appointment Booking** — Schedule-aware form with service/date/time selection, multi-layer spam protection (CAPTCHA + honeypot + rate limiting), and consent tracking
- **Admin CMS Dashboard** — Full content management: clinic profile, service CRUD with ordering, media uploads (S3), user management with role-based access
- **WhatsApp Follow-Up System** — Draft messages with character metrics, clipboard copy, direct WhatsApp links, signature templates, and activity tracking
- **Patient Queue Management** — Dedicated queue system with public on-screen display (OSD), YouTube video integration, running text marquee, and admin controls (add/call/complete/skip/reset)
- **Patient Data Management** — Extended patient fields (NIK, birth date/place, address, religion, email, Instagram) with validated input schemas
- **Reporting** — Individual patient reports and aggregate appointment reports
- **Audit Logging** — All admin actions recorded with actor, action, entity, detail, and IP address
- **CAPTCHA Admin** — Toggle Cloudflare Turnstile on/off via admin panel

## Tech Stack

| Category                                 | Technology                | Version         |
| ---------------------------------------- | ------------------------- | --------------- |
| **Language**                             | TypeScript                | 7.0             |
| **Runtime**                              | Node.js                   | 26 (production) |
| **Frontend**                             | React                     | 19              |
| **Build Tool**                           | Vite                      | 8               |
| **Styling**                              | Tailwind CSS              | 4               |
| **UI Components**                        | shadcn/ui (Radix UI)      | 40+ primitives  |
| **Routing**                              | wouter                    | 3               |
| **Server State**                         | TanStack React Query      | 5               |
| **API Layer**                            | tRPC                      | 11              |
| **Validation**                           | Zod                       | 4               |
| **Server**                               | Express                   | 4               |
| **ORM**                                  | Drizzle                   | 0.45            |
| **Database**                             | PostgreSQL (Neon)         | 16+             |
| **LLM (optional)**                       | OpenRouter (`openai` SDK) | `:free` slugs   |
| **Distributed Rate Limiting (optional)** | ioredis / Redis           | 6               |
| **Auth**                                 | jose (JWT/HS256)          | 6               |
| **Testing**                              | Vitest                    | 5               |
| **Package Manager**                      | pnpm                      | 10              |

## Architecture

```mermaid
flowchart TD
    subgraph Client["Client (React + Vite)"]
        Pages["Pages<br/>Home · ClinicAdmin · QueueDisplay<br/>QueueAdmin · CaptchaAdmin · UsersAdmin"]
        Components["40+ shadcn/ui Components"]
        tRPCClient["tRPC React Query Client"]
    end

    subgraph Server["Server (Express + tRPC)"]
        Router["tRPC App Router<br/>37 procedures across 8 domains + 3 system"]
        Auth["Auth Middleware<br/>public · protected · admin"]
        AuditLog["Audit Logger"]
        RateLimiter["Rate Limiter<br/>(pluggable interface)"]
    end

    subgraph Data["Data Layer"]
        Drizzle["Drizzle ORM"]
        Postgres[("Neon Postgres<br/>13 tables")]
        S3["S3 / Forge Storage"]
    end

    subgraph Shared["Shared"]
        Types["Types · Constants<br/>Schedule · Errors"]
    end

    Pages --> tRPCClient
    tRPCClient -->|"type-safe RPC"| Router
    Router --> Auth
    Router --> AuditLog
    Router --> RateLimiter
    Router --> Drizzle
    Drizzle --> Postgres
    Router --> S3
    Client -.-> Shared
    Server -.-> Shared
```

**Monorepo structure**: `client/`, `server/`, `shared/`, `drizzle/` with path aliases (`@/`, `@shared/`) and end-to-end type safety from database schema to React components.

**Design patterns in use**: **Factory + Strategy** for the pluggable rate limiter (`rateLimiterFactory.ts` selects in-memory vs Redis), **Decorator** for the live delegate swap and for degradation fail-over (`DelegatingRateLimiter` forwards to the active backend; `RedisRateLimiter` forwards to the local limiter when Redis is unusable), **Observer** for degradation telemetry (`onDegraded` → `rateLimiterMetrics.ts` registry, exposed via `system.rateLimiterStatus`), **Registry** for per-limiter stats, **Repository** for all data access (`server/repositories/`), **Result** at the router boundary (`shared/result.ts` pure validation → `unwrapOrThrow` converts to a transport error only at the edge), and **versioned envelopes** for PII encryption key rotation.

## Getting Started

### Prerequisites

- **Node.js** 20+ (production runs Node 26)
- **pnpm** 10+
- **PostgreSQL 16+** (Neon; pooled `DATABASE_URL` for the app, `DATABASE_URL_UNPOOLED` for migrations)

### Installation

```bash
git clone https://github.com/nhasibuan/primecare-clinic-reimagined.git
cd primecare-clinic-reimagined
pnpm install
```

### Environment Setup

```bash
cp .env.example .env
# Edit .env with your database credentials and other configuration
```

See [`.env.example`](.env.example) for all available variables and their descriptions.

### Database Setup

```bash
# Generate and apply migrations (DATABASE_URL_UNPOOLED)
pnpm db:push
```

### Neon platform setup (CLI)

The project is declared in `neon.ts` (Postgres + two buckets: `a01` public_read,
`uploads` private) and reconciled by the Neon CLI:

```bash
npm i -g neon@latest            # or: npx neon@latest …
neon init -y --org-id org-lucky-art-57191199 \
  --project-id little-darkness-60964397 --branch production \
  --services postgres,object-storage
neon deploy                     # alias of `neon config apply`; prints "No changes" when in sync
neon env pull                   # DATABASE_URL, DATABASE_URL_UNPOOLED, AWS_* → .env.local
```

`neon init` preserves an existing `neon.ts`, writes only `.env.local` (gitignored)
and never touches the production env file — production reads
`/root/secrets/primecare.env` via systemd. `neon skills` needs Node ≥ 22.

The env contract each service needs is: Postgres → `DATABASE_URL` (pooled, app)
and `DATABASE_URL_UNPOOLED` (direct, migrations/dumps); Object Storage → the four
`AWS_*` vars Neon injects plus this app's `S3_BUCKET`, `S3_BUCKET_PRIVATE` and
`S3_PUBLIC_BASE_URL` (bucket names are app policy, not platform output).

### Importing existing (MySQL) data

The Neon cutover is schema-only until the historical rows are imported. The
importer is idempotent (ids preserved, `ON CONFLICT DO NOTHING`), re-encrypts PII
with the runtime key, and refuses to drop a row silently:

```bash
pnpm legacy:import -- --dir ./legacy-export --dry-run   # report rejects, write nothing
pnpm legacy:import -- --dir ./legacy-export --verify    # import + row-count verification
```

Full runbook (export SQL, evidence to keep, rollback): [`docs/MIGRATION_MYSQL_TO_NEON.md`](docs/MIGRATION_MYSQL_TO_NEON.md).

### Development

```bash
pnpm dev
# Server runs at http://localhost:3000
```

## Project Structure

```
├── client/                     # Frontend (React + Vite)
│   └── src/
│       ├── components/         # UI components + business components
│       │   └── ui/            # 40+ shadcn/ui primitives
│       ├── pages/             # Route pages
│       ├── hooks/             # Custom React hooks
│       ├── lib/              # tRPC client, utilities
│       └── contexts/         # Theme provider
├── server/                     # Backend (Express + tRPC)
│   ├── _core/                 # Server infrastructure
│   │   ├── index.ts           # Entry point, Express setup, security headers
│   │   ├── trpc.ts            # tRPC init, procedure definitions
│   │   ├── context.ts         # Request context (auth)
│   │   ├── systemRouter.ts    # Built-in system procedures
│   │   ├── heartbeat.ts       # Liveness heartbeat
│   │   ├── listenPort.ts      # Port resolution (production fails fast, never drifts)
│   │   ├── env.ts             # Environment validation
│   │   ├── oauth.ts           # OAuth callback handler
│   │   ├── cookies.ts         # Cookie helpers
│   │   ├── notification.ts    # Notifications
│   │   └── vite.ts            # Vite dev integration
│   ├── routers/               # tRPC app router split by domain
│   │   ├── index.ts           # Assembly point (7 domain sub-routers + system)
│   │   └── admin|appointments|auth|clinic|queueRouter.ts
│   ├── routers.ts             # Deprecated re-export shim for old imports
│   ├── repositories/          # Data access (appointment, clinic, queue, user)
│   ├── schemas/               # Shared Zod input schemas
│   ├── services/              # Pure validation (clinic schedule rules)
│   ├── db.ts                  # Database queries and business logic
│   ├── auditLog.ts            # Audit logging utility
│   ├── rateLimiter.ts         # Pluggable rate limiter interface
│   ├── redisRateLimiter.ts    # Redis sorted-set sliding-window limiter
│   ├── rateLimiterFactory.ts  # Selects limiter via REDIS_URL (local = fail-over target)
│   ├── rateLimiterMetrics.ts  # Per-limiter registry (Registry pattern)
│   ├── rateLimiterAlerts.ts   # Edge-triggered degradation emails
│   ├── encryption.ts          # AES-256-GCM field encryption (HKDF)
│   ├── appointmentRequest.ts  # Spam protection, rate limiting
│   ├── clinicSchedule.ts      # Schedule validation helpers
│   ├── turnstile.ts           # Cloudflare Turnstile CAPTCHA
│   ├── storage.ts             # S3/Forge presigned uploads
│   └── *.test.ts              # 24 test files (incl. README↔router contract)
├── shared/                     # Shared between client & server
│   ├── clinicSchedule.ts      # Schedule data (single source of truth)
│   ├── const.ts               # Constants, error messages
│   ├── _core/errors.ts        # Error class hierarchy
│   └── types.ts               # Re-exported schema types
├── drizzle/                    # Database schema & migrations
│   ├── schema.ts              # Full Postgres schema (13 tables)
│   ├── 0000–0009*.sql         # Migration files
│   └── meta/                  # Migration metadata
├── deploy/                     # Production systemd units
│   ├── primecare.service              # Main app service
│   ├── primecare-backup.service/.timer   # (backup timer retired after the Neon cutover)
│   ├── primecare-restore-drill.service/.timer  # Monthly restore drill
│   ├── primecare-watchdog.service/.timer       # Uptime watchdog
│   └── primecare-bootcheck.service            # Post-boot self-check
├── scripts/                    # Ops & maintenance scripts
│   ├── backfillPiiEncryption.ts
│   ├── restoreDrillCheck.mts
│   ├── setAdminPassword.mjs
│   ├── hashPassword.mjs
│   ├── verifyReadme.mjs       # Static README drift guard (pnpm docs:verify)
│   └── updateReadmeChanges.mjs # Regenerates the Recent Changes block
├── .env.example                # Environment template
├── LICENSE                     # MIT License
├── package.json
├── tsconfig.json
├── vite.config.ts
└── vitest.config.ts
```

## API Reference

All endpoints are served via tRPC at `/api/trpc`.

### Auth

| Procedure     | Type     | Auth   | Description                        |
| ------------- | -------- | ------ | ---------------------------------- |
| `auth.me`     | query    | public | Current authenticated user or null |
| `auth.logout` | mutation | public | Clear session cookie               |

### Schedule & CAPTCHA

| Procedure              | Type  | Auth   | Description                                |
| ---------------------- | ----- | ------ | ------------------------------------------ |
| `schedule.getSchedule` | query | public | Clinic operating hours (per poli, per day) |
| `captcha.getEnabled`   | query | public | Whether CAPTCHA is active                  |

### Appointments

| Procedure                              | Type     | Auth   | Description                                                                        |
| -------------------------------------- | -------- | ------ | ---------------------------------------------------------------------------------- |
| `appointments.create`                  | mutation | public | Submit appointment request (CAPTCHA + honeypot + rate limit + schedule validation) |
| `appointments.list`                    | query    | admin  | List all appointment requests                                                      |
| `appointments.updateStatus`            | mutation | admin  | Change status (new → contacted → closed)                                           |
| `appointments.listFollowUpActivities`  | query    | admin  | WhatsApp follow-up activity log (filterable)                                       |
| `appointments.recordFollowUpActivity`  | mutation | admin  | Record WhatsApp follow-up action                                                   |
| `appointments.signatureTemplate`       | query    | admin  | Current WhatsApp signature template (default for the draft dialog)                 |
| `appointments.updateSignatureTemplate` | mutation | admin  | Save WhatsApp signature template                                                   |
| `appointments.updatePatientData`       | mutation | admin  | Update extended patient data (NIK, DOB, address, etc.)                             |

### Admin

| Procedure             | Type     | Auth  | Description                                    |
| --------------------- | -------- | ----- | ---------------------------------------------- |
| `admin.listUsers`     | query    | admin | List all users (no password hashes)            |
| `admin.createUser`    | mutation | admin | Create a local user (username + password)      |
| `admin.updateUser`    | mutation | admin | Edit username, name, password, or role         |
| `admin.deleteUser`    | mutation | admin | Delete a local user (self/bootstrap/last-admin guarded) |
| `admin.promoteUser`   | mutation | admin | Promote user to admin (self-promotion blocked) |
| `admin.demoteUser`    | mutation | admin | Demote admin to user (last-admin guard)        |
| `admin.toggleCaptcha` | mutation | admin | Enable/disable CAPTCHA                         |

### Clinic Content

| Procedure              | Type     | Auth   | Description                                                         |
| ---------------------- | -------- | ------ | ------------------------------------------------------------------- |
| `clinic.publicContent` | query    | public | Clinic profile + published services                                 |
| `clinic.adminContent`  | query    | admin  | All services, media assets, signature template                      |
| `clinic.updateProfile` | mutation | admin  | Update clinic profile                                               |
| `clinic.saveService`   | mutation | admin  | Create/update service                                               |
| `clinic.scheduleRows`  | query    | admin  | All opening-hours rows (drafts included) for the schedule editor    |
| `clinic.saveSchedule`  | mutation | admin  | Upsert one opening-hours row (service + day); publishes immediately |
| `clinic.uploadMedia`   | mutation | admin  | Upload media asset (base64, max 5MB, rate-limited)                  |

### Assistant (SIPOLI)

| Procedure            | Type     | Auth   | Description                                                            |
| -------------------- | -------- | ------ | ---------------------------------------------------------------------- |
| `assistant.snapshot` | query    | public | Today's open poli (WITA) + FAQ chips for the chat panel                |
| `assistant.ask`      | mutation | public | Deterministic schedule answer, optionally paraphrased; 30 req/min per IP |

With `REDIS_URL` set (local `redis://127.0.0.1:6379` in this deployment), the
assistant gets a CAG cache (`server/cagCache.ts`), mirroring the Cloudflare
Worker in `/g/sipoli`:

- exact answers cached under `primecare:cag:ans:<epoch>:<date>:<sha1>`, TTL 6 h —
  the epoch and the WITA date are in the key, so a schedule edit or midnight
  makes stale replies unreachable without scanning keys. The hash is derived
  from recognized schedule terms plus the deterministic answer, not raw text;
- `ask_log` as a bounded stream `primecare:cag:ask` (`MAXLEN ~ 10 000`) carrying
  `day`, `intent`, `cached`, `llm`, `latency_ms`;
- the knowledge pack warmed under `primecare:cag:pack:<epoch>:<date>` (TTL 5 min).

Every cache call fails open to `shared/assistant/engine.ts`, so answers are
correct with or without Redis; `assistant.ask` only gains `cached`, `llm`, and
`model` fields. SIPOLI and the public schedule read the same published
database-backed schedule, with the static map as fallback. `clinic.saveSchedule`
bumps `primecare:cag:pack:ver`, which invalidates answers by key construction.
The user's question is never persisted or sent to an external provider: the
embedding layer sees only the deterministic schedule answer, and paraphrasing
receives only that answer plus the public knowledge pack.

### Paraphrase layer (optional, `OPENROUTER_API_KEY`)

`server/assistantParaphrase.ts` lets the model rewrite the deterministic answer;
it never decides the facts and does not send the user's question. Measured on
the free tier (2026-12-02):

- **Inline budget 4 s** (`PARAPHRASE_INLINE_BUDGET_MS`) for the model attempt.
  Past the budget, the handler returns the deterministic template with
  `llm: "deferred"` while the in-flight call finishes in the background and
  warms the cache. This caps model waiting, not total request latency: schedule,
  Redis, and embedding work happens outside this budget.
- **Fact gate** (`paraphraseIsSafe`): poli/day/time/number facts must appear in
  the same order as the template, polarity must survive ("tutup" may not become
  "buka"), and no new medical vocabulary. It rejected a real hallucination during verification
  ("…juga tersedia Minggu hingga Jumat…" — a day the template never mentioned).
- `emergency`, `medical`, `out_of_domain`, and `fallback` intents never reach the
  model (`llm: "skipped:intent"`).
- Kill switch: `ASSISTANT_PARAPHRASE=off`; without `OPENROUTER_API_KEY` the
  layer stays off entirely.
- **Model chain.** The primary is `OPENROUTER_MODEL`; on a retryable provider
  error (`timeout`, `rate_limit`, `unavailable`, `bad_response`) the next `:free`
  model is tried, ordered by context length high→low from the live catalog
  (`server/_core/openrouterCatalog.ts`, 24 h in-process cache, static snapshot as
  fallback) and ending at `openrouter/free`. Verified: `google/gemma-4-31b-it:free`
  (429) → `nvidia/nemotron-3-ultra:free` answered safely in 5.1 s.
  `OPENROUTER_FALLBACK_MODELS` pins a fixed chain instead. Fact violations do
  **not** retry another model — that would only spend more quota.
- **No embeddings.** `output_modalities=embeddings` matches **0 of 433** catalog
  models (free or paid), so there is no embedding endpoint to make the default; a
  semantic cache would need its own embedding source (local ONNX multilingual
  model, or Cloudflare Workers AI). LangCache is not provisioned on this Redis
  Cloud account (`GET /langcache` → 404), so it is not a free option here.
  Measure demand first with `pnpm cag:asklog` (volume, cached share, latency).

### Semantic cache (Redis Stack + Workers AI, optional)

`server/semanticCache.ts` adds the third CAG layer: identical wording hits the
string cache, and a *near-duplicate* question reuses an answer already given.

- Index `primecare:cag:vecidx:v2` over `primecare:cag:vec:v2:*` (RediSearch HNSW,
  FLOAT32, DIM 1024, COSINE). Each v2 entry carries the safe answer, `intent`,
  `templateHash` and lives 6 h; raw user questions are not stored.
- Embeddings: Cloudflare Workers AI `@cf/baai/bge-m3` (multilingual, 1024 dims;
  `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_AI_TOKEN`). The historical estimate was
  ≈ 0.017 neurons per short query. Only recognized intent, poli, and day terms
  are embedded; free-form user text is not sent. Existing v1 vector entries age
  out at their 6-hour TTL.
- **Threshold is 0.80, not 0.92.** V2 embeds canonical intent/poli/day terms,
  not raw question text. Earlier cosine measurements used raw questions and do
  not validate this representation; re-measure before tuning the threshold.
  Override with `SEMANTIC_CACHE_THRESHOLD`.
- **Cosine is not the safety net.** A hit is only served when the stored
  `templateHash` equals the deterministic answer just computed, so a vector match
  can never change poli, day, or hours — the score only decides whether the
  existing *wording* is worth reusing.
- Everything fails open: no token, no Redis module, or a slow embedding call
  means "no semantic hit" and the request takes the normal path.
- Ops prerequisites: `redis-stack-server` (plain `redis-server` 6.x has no search
  module, so vector index creation and KNN search are unavailable) and a Workers AI API token. The
  `cf` CLI OAuth token works for ad-hoc calls but expires within the hour, so it
  is not a production credential.

> **Historical deployment status (2026-12-03; v1 cache).** Reported live on this host: `redis-stack-server` 7.4.0-v8 on
> `127.0.0.1:6379` (loopback, 128 MB, no persistence; the plain `redis-server`
> 6.0.16 unit is disabled) and Workers AI `@cf/baai/bge-m3`. Measured in
> production: a fresh paraphrase costs **3–4 s**, the same answer asked another
> way is served in **0.14–0.19 s** with `llm: "semantic"`; `pnpm cag:asklog`
> shows the split (`ok` / `deferred` / `semantic`). These measurements predate
> the v2 canonical-query privacy change and must be re-measured before being
> treated as current.

> **Why a local instance (measured 2026-12-02).** The Redis Cloud Essentials
> database is pinned to `us-east-1`: RTT from this host is **242 ms**
> (`pnpm cag:probe`), which made the six-command rate limiter take **~1.47 s per
> call** and a cached answer ~240 ms — worse than the in-memory limiter and the
> CPU-only engine they replaced. Redis therefore runs on the VM itself
> (`redis-stack-server` 7.4.0-v8 since the semantic layer needs RediSearch;
> loopback only, `maxmemory 128mb`, no persistence): limiter 3 ms, cache
> reads/writes 0–3 ms, and the Cloud database stays available
> for control-plane work and the MCP server. Re-run `pnpm cag:probe` after any
> change to `REDIS_URL`.

### OpenRouter (optional LLM layer)

`server/_core/openrouter.ts` wraps the official `openai` SDK pointed at
`https://openrouter.ai/api/v1` (OpenRouter's documented TypeScript path). It is
**not** authoritative: `assistant.ask` computes the answer deterministically and
may only hand that sentence to the model for a rewrite (`server/assistantParaphrase.ts`,
budgeted at 4 s and gated by `paraphraseIsSafe`).

```bash
export OPENROUTER_API_KEY=sk-or-v1-...   # https://openrouter.ai/keys — never commit
pnpm openrouter:smoke "Balas satu kalimat: jam buka Poli Gigi?"
```

- Fail-fast `OpenRouterError` codes: `missing_key`, `auth`, `credits`,
  `rate_limit`, `unavailable`, `timeout`, `bad_response`, `request`.
- Free `:free` variants are capped at **20 req/min and 50 req/day** (1 000/day
  after a $10 top-up) and failed attempts count toward the cap — that is why the
  paraphrase chain only walks on provider errors and never on a fact rejection.
- SDK retries 408/429/5xx twice with backoff; calls time out after 30 s. The
  assistant passes `maxRetries: 0` so a request path never retries.
- Reasoning-capable free models return empty content below ~400 `max_tokens`
  (measured: 180 → `bad_response`); the paraphrase layer budgets 400.

### System

| Procedure                  | Type     | Auth   | Description                                                                             |
| -------------------------- | -------- | ------ | --------------------------------------------------------------------------------------- |
| `system.health`            | query    | public | Liveness probe (`{ ok: true }`)                                                         |
| `system.notifyOwner`       | mutation | admin  | Send a notification to the clinic owner                                                 |
| `system.rateLimiterStatus` | query    | admin  | Rate limiter telemetry: active backend, degradation count, last degradation per limiter |

### Queue

| Procedure              | Type     | Auth   | Description                              |
| ---------------------- | -------- | ------ | ---------------------------------------- |
| `queue.display`        | query    | public | Public OSD data (redacted patient names) |
| `queue.list`           | query    | admin  | Full queue entries                       |
| `queue.settings`       | query    | admin  | OSD settings                             |
| `queue.add`            | mutation | admin  | Add patient to queue                     |
| `queue.callNext`       | mutation | admin  | Call next patient                        |
| `queue.complete`       | mutation | admin  | Mark patient as done                     |
| `queue.skip`           | mutation | admin  | Skip patient                             |
| `queue.reset`          | mutation | admin  | Reset today's queue                      |
| `queue.updateSettings` | mutation | admin  | Update running text + YouTube URL        |

## Database Schema

13 Postgres tables (`clinicians` and `opening_schedules` are deprecated — retained for migration compatibility):

```mermaid
erDiagram
    users {
        int id PK
        varchar openId UK
        text name
        varchar email
        enum role "user | admin"
        timestamp createdAt
    }
    clinic_profiles {
        int id PK
        varchar name
        varchar tagline
        text address
        boolean captchaEnabled
    }
    clinicians {
        int id PK
        varchar name
        varchar specialty
        boolean isPublished
    }
    services {
        int id PK
        varchar name
        text summary
        int sortOrder
        boolean isPublished
    }
    media_assets {
        int id PK
        varchar storageKey UK
        text publicUrl
        enum category
        int uploadedBy FK
    }
    appointment_requests {
        int id PK
        varchar fullName
        varchar contactNumber
        varchar service
        varchar preferredDate
        enum status "new | contacted | closed"
        varchar nik
    }
    whatsapp_follow_up_activities {
        int id PK
        int appointmentRequestId FK
        enum messageStatus
        int finalDraftLength
        int recordedBy FK
    }
    whatsapp_signature_templates {
        int id PK
        varchar content
        int updatedBy FK
    }
    queue_entries {
        int id PK
        int queueNumber
        varchar patientName
        varchar poli
        enum status "waiting | serving | done | skipped"
        int appointmentRequestId FK
    }
    opening_schedules {
        int id PK
        int clinicianId FK
        int serviceId FK
        varchar dayLabel
    }
    osd_settings {
        int id PK
        varchar runningText
        varchar youtubeUrl
    }
    audit_logs {
        int id PK
        int actorId FK
        varchar action
        varchar entityType
        varchar entityId
        text detail
        varchar ipAddress
    }

    users ||--o{ media_assets : uploads
    users ||--o{ whatsapp_follow_up_activities : records
    users ||--o{ audit_logs : performs
    appointment_requests ||--o{ whatsapp_follow_up_activities : has
    appointment_requests ||--o| queue_entries : queued_as
    clinicians ||--o{ opening_schedules : has
    services ||--o{ opening_schedules : has
```

## Security

This application implements **defense-in-depth** with multiple security layers:

| Layer                      | Implementation                                                                                                                                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **CAPTCHA**                | Cloudflare Turnstile on appointment form (admin-toggleable)                                                                                                                                                                                                                                                        |
| **Honeypot**               | Hidden `website` field silently drops automated submissions                                                                                                                                                                                                                                                        |
| **IP Rate Limiting**       | True sliding window, 3 requests / 60s per IP (pluggable `RateLimiter` interface) — enforced before the outbound CAPTCHA call; upgrades to a shared Redis-backed limiter when `REDIS_URL` is set, and **fails over** to the per-instance limiter if Redis is unusable (the quota is never removed, only un-sharded) |
| **Upload Rate Limiting**   | 20 uploads / 5 min per user (same pluggable interface)                                                                                                                                                                                                                                                             |
| **Input Validation**       | Zod schemas on all tRPC inputs with regex patterns                                                                                                                                                                                                                                                                 |
| **RBAC**                   | Three procedure levels: `public`, `protected`, `admin`                                                                                                                                                                                                                                                             |
| **Audit Logging**          | All admin mutations recorded with actor, action, entity, IP (queue resets include deleted-row count); **every admin PII read is logged** (`patient.read`, deduplicated per actor/10-minute window for list screens)                                                                                                |
| **Media Visibility**       | Two buckets: public-read imagery and a private document bucket. `/manus-storage/{key}` is an allowlist over `media_assets`; private objects require an admin session and are served as `private, no-store`                                                                                                         |
| **CSP**                    | Strict Content-Security-Policy headers                                                                                                                                                                                                                                                                             |
| **Security Headers**       | `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, HSTS, Referrer-Policy, Permissions-Policy                                                                                                                                                                                                              |
| **Local accounts** | Username + scrypt hash per user in `users`, managed at `/admin/users`. Hashes never leave the server (the list exposes `hasPassword` only). The env `ADMIN_USERNAME`/`ADMIN_PASSWORD_HASH` pair remains bootstrap/recovery and is immutable in the panel |
| **OAuth + JWT**            | HS256 session tokens with 30-day expiry (`SESSION_TTL_MS`); session cookie is `__Host-` prefixed in production (plus SameSite=Lax and HttpOnly)                                                                                                                                                                    |
| **Staff sign-in (Auth0)**  | Optional OIDC sign-in on top of the local accounts: authorization code + PKCE, `state` bound to a `__Host-` cookie, identity read from `/userinfo` over TLS, and an **allowlist that fails closed** (`AUTH0_ALLOWED_EMAILS` / `AUTH0_ALLOWED_DOMAIN`) — an empty allowlist means nobody, because a tenant is not an access list. Signs in through the same session cookie, so every protected procedure and the audit log are unchanged |
| **PII Encryption at Rest** | AES-256-GCM (HKDF-derived key) for full name, phone, notes, NIK, birth place/date, address, email, and queue patient names — columns widened for envelopes, fail-fast required in production (`ALLOW_PLAINTEXT_PII=true` overrides with a loud warning)                                                            |
| **Production Validation**  | Fail-fast startup rejects default JWT*SECRET, missing PII_ENCRYPTION_KEY, and missing Neon Object Storage settings (`AWS*\*`, `S3_BUCKET`) — the app can no longer boot "healthy" with dead uploads                                                                                                                |
| **Data Minimization**      | No clinical notes stored; patient names redacted on public OSD                                                                                                                                                                                                                                                     |
| **Request Tracing**        | Unique `x-request-id` on every request for log correlation                                                                                                                                                                                                                                                         |

## High availability

[`docs/HIGH_AVAILABILITY.md`](./docs/HIGH_AVAILABILITY.md) describes the two-host topology, the split of duties between primary and standby, what HA does and does not cover (**the database is still a single point of failure**), and the cutover runbook with rollback. Provisioning a second host is one idempotent script: `deploy/provision-primecare-host.sh`.

Database backups are separate from failover: `deploy/primecare-pg-backup.sh` dumps Neon daily (encrypted, verified), and `deploy/primecare-pg-restore-drill.sh` proves the archive restores into a scratch database every month — row counts compared, PII decryption checked.

## Due diligence

[`docs/DUE_DILIGENCE.md`](./docs/DUE_DILIGENCE.md) is the reviewable version of everything above: provider plans and the exact thresholds where each one breaks, data inventory and retention, what failover does and does not cover (it covers the application, **not** the database), the risk register with triggers, and the decisions behind the architecture — including the ones that were reversed after they failed in production.

It also lists what is *not* verified: Neon CU-hour consumption, Auth0 MAU, Vercel bandwidth, and the cold-start drill.

## Testing

```bash
pnpm test          # Run all tests (vitest run)
pnpm check         # TypeScript type checking
pnpm docs:verify   # Fail when README claims drift from the codebase
pnpm docs:changes  # Regenerate the README "Recent Changes" block
```

**381 tests passing, 2 environment-dependent failures, and 1 skipped across 43 test files**, covering:
*(Latest local run; the skip is `server/turnstile.secret.test.ts`, which only runs when `TURNSTILE_SECRET_KEY` is in the environment.)*

- Role resolution and admin management logic
- Rate limiter behavior (window expiry, eviction; in-memory and Redis sorted-set)
- Assistant CAG cache (epoch/date keying, TTLs, fail-open, degradation breaker)
- Paraphrase fact gate (invented times/days, polarity flips, new medical advice) and inline-budget deferral
- Semantic cache guard (template-hash match, similarity floor, fail-open) and Workers AI embeddings
- Appointment request validation (honeypot, note normalization, rate limits)
- CAPTCHA verification (Turnstile token + secret resolution)
- WhatsApp follow-up constraints, message metrics, and activity tracking
- Database degradation handling
- Auth logout and cookie clearing
- Local auth routes (login, password hashing)
- PII encryption envelopes (AES-256-GCM, capacity contracts)
- Rate limiter degradation observability (metrics registry, observer hook)
- Rate limiter degradation alerting (episode edge-triggering, cooldown, kill switch)
- Rate limiter fail-over (Redis outage keeps enforcing the local quota; recovery returns to the shared window)
- Production listen-port discipline (fails fast instead of binding another port)
- README ↔ router contract (documented procedure count and per-table endpoint list)
- Schedule validation (client + server)

## Deployment

> 📋 **Deploying to production?** Read [`DEPLOYMENT_ROLLOUT.md`](./DEPLOYMENT_ROLLOUT.md) first — the new server refuses to start without `PII_ENCRYPTION_KEY`, and migration `0009` must run before encrypted writes.

### Health endpoints

Two endpoints, two jobs — mixing them is what makes failover slow:

| Endpoint | Touches the database? | Use it for |
| --- | --- | --- |
| `GET /livez` | **No** | Failover routing and "is the site alive" monitors. Answers in milliseconds even when Neon is cold; `Cache-Control: no-store`. |
| `GET /healthz` | Yes (`SELECT 1`) | Deep monitor only. Returns **503** when the database is unreachable. Never on the failover decision path, or a cold database becomes "the primary is down" and the backup waits for the same database. |

Both carry `runtime` (`"vps"` or `"vercel"`) and `build` (the commit from `GIT_SHA`, falling back to `VERCEL_GIT_COMMIT_SHA`, else `"unknown"`), so a monitor can tell "we are running on the backup" from "we are on the primary", and a release gate can compare the commit that is actually serving with the one it just deployed:

```bash
curl -s https://example.com/livez | jq -r .runtime   # vps  → primary
curl -s https://example.com/healthz | jq -r .build   # abc123 → matches the deploy
```

### Staff sign-in (Auth0)

Optional OIDC login on `/login`, created by Auth0's MCP onboarding tool as the `PrimeCare` application (regular web, authorization code + PKCE). The password form stays as the recovery route.

| Variable | Value |
| --- | --- |
| `AUTH0_DOMAIN` | `dev-kinrda1eg5t0oyqt.jp.auth0.com` |
| `AUTH0_CLIENT_ID` / `AUTH0_CLIENT_SECRET` | from the Auth0 application |
| `AUTH0_CALLBACK_URL` | `https://www.berkatinsani.id/api/auth0/callback` — must be listed verbatim under *Allowed Callback URLs* |
| `AUTH0_ALLOWED_EMAILS` | comma-separated allowlist, e.g. `berkatinsani2000@gmail.com` |
| `AUTH0_ALLOWED_DOMAIN` | optional: any verified address at this domain |

The check fails closed: with both empty, nobody signs in through Auth0. An address that already belongs to an **admin row in `users`** is also accepted, so a colleague can be granted SSO by editing their record instead of redeploying — the lookup can only recognise an existing admin, never promote one, and a failed lookup counts as "no".

**The started login survives a lost cookie.** `/start` writes `{verifier, next}` to Redis (`auth0:state:<state>`, 30 min) *and* sets the `__Host-` cookie; the callback accepts either, and consumes the server-side record on read so a replayed callback finds nothing. Before this, a browser that dropped the cookie turned a working SSO into "sesi login tidak cocok" — that was the observed production failure, not a theoretical one. Without Redis the cookie remains the only carrier. `/start` and `/callback` are rate-limited per IP (10 and 20 per minute).

`/api/auth0/status` reports whether the tenant is configured (the login page uses it to decide whether to show the button). Leaving the variables empty on the Vercel mirror is deliberate: the backup serves the public site, and staff sign-in belongs on the primary.

### Failover and monitoring

Two endpoints and two backups, each doing one job:

| Layer | What it is | Job |
| --- | --- | --- |
| **Primary** | This VM, behind the Cloudflare Tunnel (no public IP, no open HTTP port) | serve everything |
| **Backup (writes)** | `primecare-clinic-reimagined.vercel.app`, same code and the same Neon database | keep accepting appointment submissions while the VM is down |
| **Fallback (reads)** | `primecare-fallback.pages.dev` — one static page, no API, no data | tell the visitor what is happening and hand them WhatsApp |

**A retried submission is stored once.** The browser generates an idempotency key per attempt (`client/src/lib/idempotency.ts`) and reuses it if the request has to be sent again; the server stores it under a unique index and returns the existing row with `duplicate: true` instead of writing a second request. That covers the timeout-then-retry case — the exact case a failover creates — and a patient double-tapping the button. A client that sends no key at all (an older cached bundle, a script) does not get a free pass: the server derives one from the submission itself (`h:` + SHA-256 of name, phone, service, date, time), so the same person asking for the same slot is still one record.

**The limiter follows the runtime.** On the VM it is the shared Redis window (3 ms loopback). A serverless function has no loopback Redis, so `server/postgresRateLimiter.ts` keeps the counter in `rate_limit_hits` — one row per key per fixed window, bumped with an atomic upsert, pruned by the limiter itself. Without it, three submissions per process would be no limit at all once the platform runs several warm instances. The fixed window allows a boundary burst of up to 2× the limit; the CAPTCHA and honeypot sit in front of it.

**Monitors (UptimeRobot, free plan, alerts by email):**

| Monitor | Target | Alerts when |
| --- | --- | --- |
| situs hidup | `/livez`, keyword `"ok":true` | the keyword is missing |
| masih di VPS | `/livez`, keyword `"runtime":"vps"` | traffic is being served by the backup |
| backup hidup | `…vercel.app/livez` | the backup itself is down |
| halaman utama | `/` | the page stops answering |
| database | `/healthz` — every **60 minutes**, not 5 | deep check fails (503) |

The database monitor is slow on purpose: each probe wakes Neon, and the free plan's 100 CU-hours do not survive a five-minute poll.

**Drill (monthly).** Stop the app, not the tunnel, and watch the backup take over:

```bash
systemctl stop primecare
curl -s https://example.com/livez | jq -r .runtime      # vps  → nothing, connection fails
curl -s https://primecare-clinic-reimagined.vercel.app/livez | jq -r .runtime   # vercel
systemctl start primecare
```

**Automatic failover (live).** `worker/failover.js` sits on `www.berkatinsani.id/*` and does the switch without a human: it proxies to the VM, and on 5xx, network failure or a 12 s timeout it replays the same request against the mirror, tagging the answer `x-served-by: vercel` and `x-failover-reason: …`. `x-served-by: vps` means the primary answered.

Three details that are load-bearing:

- **A second hostname.** The Worker forwards to `origin.berkatinsani.id`, not to the public name: a Worker that owns a hostname and fetches it re-enters itself (`error 1042`). The tunnel carries both hostnames, and `origin.` is never routed anywhere else.
- **The body is cloned before the first attempt.** A request body can be read once; without the clone, a POST that fails over reaches the mirror empty and turns into a validation error instead of a recorded submission.
- **Fail open is on** (`request_limit_fail_open: true` on the route). If the Worker's daily request quota runs out, Cloudflare bypasses it and the site keeps coming straight from the VM — failover disappears, the site does not. `wrangler deploy` resets that flag to `false` (it is not expressible in `wrangler.toml`), so deploy through `pnpm worker:deploy`, which re-applies it and reads it back.

Measured, not assumed — `pnpm drill:failover` stops the app and reports:

```
baseline            runtime=vps     served-by=vps
after stop          runtime=vercel  served-by=vercel   (1 s)
homepage            status=200
POST appointments   400 "Verifikasi keamanan diperlukan…"  ← the app answered, body intact
after start         runtime=vps                        (4 s)
```

Everything the drill touches is restored on exit, including on Ctrl-C.

**Quarterly:** `pnpm drill:coldstart --i-accept-downtime` stops the app long enough for Neon to suspend, then times the first deep request — the one case where a healthy VM can look dead to the Worker.

To refresh the static fallback after editing `fallback-site/`:

```bash
pnpm fallback:deploy   # stamps the commit into the page footer, then verifies it
```

### Build

```bash
pnpm build
# Client → dist/public/ (Vite, with code splitting)
# Server → dist/index.js (esbuild, ESM)
```

### Start

```bash
NODE_ENV=production node dist/index.js
```

Two startup behaviours matter operationally:

- **Port discipline**: production binds `PORT` (default 3000) or **refuses to start** (`server/_core/listenPort.ts`). Development alone scans forward for a free port. Silently binding another port would leave the reverse proxy and the deploy health check talking to a _previous_ process — a false-green deploy that serves nothing.
- **Exit codes**: a failed startup logs one structured `component: "startup"` line and exits non-zero, so systemd's restart policy and the post-boot self-check both see a real failure instead of a clean-looking shutdown.

### Vercel (serverless deployment)

The same Express application also runs as a Vercel function:
`server/_core/app.ts` exports `createApp()`, `server/_core/index.ts` is the VM
entry (systemd + Cloudflare Tunnel), and `server/vercelEntry.ts` is bundled by
`scripts/buildVercelEntry.mjs` into `api/index.js` — the function entry.
Bundling is required because the repo is ESM (`"type": "module"`) while the
server code uses extensionless TS imports, which Vercel's Node builder emits
verbatim and Node cannot resolve; the bundle inlines our modules and leaves only
`node_modules` imports, exactly like the VM build. `vercel.json` builds the
client with Vite, serves `dist/public` statically, and rewrites `/api/*`,
`/healthz` and `/manus-storage/*` to the function — there is no second
implementation to drift.

Live mirror: **https://primecare-clinic-reimagined.vercel.app**

```bash
vercel link --project primecare-clinic-reimagined   # once
vercel --prod
```

What differs from the VM deployment:

- **No loopback Redis.** Leave `REDIS_URL` unset: rate limiting falls back to the
  in-process limiter and the CAG caches become no-ops (every layer fails open by
  design). Point it at a managed Redis in the function's region to restore them.
- **No systemd units.** The watchdog, monthly restore drill, boot self-check and
  backup timers remain on the VM; Vercel Cron can only call HTTP routes.
- **Environment is mandatory.** Every variable `validateProductionEnv()` checks
  (`DATABASE_URL`, `JWT_SECRET` ≥ 32 chars, a PII key, the storage settings, an
  admin identity) must exist in the project's environment or the function
  refuses to boot.
- **No Cloudflare Tunnel needed**: Vercel terminates TLS and serves the domain
  itself, so `cloudflared` and the `www` redirect stay on the VM path only.

The VM remains the production deployment (it owns the systemd timers, the tunnel
and the local Redis); the Vercel project is the serverless mirror of the same
code.

### Production Operations (systemd)

The `deploy/` directory ships production systemd units — the app is supervised, backed up, and self-checked without manual intervention:

| Unit                                         | Schedule | Purpose                                                            |
| -------------------------------------------- | -------- | ------------------------------------------------------------------ |
| `primecare.service`                          | always   | Main application service                                           |
| `primecare-pg-backup.service` + `.timer`     | daily    | Encrypted Postgres dump → verified → emailed (needs a **Postgres 18 client**: `/usr/lib/postgresql/18/bin` on Debian, `/usr/pgsql-18/bin` from PGDG on RHEL — the script resolves either path, or set `PG_BIN`) |
| `primecare-backup.service` + `.timer`        | retired  | MySQL backup — superseded by the Postgres pair above               |
| `primecare-restore-drill.service` + `.timer` | monthly  | Automated restore drill (verifies backups are actually restorable) |
| `primecare-watchdog.service` + `.timer`      | periodic | Uptime watchdog                                                    |
| `primecare-bootcheck.service`                | on boot  | Post-boot self-check of the production stack                       |

A separate [`dependencies.yml`](.github/workflows/dependencies.yml) workflow runs the same gate on dependency PRs and on a weekly sweep (new advisories are published against unchanged lockfiles), and [`readme-changes.yml`](.github/workflows/readme-changes.yml) keeps the [Recent Changes](#recent-changes) block below current on every push to `main`.

**Hardened service account & secrets location.** `primecare.service` runs as the unprivileged `primecare` user (not root) and loads its environment from `/root/secrets/primecare.env` (mode 600, outside the deploy working tree), which systemd reads as root and injects — the service user never reads the file. The repository's `.env` is local-development only (`VITE_*` plus a dev database/keys), is gitignored, and is never the production source. Node runs from `/opt/primecare/node` because the toolchain under `/root` (mode 700) is not reachable by the service user. The effect: a repository write (a compromised dependency, or a bad deploy) can neither read the secrets nor gain root.

### Continuous Deployment (GitHub Actions → VM)

Production deploys are triggered by pushes to `main` (or a manual `workflow_dispatch`) via [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml):

1. **verify** job — pinned pnpm 11.29.2, `pnpm install --frozen-lockfile` → `pnpm check` → `pnpm test` → `pnpm docs:verify` → classified `pnpm audit --prod --audit-level=high` → `pnpm build`. High/critical production findings block deployment; recognized registry failures are explicitly marked degraded with a GitHub warning.
2. **deploy** job — on a green gate, SSHes into the production VM and runs [`scripts/deploy.sh`](scripts/deploy.sh): `git reset --hard origin/main` → `pnpm install --frozen-lockfile` → `pnpm build` → `systemctl restart primecare` → poll `/healthz`.

`deploy.sh` refuses to run over a dirty working tree, treats HTTP 200/503 on `/healthz` as "serving" (a database outage must not trigger a code rollback), and **auto-rolls-back** to the previously running commit if the app fails to come up. Every attempt appends one line to `/var/log/primecare-deploy.log` (UTC timestamp, `result`, prev/new commit, health code, `trigger=ci|manual`), so each deploy — including CI-triggered ones — is traceable on the VM independently of the Actions UI.

**Required repository secrets** (Settings → Secrets and variables → Actions): `DEPLOY_SSH_KEY` (private key for VM SSH), `DEPLOY_HOST` (VM public IP — not the proxied domain), `DEPLOY_USER`.

> ⚠️ **State as of 2026-12-10: history is restored, one commit is ahead of `main`.** `/g/primecare-clinic-reimagined` is a git checkout again (`main` tracking `origin/main`, plus `ops/pg-backup-client-path` carrying the Postgres-client fix and the documentation corrections). The running bundle is still `3a16807` — 7 commits behind `main` and behind the Vercel mirror (`91b5632`) — so a rebuild or restart would change what is served. Until the local commit is upstream, `deploy.sh` refuses at its `merge-base` check (by design); after it lands, `git checkout main && git reset --hard origin/main` and deploy deliberately, then compare `/livez.build` on both hosts.

**Deploy-key hardening**: the deploy public key in the VM's `authorized_keys` is restricted with `command=".../deploy.sh",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty`, so it can only ever run the deploy script — never an arbitrary shell, port/agent forward, or PTY.

GitHub is the single source of truth: the VM mirrors `origin/main` and carries no local commits.

### Production Environment Variables

| Variable                                      | Required | Description                                                                                                                                                                                                                                  |
| --------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                | ✅       | Neon pooled Postgres connection string                                                                                                                                                                                                       |
| `JWT_SECRET`                                  | ✅       | ≥ 32 char random secret (not the dev default)                                                                                                                                                                                                |
| `OWNER_OPEN_ID` + `OAUTH_SERVER_URL`          | ✅\*     | OAuth path (owner OpenID + provider URL). \*Required unless `ADMIN_USERNAME` + `ADMIN_PASSWORD_HASH` are set                                                                                                                                 |
| `ADMIN_USERNAME` + `ADMIN_PASSWORD_HASH`      | —        | Self-hosted admin login (scrypt hash from `scripts/hashPassword.mjs`); satisfies the auth requirement without OAuth                                                                                                                          |
| `AWS_ENDPOINT_URL_S3`                         | ✅       | Neon Object Storage endpoint (S3-compatible)                                                                                                                                                                                                 |
| `AWS_REGION`                                  | ✅       | Bucket region                                                                                                                                                                                                                                |
| `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` | ✅       | Object storage credentials (scoped to the bucket)                                                                                                                                                                                            |
| `S3_BUCKET`                                   | ✅       | Public-read bucket for site imagery (`neon.ts`)                                                                                                                                                                                              |
| `S3_BUCKET_PRIVATE`                           | —        | Private bucket for documents. Unset ⇒ document uploads are refused (fail-closed) and a boot warning is emitted                                                                                                                               |
| `S3_PUBLIC_BASE_URL`                          | —        | Stable public base URL (`https://<endpoint>/<bucket>`) used instead of presigning public reads                                                                                                                                               |
| `TURNSTILE_SECRET_KEY`                        | ✅       | Cloudflare Turnstile secret                                                                                                                                                                                                                  |
| `PII_ENCRYPTION_KEY` / `PII_ENCRYPTION_KEYS`  | ✅       | ≥ 32 chars each; AES-256-GCM key ring for patient PII. Launch without it only with `ALLOW_PLAINTEXT_PII=true` (warns loudly)                                                                                                                 |
| `REDIS_URL`                                   | —        | Optional; enables the shared Redis-backed rate limiter for multi-instance deployments. If Redis becomes unreachable the limiter **fails over** to the local per-instance quota (never fail-open) and emails ops once per degradation episode |
| `OPENROUTER_API_KEY`                          | —        | Optional; enables the LLM paraphrase layer (`server/_core/openrouter.ts`). Never commit.                                                                                                                                                     |
| `OPENROUTER_MODEL`                            | —        | Optional; OpenRouter model slug, default `nvidia/nemotron-3-ultra-550b-a55b:free`                                                                                                                                                            |

> ⚠️ **Never** set `TURNSTILE_ALLOW_TEST_KEY` in production — it bypasses CAPTCHA verification.
>
> ⚠️ **Never** set `ALLOW_PLAINTEXT_PII=true` in production except as a short-lived migration measure — it stores patient NIK and contact data unencrypted.

### Health Check

```
GET /healthz → { status: "ok", db: "connected", timestamp: "..." }
                { status: "degraded", db: "unavailable", ... }  (503)
```

## SWOT Analysis

### Strengths

- **End-to-End Type Safety & Contract Integrity**: Strict TypeScript 7 + tRPC 11 + Zod 4 + Drizzle 0.45 ensures compile-time and runtime validation spanning database entities to React UI components.
- **Multi-Tiered Defense-in-Depth**: Six defensive layers protect public endpoints, ordered cheapest-first: honeypot, sliding-window IP rate limiting (bounding even the outbound CAPTCHA call, and failing over to a local quota instead of vanishing when Redis is unavailable), pure-function schedule validation, Cloudflare Turnstile CAPTCHA, authenticated upload throttling, and hardened HTTP security headers (CSP, HSTS, X-Frame-Options).
- **Privacy-by-Design Architecture**: Strict data minimization avoids persisting clinical diagnosis notes in the web layer; patient names are dynamically redacted on public waiting-room displays, and WhatsApp follow-up logs preserve only telemetry/metadata. Sensitive PII columns are AES-256-GCM encrypted at rest with fail-fast production enforcement.
- **Comprehensive Immutable Audit Trail**: Admin actions (user role alterations, queue resets, clinic profile updates, media uploads) are recorded with actor ID, entity reference, mutation detail, and remote IP address.
- **Self-Healing Production Operations**: Neon point-in-time restore and branching, an uptime watchdog, post-boot self-checks, and a CI production-audit gate.
- **Robust Automated Verification**: 384 cases across 43 files (381 passing, 2 environment-dependent failures, 1 skipped) provide high confidence in scheduling logic, role guards, fail-over and fail-closed behaviour, production port discipline, encryption envelopes, ciphertext capacity, PII key-ring rotation, limiter degradation observability, degradation alerting, and the README↔router contract.

### Weaknesses

- **Operational Dependency for Distributed Rate Limiting**: The Redis-backed limiter shares quota across instances but depends on a reachable Redis. **Addressed 2026-10-15**: an outage now fails _over_ — `RedisRateLimiter` delegates to the process-local sliding window (`fallback`, wired by the factory), so each instance keeps enforcing 3 requests / 60 s per IP instead of the previous fail-open behaviour that removed the limit altogether. Residual: while Redis is down the quota is per instance (N instances ⇒ N× the quota) and Redis health remains a dependency for _shared_, not total, protection.
- **Runtime Version Gap Between CI and Production**: CI typechecks, tests and builds on Node 22 while production runs Node 26, so a Node-26-only behaviour would first be exercised on the VM. (Related drift resolved 2026-10-15: the redundant `devDependencies.pnpm` entry requesting pnpm 12 was removed, leaving `packageManager: pnpm@10.4.1` as the single source of truth — the mismatch only invited lockfile churn, since no script invokes that binary.)
- **Platform & Vendor Coupling**: **Storage resolved 2026-11-30** — uploads/reads use the generic S3 API (`server/storage.ts`), so Neon Object Storage, MinIO or any S3-compatible store works. Residual: the OAuth callback still speaks the Manus exchange protocol; the self-hosted admin login is the fallback when OIDC is undesirable.
- **Storage Proxy Scope (resolved 2026-11-30)**: `/manus-storage/*` now looks the key up in `media_assets` before signing (unknown ⇒ 404), so it is no longer a generic presigner; the dev-only `readFile` fallback is gone. Residual: a public-read bucket still means "anyone with the URL can read it" — that is the intended semantics for brand imagery, and documents are routed to `S3_BUCKET_PRIVATE` (refused when unset).
- **Static Clinic Schedule (resolved 2026-11-30)**: `schedule.getSchedule` now reads `opening_schedules` (joined to `services`/`clinicians`, published rows only) and falls back to `shared/clinicSchedule.ts` only when the table is empty or unreachable. `clinic.saveSchedule` (admin) upserts one service/day row and publishes immediately. The admin schedule editor lives in **Klinik → Jadwal praktik** (`ClinicAdmin.tsx`) and calls `clinic.scheduleRows` / `clinic.saveSchedule`. Residual: the static map still feeds the client-side appointment-form validation, so a brand-new poli/day only appears in the public week view until the form validation is refreshed too.
- **Plaintext PII Residuals Outside Encrypted Columns**: The remaining plaintext columns are low-sensitivity (`agama`, `instagramUrl`, doctor/poli labels) — but backup security still reduces to PII encryption-key custody. Key rotation is now supported (2026-10-03): `PII_ENCRYPTION_KEYS` ring (first key encrypts, retired keys kept for decryption), `scripts/rotatePiiKey.ts` re-encryption tooling, and the rotation/break-glass runbook in `SECRETS_RECOVERY.md`.

### Opportunities

- **Official WhatsApp Business Platform (Cloud API)**: Transition from desktop URI links (`wa.me`) to verified template messaging with automated webhooks and bi-directional status tracking.
- **Rate-Limiter Observability & Degradation Handling**: Implemented — every degradation event is counted via an Observer hook (`onDegraded` → `rateLimiterMetrics.ts` registry) and exposed to admins through `system.rateLimiterStatus` (backend, degradation count, last event per limiter). Degradation alerting implemented 2026-10-06: the first failure of each episode emails the ops address via the shared alert channel (`rateLimiterAlerts.ts` — edge-triggered, 30-minute reminders while failures continue, 5-minute process-wide cooldown; disable with `RATE_LIMITER_ALERTS_DISABLED=true`). Fail-over implemented 2026-10-15: while Redis is unusable each instance keeps enforcing its own window, so an outage costs quota _scope_ rather than the limit itself. Next: managed Redis with automatic failover so the local limiter stays a rare fallback.
- **Indonesian UU PDP Compliance Hardening**: Extend encryption coverage to backups and add explicit consent logs and patient data deletion workflows on top of the existing field-level AES-256-GCM.
- **PWA & Offline Queue Display**: Enable Progressive Web App caching and service workers for the clinic waiting-room TV display to survive intermittent internet drops.
- **Key Management Maturity**: Implemented 2026-10-03 — PII key rotation via the `PII_ENCRYPTION_KEYS` ring (decryption tries each key in order; `v1:` envelope retained), `scripts/rotatePiiKey.ts` idempotent re-encryption, and the rotation/break-glass runbook in `SECRETS_RECOVERY.md`. Next: versioned envelopes beyond `v1:` and multi-admin recovery.

### Threats

- **Regulatory Penalties (Indonesian Personal Data Protection Law / UU PDP No. 27/2022)**: Storage of sensitive identity data (NIK, birth details) carries strict liability; any unauthorized database exposure poses severe compliance and legal risks.
- **Single Owner Bootstrap Vulnerability**: Administrative root privileges rely on a single environment variable (`OWNER_OPEN_ID`); loss or compromise of this identity provider credential locks or jeopardizes admin control.
- **Third-Party Infrastructure Outages**: Concurrent dependency on Cloudflare Turnstile, YouTube OSD embeds, and external OAuth means third-party downtime degrades critical user journeys.
- **Healthcare Operational Impact**: Incorrect queue states or missed follow-ups directly affect real-world clinical operations and patient care continuity.
- **Documentation Drift**: The README previously carried stale dependency versions and test counts for multiple release cycles — a leading indicator that operational runbooks can silently diverge from the system they describe unless verification is automated. Confirmed again on 2026-10-15, when the fact table still claimed **30** tRPC procedures while the assembled router exposed **32**. Mitigation now: the static guards (`pnpm docs:verify`) run inside the deploy gate, a runtime contract test (`server/readmeFacts.test.ts`) holds the documented procedure count and per-endpoint tables to the real router, and the [Recent Changes](#recent-changes) block regenerates itself from git history on every push to `main`.

### Strategic Initiatives Matrix

| Strategy                            | Focus                        | Action Item                                                                                                                                                                                                     |
| ----------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SO (Strengths + Opportunities)**  | Type Safety & WhatsApp API   | Leverage end-to-end Zod schemas to build fully automated, typed WhatsApp Cloud API outbound queues.                                                                                                             |
| **ST (Strengths + Threats)**        | Audit Trail & PDP Compliance | Extend audit logging to patient PII read events, demonstrating regulatory accountability under UU PDP.                                                                                                          |
| **WO (Weaknesses + Opportunities)** | Redis Rate Limiting          | Observability and alerting implemented, and degradation now fails over to the local limiter (2026-10-15) rather than fail-open; next: managed Redis failover so the fallback stays exceptional.                 |
| **SO (Strengths + New)**            | Release-Gate Integrity       | Every documented claim that can be derived from code (versions, table/test counts, procedure count, endpoint tables) is guarded in CI, so drift blocks a deploy instead of misleading an operator mid-incident. |
| **WT (Weaknesses + Threats)**       | Encryption & Key Recovery    | `fullName`/`note`/queue names encrypted; key rotation implemented (`PII_ENCRYPTION_KEYS` ring + `rotatePiiKey.ts`) — exercise the rotation runbook on schedule and keep key storage isolated from backups.      |

---

## Fact Verification & System Integrity

A codebase verification pass was executed against the live repository on **2026-10-02**, re-verified **2026-10-03** after the security remediation (session TTL, PII key rotation, README drift guard), re-run **2026-10-15** against the commit this README describes (rate-limiter fail-over, port discipline, expanded release gate), independently re-run on **2026-10-17** (`vitest run`, `tsc --noEmit`, `pnpm docs:verify`, procedure-count recount), and re-derived on the production host on **2026-12-10** — which is when the backup row below was found to be false, the drill was actually executed, and the deploy/provenance row was added. Values below carry the date they were last measured:

| Claim / Specification                      | Target in Codebase                          | Verification Method                                                                   |     Status      | Notes                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------- | :-------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unit & Integration Tests**               | 381 passing, 2 environment-dependent failures, 1 skipped (43 files) | `vitest run` | ⚠️ **Environment-dependent** | Latest local run: 381 passed, 2 failed, 1 skipped. Failures were the build-stamp HEAD lookup under the worktree and the live Turnstile dummy-token request returning `internal-error`; the skipped case requires `TURNSTILE_SECRET_KEY`. |
| **Type Checking**                          | Strict TypeScript 7                         | `tsc --noEmit`                                                                        | ✅ **Verified** | 0 errors across frontend and backend modules.                                                                                                                                                                                                                                                                                                |
| **Production Build**                       | Client + Server bundles                     | `pnpm build`                                                                          | ✅ **Verified** | Vite client bundle (`dist/public/`) and esbuild ESM server (`dist/index.js`) generate cleanly.                                                                                                                                                                                                                                               |
| **Database Schema**                        | 13 Postgres tables                          | `drizzle/schema.ts`                                                                   | ✅ **Verified** | Exactly 13 tables: `users`, `clinic_profiles`, `clinicians` (deprecated), `services`, `media_assets`, `appointment_requests`, `whatsapp_follow_up_activities`, `whatsapp_signature_templates`, `queue_entries`, `opening_schedules` (deprecated), `osd_settings`, `audit_logs`, `rate_limit_hits`.                                                              |
| **tRPC API Procedures**                    | 40 API procedures (37 domain + 3 system)    | `server/routers/`                                                                     | ✅ **Verified** | 37 procedures across 8 domain sub-routers (`schedule`, `captcha`, `auth`, `appointments`, `clinic`, `queue`, `admin`, `assistant`) plus the system router (`health`, `notifyOwner`, `rateLimiterStatus`). Counted from the assembled `appRouter` and asserted against this table by `server/readmeFacts.test.ts`.                            |
| **Rate Limiter Design**                    | Pluggable interface, fail-over degradation  | `server/rateLimiter.ts`, `server/redisRateLimiter.ts`, `server/rateLimiterFactory.ts` | ✅ **Verified** | In-memory **true sliding window** (per-key event logs, bounded memory, LRU-style eviction) plus a Redis sorted-set adapter sharing identical semantics; `REDIS_URL` selects the distributed one via the factory, which keeps the local limiter as its fail-over target — a Redis outage degrades the quota's _scope_, never its _existence_. |
| **Security Headers**                       | CSP, HSTS, X-Frame-Options                  | `server/_core/securityHeaders.ts` (+ test)                                            | ✅ **Verified** | Policy extracted from `app.ts` into a pure, unit-tested function. `frame-ancestors 'none'` now asserted alongside `X-Frame-Options: DENY`; `X-Powered-By` disabled. Image origins are **derived from `S3_PUBLIC_BASE_URL`** — the old policy named `https://*.manus.space`, a host that stopped existing when storage moved to Neon, so a redirect from `/manus-storage/*` would have been CSP-blocked silently. |
| **Unknown paths**                          | 404 for anything the app does not declare   | `server/_core/routePolicy.ts` (+ test, incl. drift vs `App.tsx`)                      | ✅ **Verified** | The SPA used to answer 200 for every path, so monitors on `/cart`, `/wp-admin`, `/register` stayed green and crawlers indexed a soft-404. Declared routes still render with 200; everything else is served the shell with **404**. API paths that reach the fallback now return JSON 404, never HTML. |
| **Offsite backup copy**                    | archive leaves the host                     | `deploy/primecare-pg-backup.sh` → `scripts/uploadBackup.mjs` (s3) or ssh               | ⚠️ **PARTIAL** | Adapter chain, first success wins: S3 verifies the object by reading it back (size + sha256); ssh copies to the HA standby and compares size. **S3 writes are blocked from this host's egress** — `403` HTML from `awselb/2.0` for curl, the AWS SDK and the `neon` CLI alike, while the same credential writes `200` from the standby — so the copy lands on the standby and the daily email is labelled `offsite degraded`. Platform-side, not a credential: see DUE_DILIGENCE §9 item 11. |
| **Mirror build drift**                     | failover serves the same build              | `deploy/primecare-build-drift.sh` + `.timer` (daily 08:00)                            | ✅ **Verified, and currently alerting** | Compares `/livez` build ids on primary and mirror, logs to `/root/primecare-build-drift.log`, emails on mismatch or unreachable. First run: primary `3a16807` vs mirror `91b5632` → alert sent. |
| **PII Encryption**                         | AES-256-GCM field encryption                | `server/encryption.ts` + repositories                                                 | ✅ **Verified** | HKDF-SHA256 key derivation, `v1:` versioned envelope, pass-through when unconfigured, fail-fast enforced in production; columns widened (migration 0009) and envelope-capacity contract-tested. Key-ring rotation supported (`PII_ENCRYPTION_KEYS`, first key primary).                                                                      |
| **Production Operations**                  | systemd units                               | `deploy/`                                                                             | ✅ **Verified** | `primecare.service`, daily encrypted backup timer, monthly restore-drill timer, uptime watchdog timer, and post-boot self-check service all present.                                                                                                                                                                                         |
| **Encrypted Backup & Restore**             | daily dump → AES-256 → proven restore       | `primecare-pg-backup.timer`, `primecare-pg-restore-drill.timer`                        | ✅ **Verified 2026-12-10** | Archive `primecare-2026-12-09T173855Z.dump.gpg`: 13,021 B, sha256 `b95f74c2…54bbd`, 48,253 B decrypted, 133 TOC entries, 14 tables with data. Drill: 10 compared tables matched production row-for-row, 7 PII fields decrypted, 0 unreadable, scratch DB dropped. `/root/restore-drill-report.txt`; both emails `SENT http=200`. **The 2026-12-08 claim was false at the time**: the first run failed with `/usr/lib/postgresql/18/bin/pg_dump: No such file or directory` and no archive existed. Fixed by installing `postgresql18` (PGDG, `/usr/pgsql-18/bin`) and making both scripts resolve the client path. |
| **Deploy Provenance**                      | push to `main` → release gate → VM          | `.github/workflows/deploy.yml`, `scripts/deploy.sh`                                   | ❌ **NOT VERIFIED** | The production working tree has no `.git`, so `deploy.sh` (`git fetch` / `git reset --hard`) cannot run there and `pnpm build` cannot stamp `dist/build-sha`. The serving build `3a16807` is 7 commits behind `main` (`91b5632`), and the Vercel mirror already runs `91b5632` — same database, newer code. Restore history before trusting the gate. |
| **Release Gate**                           | typecheck, tests, README, audit, build      | `.github/workflows/deploy.yml`                                                        | ✅ **Verified** | The deploy workflow runs typecheck, tests, README checks, classified production audit, and build before SSH. High/critical audit findings fail; recognized registry failures emit `AUDIT_INFRA_ERROR` warnings. OSV-Scanner adds PR-diff and weekly/full lockfile scans in `.github/workflows/dependencies.yml`.                                                                                                                 |
| **Startup Port Discipline**                | production binds `PORT` or refuses to start | `server/_core/listenPort.ts`                                                          | ✅ **Verified** | 5 unit tests cover the decision table: preferred port free → bind; taken in production → throw with remediation guidance; taken in development → scan forward. Startup failures exit non-zero.                                                                                                                                               |
| **Dependency Versions**                    | `package.json`                              | manifest inspection                                                                   | ✅ **Verified** | TypeScript 7.0.2, Vite 8.4.2, Vitest 5.1.2, Drizzle 0.45.4, tRPC 11.36.8, React 19, Node 26 runtime; single integrity-pinned package-manager (`pnpm@11.29.2`) with pnpm settings in `pnpm-workspace.yaml`. The three `@trpc/*` packages are pinned **exactly**, not with `^`: `@trpc/react-query` peer-requires `@trpc/client` and `@trpc/server` at the identical version, so a floating specifier re-creates the skew Dependabot #24 shipped (client/server 11.32.2 against adapter 11.28.5). |
| **Fail-over Rate Limiting**                | Redis outage keeps the local quota          | live dev server + `dead REDIS_URL`                                                    | ✅ **Verified** | With `REDIS_URL` pointed at a closed port, `appointments.create` answered 4× within the window: attempts 1–3 passed the limiter, attempts 4–5 were rejected **429 TOO_MANY_REQUESTS**, and the log recorded `failing over to the local limiter` — i.e. the quota survives the backend outage.                                                |
| **Production Port Discipline (behaviour)** | second instance refuses to start            | two `node dist/index.js` processes on one port                                        | ✅ **Verified** | First instance served; second exited **1** with `Port 3459 is already in use. Refusing to start in production…` instead of silently binding 3460.                                                                                                                                                                                            |

---

## Adversarial & Threat Review

A comprehensive adversarial security evaluation identified the following threat vectors, exploit pathways, and mitigation controls:

### 1. Automated Flooding & Resource Exhaustion (DoS / Spam)

- **Threat Vector**: Malicious bots flooding `appointments.create` to saturate database storage, lock clinic queue numbers, and exhaust staff follow-up capacity.
- **Attack Surface**: Publicly accessible tRPC mutation `appointments.create`.
- **Adversarial Bypasses**:
  - Rotating IP pools (residential proxies) bypass the single-IP rate limit (3 requests / 60 seconds).
  - Programmatic headless browsers executing JavaScript can solve or bypass CAPTCHA if `captchaEnabled` is toggled off by an administrator.
  - **Denial of protection via the limiter's own dependency**: under the previous fail-open policy, stalling or blackholing Redis removed the per-IP limit outright while the form kept answering — an availability-first design that doubled as a way to disable the last line of defence. **Mitigated 2026-10-15**: the limiter now fails over to the process-local sliding window, so an attacker can at most shard the quota (N instances ⇒ N×), never remove it.
- **Mitigation & Hardening**:
  - Multi-layered filter: Hidden honeypot trap (`website` input field) silently drops non-human submissions without error reflection.
  - Strict Zod validation on Indonesian phone format (`08...` or `+62...`), date format (`YYYY-MM-DD`), and clinic schedule slot limits.
  - Recommended enhancement: Implement proof-of-work (PoW) or phone number OTP verification prior to queue ticket confirmation.

### 2. Administrative Privilege Escalation & Account Takeover

- **Threat Vector**: Compromise of an admin session or unauthorized role elevation leading to data exfiltration or clinic defacement.
- **Attack Surface**: `admin.promoteUser`, `admin.demoteUser`, and session cookies.
- **Defensive Safeguards Evaluated**:
  - **Self-Promotion Guard**: `admin.promoteUser` rejects requests where target ID matches current user ID.
  - **Last-Admin Lock**: `admin.demoteUser` checks the total active admin count before allowing demotion, preventing accidental lockout.
  - **Cookie Security**: Auth cookies utilize `HttpOnly`, `SameSite=Lax`, and `__Host-` prefix in production.
- **Remaining Risk**: Single root owner bootstrap via `OWNER_OPEN_ID`. If the OAuth provider issues a hijacked OpenID token matching this value, full administrative takeover occurs. Additionally, HS256 session tokens previously carried a **1-year expiry** — mitigated 2026-10-03: session JWTs and cookies now use `SESSION_TTL_MS` (**30 days**) across `sdk.ts`, `localAuth.ts`, `oauth.ts`, and `devAuth.ts`. Session-key rotation remains future work.

### 3. Patient Data Privacy & Compliance (Indonesian UU PDP No. 27/2022)

- **Threat Vector**: Unauthorized exfiltration of patient identification records (NIK, birth dates, full addresses, WhatsApp numbers) via SQL injection or unauthorized admin database dumps.
- **Attack Surface**: `appointment_requests` and `queue_entries` tables.
- **Defensive Safeguards Evaluated**:
  - Drizzle ORM uses parameterized SQL queries throughout, effectively mitigating classic SQL injection.
  - Public On-Screen Display (`queue.display`) strictly masks patient names (e.g., "A**_ B_**") and excludes phone numbers and NIK.
- **Remaining Risk**: Patient PII (names, contacts, NIK, demographics, notes, queue names) is encrypted at rest (AES-256-GCM); the residual attack surface is key custody — database dumps contain ciphertext only as strong as PII encryption-key protection, plus the low-sensitivity `agama`/`instagramUrl` plaintext columns. Rotation support added 2026-10-03: `PII_ENCRYPTION_KEYS` comma-separated ring (first entry encrypts, decryption tries each key), `scripts/rotatePiiKey.ts` re-encrypts all PII columns idempotently, procedure documented in `SECRETS_RECOVERY.md`. **Encrypted backups are only as safe as the key**: anyone holding both a backup and the key reads everything — key storage must be isolated from backup storage.

### 4. Public Waiting Room Display (OSD) Tampering & XSS

- **Threat Vector**: Malicious actor altering `osd_settings.youtubeUrl` or `osd_settings.runningText` to display phishing links, offensive media, or execute Stored XSS on the clinic TV.
- **Attack Surface**: `queue.updateSettings` mutation and `QueueDisplay.tsx` rendering.
- **Defensive Safeguards Evaluated**:
  - `queue.updateSettings` is strictly protected by `adminProcedure` middleware.
  - YouTube URL is sanitized using regex parsing for valid 11-character video IDs.
  - React JSX auto-escapes string content in the marquee running text, preventing DOM-based script injection.

### 5. Dependency Supply Chain Audit

- **Audit path**: pinned pnpm 11.29.2 runs the production-only advisory query. The workflow distinguishes high/critical findings from recognized registry/API failures; unknown command failures remain blocking.
- **Independent scan**: SHA-pinned OSV-Scanner compares lockfile results on pull requests and publishes weekly/full scan results to GitHub code scanning. It adds transitive lockfile coverage but is not a CycloneDX SBOM scan and does not reliably reveal bundled packages or runtime reachability.
- **Remediation**: documented exact `pnpm-workspace.yaml` overrides address the high advisories observed on 2026-12-31 (`mysql2`, `parse5` through parser parents, and `es-toolkit`). Other patched floors remain there. Review override diffs carefully; production installs use `--frozen-lockfile`. See [`docs/dependency-audit-gate.md`](docs/dependency-audit-gate.md) for run status meanings, coverage limits, and operator steps.

### 6. Documentation & Operational Drift (New)

- **Threat Vector**: Stale runbooks and README claims (dependency versions, test counts, table inventories) silently diverge from the deployed system, causing operators to trust wrong rollback/verification steps during incidents.
- **Evidence**: Prior to this refresh, the README listed TypeScript 5.9 / Vite 7 / Vitest 2 (actual: 7.0.2 / 8.3.1 / 5.0.2), claimed 14–15 test files (actual: 18), named two tables that do not exist (`clinic_schedules`, `presigned_urls`) while omitting two that do (`clinicians`, `opening_schedules`), and documented none of the backup/restore/watchdog systemd units.
- **Mitigation**: Implemented 2026-10-03 — `scripts/verifyReadme.mjs` (run via `pnpm docs:verify`) fails when README claims drift: dependency versions vs `package.json`, drizzle table count vs `drizzle/schema.ts`, test-file count vs the vitest include set, and test-count badge vs body. Extended 2026-10-15 — the guard runs inside the **deploy gate** (not only on dependency PRs, whose path filter never saw source changes), the API surface is covered by a runtime contract test (`server/readmeFacts.test.ts` walks the assembled `appRouter`), and the change log regenerates itself (`scripts/updateReadmeChanges.mjs` + `.github/workflows/readme-changes.yml`). The fact-verification table above is dated and reproducible.

### 7. Storage Proxy: Presigning Scope (Resolved 2026-11-30)

- **Threat Vector (historical)**: `/manus-storage/*` presigned a **GET for any storage path supplied as the URL key** and 307-redirected to it. Any visitor who learned a key could read that object.
- **Exploit Pathway (historical)**: `GET /manus-storage/<key>` → 307 redirect. Keys are `clinic/<userId>/<fileName>_<8-hex suffix>`; enumeration was hard, but no allowlist or authz check existed.
- **Impact Assessment (historical)**: the credential could read the whole branch bucket, and a document uploaded as `category: document` would have been permanently public.
- **Mitigation (2026-11-30)**: the route is now an allowlist — the key must exist in `media_assets`, otherwise 404 (checked before any signing). Visibility follows the category: public imagery redirects to the stable URL; `document` requires an authenticated admin session, is served from `S3_BUCKET_PRIVATE`, and is sent with `Cache-Control: private, no-store`. Uploads of private categories are refused when that bucket is unset (`server/mediaPolicy.ts`, fail-closed).
- **Residual**: images that were uploaded before this change live in the public bucket and remain readable at their stable URL (they are public by design). Documents uploaded before a private bucket existed must be re-uploaded; the proxy will not sign them from the private bucket. Test coverage: `server/mediaPolicy.test.ts` (policy) and the storage-path allowlist is exercised manually — no automated HTTP test yet.

### 8. Availability & Deployment Integrity (New)

- **Threat Vector**: A deploy that reports success while the new code never actually serves — or a crash on boot that looks like a clean shutdown — leaves the clinic on stale (or no) code while every dashboard stays green.
- **Attack/Accident Surface**: startup port selection, process exit codes, and the `deploy.sh` health check.
- **Pathways found**:
  - **Port drift**: the previous "scan forward for a free port" behaviour applied to production too. A surviving old process on 3000 pushed the new build to 3001, and the health check then received HTTP 200 from the _old_ process — `deploy.sh` recorded `result=SUCCESS` for a build that served nothing.
  - **Swallowed startup failure**: `startServer().catch(console.error)` exited **0** on failure. systemd's restart policy sees a clean exit, so a misconfigured release could sit dead with no restart and no alert.
- **Mitigation (2026-10-15)**: production binds `PORT` or refuses to start with remediation guidance (`server/_core/listenPort.ts`, covered by `server/listenPort.test.ts`); development alone scans forward. Startup failures now log one structured `component: "startup"` line and exit non-zero, so systemd restarts and `deploy.sh` rolls back.
- **Residual Risk**: `deploy.sh` deliberately accepts HTTP **503** as "serving" (a database outage must not trigger a code rollback), so a DB outage coinciding with a broken build can still produce a green audit line; the watchdog and boot self-check monitor the process, not query results.

## Recent Changes

<!-- recent-changes:start -->

_Auto-generated from the last commits on `main` by `pnpm docs:changes` — do not edit by hand._

- `dce6035` · 2026-12-21 · perf(cache): cache publicContent + public schedule 60 min to cut Neon wakes
- `608d3b2` · 2026-12-19 · fix(uptime): exclude DEEP deep-check lines from uptime/incident counts
- `eb2c926` · 2026-12-14 · fix(watchdog): probe /livez routinely, /healthz deep check 6-hourly alert-only
- `8e1c629` · 2026-12-13 · feat(home): add MCU tab before Farmasi dan Apotek
- `8ce6704` · 2026-12-13 · fix(home): include Keluarga Berencana in hero strip service list
- `33f81df` · 2026-12-13 · feat(home): add Keluarga Berencana tab before Farmasi dan Apotek
- `1211688` · 2026-12-13 · fix(home): add Vaksinasi to hero strip service list
- `8c4eca1` · 2026-12-13 · fix(home): Vaksinasi tab body; rename Apotek tab to Farmasi dan Apotek
- `e87791c` · 2026-12-13 · feat(home): add Vaksinasi tab before Apotek with its own copy and image
- `307227d` · 2026-12-13 · feat(home): Apotek copy; complete per-tab toast copy for all four tabs
<!-- recent-changes:end -->

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/your-feature`)
3. Run tests (`pnpm test`), type checking (`pnpm check`) and the docs guard (`pnpm docs:verify`)
4. Format code (`pnpm format`)
5. Commit with descriptive messages
6. Open a pull request

If your change moves any number the README states (dependency versions, table or test counts, procedures), update the README in the same commit — or run `pnpm docs:changes` for the change log — and let `pnpm docs:verify` prove it. A stale README fails the release gate.

## License

[MIT](./LICENSE) © 2026 Klinik Berkat Insani Contributors
