# Due diligence — Klinik Berkat Insani (PrimeCare)

*Reviewed 2026-12-06 against commit `fdd5b1b` on the production VPS, the Vercel
mirror, the Neon project, the Cloudflare zone and the Auth0 tenant. Every
number below was read from the running system, not from documentation. Items
that could not be verified are marked **UNVERIFIED** and left open.*

*Re-reviewed **2026-12-10** on the VPS itself, after the daily backup was found
in `failed` state and the restore report this file cited turned out not to
exist. The backup and restore rows below were rewritten from artefacts produced
that day — `/root/restore-drill-report.txt`, `/root/backups/pg/`, the notify
log and `journalctl -u primecare-pg-backup`. Anything not re-derived in that
pass is still marked **UNVERIFIED**. The same pass found the VPS working tree
had **no `.git` at all**; history was restored the same day, with the backup and
documentation fix as one commit on `ops/pg-backup-client-path` (one commit ahead
of `main`). The running bundle is still `3a16807` — see §9 items 7–8.*

## 1. Scope and method

| Area | How it was checked |
| --- | --- |
| Application | `pnpm test` — **measured 2026-12-10**: 367 passing / 1 skipped across 41 files from the production checkout (the skip is `server/turnstile.secret.test.ts`, gated on `TURNSTILE_SECRET_KEY`); 365 / 2 failing / 1 skipped in a tree exported without `.git` (the two build-stamp tests shell out to `git rev-parse`) · `tsc --noEmit` (0 errors) · `docs:verify` (passes) |
| Runtime | `/livez` and `/healthz` on both deployments, `systemctl`, `journalctl` |
| Data | `information_schema` on Neon, row counts, index list, encryption code path |
| Edge | Cloudflare API: zone routes, tunnel ingress, DNS records |
| Email | `primecare-notify.log` (Resend delivery), UptimeRobot monitor list |
| Failover | `scripts/drillFailover.sh`: app stopped, traffic observed switching, app restored |
| Identity | Auth0 Management API (client settings), audit log, `users` table |

## 2. Topology

Since 2026-12-08 there are **two hosts** behind the edge: `vm-33-253-rockylinux`
(primary, its own tunnel `primary`) and `vm-17-99-ubuntu` (standby, tunnel
`origin`). The Worker tries primary → standby → Vercel and labels the answer with
`x-served-by`. Operations timers (watchdog, weekly report, backup, drill) run on
the primary only, so a standby cannot duplicate alerts or race a backup. See
`docs/HIGH_AVAILABILITY.md`.

```
Visitor ── Cloudflare (DNS + proxy) ── Worker primecare-failover ──┬── origin.berkatinsani.id ── cloudflared ── VPS node:3000
                                                                   └── (failover) primecare-clinic-reimagined.vercel.app
VPS (Neon Postgres 18, ap-southeast-1) ── same database ── Vercel function (same code)
Static fallback: primecare-fallback.pages.dev (no API, no data)
Identity: Auth0 tenant dev-kinrda1eg5t0oyqt (OIDC, PKCE, public client)
```

* Worker route: `www.berkatinsani.id/*` → `primecare-failover`, `request_limit_fail_open: true` (verified via API).
* `berkatinsani.id/*` → `sipoli` (a different application; **`fail_open` is false there** — its quota exhaustion would return Error 1027 for that host).
* Apex `berkatinsani.id` is a 301 to `www`; no Worker owns it.
* `/api/auth0/*` and `/api/auth/*` are pinned to the primary — an auth flow is stateful and must not be split across deployments.

## 3. Third parties, plans and the exact points where they break

| Provider | Plan | Included | What happens at the limit | Verified |
| --- | --- | --- | --- | --- |
| Cloudflare (DNS, proxy, Worker, Tunnel) | Free | 100,000 Worker requests/day, 10 ms CPU/request, unlimited tunnel | Worker stops; **fail-open means traffic goes straight to the VPS** — site up, failover lost | Worker route + fail_open read from API; quota behaviour from docs |
| Vercel | **Hobby** | 100 GB transfer, 1M invocations, 4 CPU-h **and non-commercial use only** | Plan paused for 30 days on overage; commercial use violates ToS | Deployments observed; **ToS interpretation UNVERIFIED** (it is policy, not an API) |
| Neon | Free | 1 GB storage, **100 CU-hours/month**, 2 CU max, scale-to-zero after 5 min (fixed on Free) | Connections drop and new ones are refused: **both deployments fail together** | **Measured**: `pg_postmaster_start_time()` = 2026-11-29 07:26 UTC, i.e. the compute has been up **10 d 10 h without suspending**. The endpoint reports `suspend_timeout_seconds: 0` (never) and the API refuses to change it (`412 modifying the suspend interval is not permitted on this account`). At 0.25 CU minimum the earlier estimate was ≈182 CU-h/month against 100 allowed, "on course to run out mid-cycle" — that was arithmetic (0.25 CU × 730 h), not usage. The project's own counters, read 2026-12-10, say `compute_time_seconds = 202,710` (≈56 h) and `active_time_seconds = 750,335` since 2026-11-28: **≈14 CU-h used, ≈40 CU-h/month at 0.25 CU**, i.e. inside the allowance. The two numbers disagree on duty cycle (uptime says never suspended, the counter implies it was idle ~73% of the time); the counter is what the plan bills, so treat quota exhaustion as **real but unquantified**, not imminent |
| Auth0 | Free | 25,000 MAU, unlimited social, 5 orgs, MFA available | Login blocked when MAU exceeded | Tenant in use; MAU count **UNVERIFIED** |
| Resend | Free | 3,000 emails/month, 100/day | Sends fail (alerts lost) | `SENT http=200` in the notify log |
| UptimeRobot | Free | 50 monitors, 5-minute interval, email alerts | No alerts | 5 monitors present, status 2 |

**Consequence of sharing one database:** the failover protects against *application*
failure, not *data* failure. Neon down = both main and backup are down. That
is a deliberate scope limit and must be stated to the clinic, not hidden.

## 4. Data protection

| Data | Where | Protection | Retention |
| --- | --- | --- | --- |
| Appointment requests (name, phone, service, date, optional ≤600-char note) | Neon `appointment_requests` | AES-256-GCM envelopes for PII columns (`server/encryption.ts`); key in env only | Until staff close the request; no automatic purge |
| Patient demographics added later (NIK, DOB, address, email, Instagram) | Same table, encrypted | Same envelope scheme | Same |
| Admin identities | `users` | scrypt hashes (local), Auth0 subject for SSO; **`users.email` is stored in plaintext** | Until removed |
| Audit trail | `audit_logs` | Plaintext, includes actor, action, IP | No purge policy |
| Uploads | Neon Object Storage (S3-compatible) | Public bucket for marketing media, private bucket for documents gated by an admin session | Not verified |

* Data minimisation is real: no clinical notes, no diagnosis, no PHI beyond contact details in the booking form.
* Lawful basis and consent: the form records `consentedAt`; the consent text itself lives in the UI.
* **UU PDP note:** Indonesia's PDP law applies to the clinic as data controller. Under the current design the clinic is the controller, the VPS/Neon/Cloudflare are processors, and no data-processing agreement is in place with any of them (free tiers do not offer one). This is a legal gap, not an engineering one.
* Sub-processors to disclose on the clinic site: Cloudflare, Vercel (Hobby), Neon, Auth0, Resend, UptimeRobot.

## 5. Availability and recovery

| Property | Value | Evidence |
| --- | --- | --- |
| Failover detection | response-based (5xx / network / 12 s timeout) | `worker/failover.js` |
| Measured failover | **1 s** | `scripts/drillFailover.sh` |
| Measured recovery | **3–4 s** after `systemctl start` | same drill |
| Writes during failover | accepted; idempotent (client key, or derived from content) | 400 captcha response from the mirror proves the body is intact |
| RPO | 0 for committed writes (single database); otherwise **6 h** (Neon free-tier history retention), ≤24 h once the daily archive is the oldest copy | `history_retention_seconds: 21600` on the production branch; backups row above |
| RTO (app process) | seconds | drill |
| RTO (host loss) | hours — rebuild from git + Neon | untested |
| Backups | **Working since 2026-12-10; the 2026-12-08 "fix" never executed.** `primecare-pg-backup.sh` dumps Neon with `pg_dump 18 -Fc`, encrypts (AES-256, passphrase from the vault), verifies by decrypting and parsing with `pg_restore --list`, prunes to 14, and emails the outcome; daily ~02:35 via `primecare-pg-backup.timer`. The monthly drill creates a scratch database on Neon, restores the newest archive, compares row counts, proves PII still decrypts, then drops it. **What actually happened:** the rewritten script's first scheduled run (2026-12-09 02:38) failed with `/usr/lib/postgresql/18/bin/pg_dump: No such file or directory` — it hard-coded the Debian client path, no Postgres 18 client was installed on this host, and **no dump had ever been produced**. Fixed 2026-12-10: `postgresql18` installed from PGDG (`/usr/pgsql-18/bin`) and both scripts now resolve `pg_dump`/`pg_restore`/`psql` from the Debian path, the PGDG path or `PG_BIN` | Archive `primecare-2026-12-09T173855Z.dump.gpg`: 13,021 B, sha256 `b95f74c2…54bbd`, 48,253 B decrypted, 133 TOC entries, 14 tables with data (13 app tables + `drizzle.__drizzle_migrations`); `/root/restore-drill-report.txt` **PASS** — 10 compared tables matched production row-for-row, 3 appointment envelopes / 7 PII fields decrypted, 0 unreadable, scratch DB dropped; notify log `SENT http=200` for both "PrimeCare backup OK" and "PrimeCare restore drill: PASS"; the **unattended** 02:30 timer run then produced a third archive on its own (`kept=3`, `SENT http=200`, next fire 2026-12-11 02:32). **Off-site copy added 2026-12-10**: an adapter chain (S3 read-back verify, else `scp` to the HA standby with a size check) runs after local verification — the S3 leg is currently unauthorized (see §9 item 11), so copies land on the standby and the daily email is labelled `offsite degraded` |
| Cold start | Neon suspends when idle; first query pays the wake-up | **UNVERIFIED** — `drillColdStart.sh` exists but has not been run |

## 6. Security controls (as built)

* **Staff sign-in**: Auth0 OIDC, authorization code + PKCE (public client, no secret), `state` stored server-side in Redis and additionally in a `__Host-` cookie, single-use, 30-minute TTL; identity read from `/userinfo` over TLS; `iss` host compared exactly.
* **Allowlist fails closed**: `AUTH0_ALLOWED_EMAILS` / `AUTH0_ALLOWED_DOMAIN`, plus any address whose `users` row is already an admin. An empty allowlist means nobody.
* **Session**: HS256 JWT, 30 days, `__Host-` cookie (HttpOnly, Secure, SameSite=Lax, no Domain). No revocation list.
* **Unknown paths answer 404** (`server/_core/routePolicy.ts`, with a drift test against `client/src/App.tsx`): declared client routes render with 200, anything else is served the SPA shell with **404**, and API-shaped paths get JSON 404 instead of HTML. Before this the app answered 200 for every path, which is why eleven monitors on `/cart`, `/wp-admin`, `/register` never fired (see §9 item 12).
* **Security headers are a tested value, not middleware** (`server/_core/securityHeaders.ts`): image origins are derived from `S3_PUBLIC_BASE_URL` instead of a remembered host, `frame-ancestors 'none'` is asserted alongside `X-Frame-Options: DENY`, and `X-Powered-By` is disabled.
* **Public write endpoint**: Turnstile CAPTCHA (admin-toggleable), honeypot, 3 requests/60 s per IP (Redis on the VPS, Postgres in serverless), Zod validation, server-side schedule re-validation, idempotency.
* **Auth endpoints**: 10 `/start` and 20 `/callback` requests per minute per IP.
* **Admin surface**: tRPC `adminProcedure`, audit log for every mutation and every PII read.
* **Headers**: CSP, HSTS, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy, Permissions-Policy.
* **Secrets**: `/root/secrets/primecare.env` (0600) on the VPS; Vercel environment variables; nothing in git (`.env*` ignored).

Known gaps, in priority order: no MFA requirement, no session revocation, single-email allowlist (account takeover is the only key), `users.email` plaintext, no rate limit on the login form beyond 5/min (local auth).

## 7. Cost model

Current monthly cost: **$0**. The model is not "free", it is "free until one of
five thresholds is crossed", and the thresholds are: 25k MAU (Auth0),
100 CU-hours (Neon), 100k Worker requests/day (Cloudflare), 100 emails/day
(Resend), and the Vercel Hobby commercial-use clause. Crossing the Neon limit
takes the whole service down; crossing the Worker limit removes failover;
crossing the Vercel clause removes the backup. None of these are monitored
automatically today.

## 8. Risk register

| # | Risk | Likelihood | Impact | Mitigation now | Trigger to act |
| --- | --- | --- | --- | --- | --- |
| R1 | Vercel Hobby non-commercial clause enforced | Medium | Backup removed | Documented; Pages fallback exists | Vercel email/pause notice |
| R2 | Neon 100 CU-hour exhausted | Medium | **Total outage** (both runtimes) | None automatic; deep monitor | `/healthz` 503 or writes failing |
| R3 | Worker daily quota exhausted | Low | Failover silently lost | Fail-open keeps the site up | Worker request-limit notification (dashboard) |
| R4 | Cloudflare outage | Low | Everything down | Nothing (accepted) | — |
| R5 | Losing one host | Low | Brief blip at most | **Two hosts, measured**: app down on the primary → the standby serves; both down → the Vercel mirror; template + secrets reproducible from `deploy/` | Provider incident |
| R11 | Silent data loss (bad migration, accidental delete) | Medium | Restore from the last daily archive — up to 24 h of loss, 6 h with Neon PITR | Daily encrypted dump (**first proven 2026-12-10** — the previous claim had no archive behind it) + monthly restore drill | Any destructive change |
| R6 | Admin email account takeover | Low–Medium | Full data access | Auth0 allowlist, audit log | Unknown-login alert |
| R7 | Auth flow broken by cookie loss | **Fixed** | Login impossible | Redis state store + cookie fallback | — (regression test in place) |
| R8 | Double appointment on retry | Low | Duplicate record | Unique idempotency key (client or derived) | — |
| R9 | ~~Leftover test table `verify_check` in production DB~~ | **Resolved** | Hygiene only | Gone: the production branch lists exactly 13 tables in `information_schema` and no `verify_check` (checked 2026-12-10) | — |
| R10 | No DPA with any processor | Certain | Legal/compliance | Disclosed here | Before processing real patient data at scale |
| R12 | Object-storage data plane blocked for this host's egress IP | **Happened, and still open** — every S3 write from `149.41.192.154` returns `403` from `awselb/2.0` (HTML, not an S3 XML error); the identical credential, endpoint and body from the standby host return `200` | Media uploads fail on the primary; the S3 leg of the offsite backup is unusable from here | Backup adapter chain falls back to `scp` to the standby; the daily email says `offsite degraded`; login/admin/PII paths are unaffected (they never touch storage) | Raise it with Neon support (their edge/WAF is rejecting this IP), or terminate storage traffic through an allowed egress. **Not** a credential problem: a freshly issued credential behaved identically, and was revoked again |

## 9. Open items

1. ~~`verify_check` table still exists~~ — **stale, resolved**: the production branch lists 13 tables and no `verify_check` (2026-12-10).
2. **Neon is not scaling to zero.** `pg_postmaster_start_time()` = 2026-11-29 07:26 UTC → 10 d 10 h without suspending, `suspend_timeout_seconds: 0`, and the API refuses to change it (412). The consumption estimate in the earlier revision (≈182 CU-h/month) was arithmetic on "never idles"; the project counter says `compute_time_seconds = 202,710` (≈56 h) since 2026-11-28, i.e. **≈14 CU-h used / ≈40 CU-h per month at 0.25 CU**, inside the 100 CU-h allowance. Do not act on the old number; re-check with `npx tsx scripts/neonUptime.ts` and the project counters before sizing a plan change.
3. Sipoli's Worker route has `fail_open: false`; the same failure mode the clinic site just fixed.
4. Eleven legacy UptimeRobot monitors (`/cart`, `/register`, `/wp-admin`) are always "up" because the SPA answers 200 for any path — they add noise, not signal.
5. Cold-start drill has not been run (it takes production down for the duration).
6. Auth0 MAU usage and Vercel bandwidth are unmeasured. Neon CU-hours are now read from the project counters (`compute_time_seconds`), not estimated from uptime.
7. ~~The production working tree is not a git checkout~~ — **resolved 2026-12-10.** `.git` was re-created from `origin` with `git init` + `git fetch` + `git reset --mixed origin/main`, so **no working file was overwritten**; the five hand-drifted files were then compared one by one (`.env.example` restored, `worker/failover.js`, `wrangler.toml`, `provision-primecare-host.sh` and `HIGH_AVAILABILITY.md` taken from `main`, which is newer; live DNS confirms `primary.berkatinsani.id` resolves and `origin2.berkatinsani.id` does not, so `main` is the correct side). The profile is now: `main` at `origin/main`, plus branch `ops/pg-backup-client-path` = `main` + one commit (this backup/docs fix). Deploys are unblocked once that commit is upstream; until then `deploy.sh` correctly refuses at its `merge-base --is-ancestor HEAD origin/main` check instead of clobbering local work.
8. **Source and bundle disagree.** The working tree is `main`'s source (plus the local commit) but the process serves the `dist/` built from `3a16807`, and the Vercel mirror runs `91b5632`. A rebuild or restart therefore changes the code being served. Do not rebuild on the VM casually: run it through `deploy.sh` (or rebuild + `/healthz` + `/livez.build` comparison) and confirm both hosts afterwards. **A monitor now compares the two build ids** (`primecare-build-drift.timer`, daily 08:00) and is currently *alerting* — the first run reported `3a16807` vs `91b5632`.
9. `/usr/local/bin/primecare-notify.sh` is a 0-byte, non-executable stray; the real notifier is `/usr/local/lib/primecare-notify.sh` (which the scripts default to). Nothing is broken today, but anyone calling the stray by name gets silence. Remove it.
10. **Sourcing the production env changes the test run.** `. /root/secrets/primecare.env` in an interactive shell exports `TURNSTILE_SECRET_KEY`, `DATABASE_URL`, `JWT_SECRET` and the rest into every child process; `pnpm test` then runs the one normally-skipped file (`server/turnstile.secret.test.ts`, real Turnstile verification) and reports 348 passed instead of 347/1. Unrelated, it also means a test run started that way holds live credentials. Prefer `env $(grep … | xargs)` per command, or `env -u … pnpm test`.
11. **Object storage is blocked from this host's egress (diagnosed 2026-12-10, open).** Every S3 write from `149.41.192.154` returns `403` with an **HTML** body from `server: awselb/2.0` — an AWS load balancer/WAF rejection, not an S3 `AccessDenied` (which is XML). Evidence, all with the same credential, endpoint, region and payload:
    * `curl --aws-sigv4` PUT from **vm-33**: `403` (3 attempts); from **vm-17**: `200`.
    * AWS SDK `PutObject`/`ListBuckets` from vm-33: `403 Unknown`; the app's own `storagePut` from vm-17: upload + public read-back `200 image/png 70 bytes`.
    * `neon bucket object put` (CLI, same host): `403`; `neon projects list` / `config status` / `env pull` / `bucket object list` (control-plane API): fine.
    A freshly issued credential (`primecare-app-2026-12-10`) behaved identically and was **revoked** afterwards; the production env keeps the platform default credential, which is verified working from the standby. Fix options: Neon support unblocking the IP (correct), or routing storage traffic through an allowed egress. Do not silently proxy uploads through the standby — that couples a primary feature to the failover host.
12. **Deploying the 404 policy will wake eleven dead UptimeRobot monitors.** `/cart`, `/register`, `/wp-admin` and friends currently answer 200 (soft-404); after the change they answer 404, so those monitors start alerting. Pause or delete them *before* the deploy that ships `routePolicy.ts`, or the clinic's inbox will get false downtime reports.

## 10. Decision log

| Decision | Alternative rejected | Why |
| --- | --- | --- |
| Failover at the edge (Worker) | Cloudflare Load Balancer ($5/mo) | Free plan only; the Worker does the same job for reads and idempotent writes |
| Local Redis for rate limits and cache | Redis Cloud (242 ms RTT) | 1.4 s per request vs 3 ms on loopback |
| Postgres-backed limiter in serverless | In-memory per instance; Upstash | In-memory is no limit at all; Upstash adds a vendor and a secret |
| Auth0 with PKCE public client | Client secret | The secret could not be read back (scope) and adds a leak surface; PKCE is sufficient for a confidential-by-network app |
| Server-side OAuth state + cookie | Cookie only | Cookie loss was the observed failure mode (8 rejections in one afternoon) |
| Keep the password form | Auth0 only | Recovery path when the tenant is unreachable |
