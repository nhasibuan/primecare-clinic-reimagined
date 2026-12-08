# Due diligence — Klinik Berkat Insani (PrimeCare)

*Reviewed 2026-12-06 against commit `fdd5b1b` on the production VPS, the Vercel
mirror, the Neon project, the Cloudflare zone and the Auth0 tenant. Every
number below was read from the running system, not from documentation. Items
that could not be verified are marked **UNVERIFIED** and left open.*

## 1. Scope and method

| Area | How it was checked |
| --- | --- |
| Application | `pnpm test` (347 passing, 1 skipped), `tsc --noEmit` (0 errors), `docs:verify` |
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
| Neon | Free | 1 GB storage, **100 CU-hours/month**, 2 CU max, scale-to-zero after 5 min (fixed on Free) | Connections drop and new ones are refused: **both deployments fail together** | **Measured**: `pg_postmaster_start_time()` = 2026-11-29 07:26 UTC, i.e. the compute has been up **6 d 17 h without suspending**. The endpoint reports `suspend_timeout_seconds: 0` (never) and the API refuses to change it (`412 modifying the suspend interval is not permitted on this account`). At 0.25 CU minimum that is ≈182 CU-h/month against 100 allowed, so the quota is on course to run out mid-cycle |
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
| RPO | 0 for committed writes (single database) | — |
| RTO (app process) | seconds | drill |
| RTO (host loss) | hours — rebuild from git + Neon | untested |
| Backups | **Fixed 2026-12-08.** `primecare-pg-backup.sh` dumps Neon with `pg_dump 18 -Fc`, encrypts (AES-256, passphrase from the vault), verifies by decrypting and parsing with `pg_restore --list`, prunes to 14, and emails the outcome. Daily at 02:30 via `primecare-pg-backup.timer`. The monthly drill creates a scratch database on Neon, restores the newest archive, compares row counts and proves PII still decrypts, then drops it. **The previous state was no backup at all** — the MySQL-era script had been failing since 2026-11-29 with its timer disabled | `systemctl list-timers` (next 02:31), `/root/restore-drill-report.txt` (PASS: 10 tables matched, 7 PII fields decrypted, 0 unreadable), `SENT http=200` in the notify log |
| Cold start | Neon suspends when idle; first query pays the wake-up | **UNVERIFIED** — `drillColdStart.sh` exists but has not been run |

## 6. Security controls (as built)

* **Staff sign-in**: Auth0 OIDC, authorization code + PKCE (public client, no secret), `state` stored server-side in Redis and additionally in a `__Host-` cookie, single-use, 30-minute TTL; identity read from `/userinfo` over TLS; `iss` host compared exactly.
* **Allowlist fails closed**: `AUTH0_ALLOWED_EMAILS` / `AUTH0_ALLOWED_DOMAIN`, plus any address whose `users` row is already an admin. An empty allowlist means nobody.
* **Session**: HS256 JWT, 30 days, `__Host-` cookie (HttpOnly, Secure, SameSite=Lax, no Domain). No revocation list.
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
| R11 | Silent data loss (bad migration, accidental delete) | Medium | Restore from the last daily archive — up to 24 h of loss | Daily encrypted dump + monthly proven restore | Any destructive change |
| R6 | Admin email account takeover | Low–Medium | Full data access | Auth0 allowlist, audit log | Unknown-login alert |
| R7 | Auth flow broken by cookie loss | **Fixed** | Login impossible | Redis state store + cookie fallback | — (regression test in place) |
| R8 | Double appointment on retry | Low | Duplicate record | Unique idempotency key (client or derived) | — |
| R9 | Leftover test table `verify_check` in production DB | Certain (present) | Hygiene only | Not dropped yet — needs explicit approval to run DDL | — |
| R10 | No DPA with any processor | Certain | Legal/compliance | Disclosed here | Before processing real patient data at scale |

## 9. Open items

1. `verify_check` table still exists in the production database (drop needs approval; it is a DDL change on live data).
2. **Neon is not scaling to zero.** Measured 6 d 17 h of continuous Postgres uptime while `suspend_timeout_seconds` reads 0; the API refuses to change it (412). Consequences: ~182 CU-h/month against a 100 CU-h free allowance, and when it runs out **both runtimes lose the database**. Fix paths: set the interval in the console (if the plan permits), recreate the project to get plan defaults (5 min), or move to Launch. Daily check: `npx tsx scripts/neonUptime.ts` — if uptime exceeds a day, it never suspended.
3. Sipoli's Worker route has `fail_open: false`; the same failure mode the clinic site just fixed.
4. Eleven legacy UptimeRobot monitors (`/cart`, `/register`, `/wp-admin`) are always "up" because the SPA answers 200 for any path — they add noise, not signal.
5. Cold-start drill has not been run (it takes production down for the duration).
6. Auth0 MAU usage and Vercel bandwidth are unmeasured. Neon CU-hours are now *estimated from measured uptime* (see item 2), not read from the billing API.

## 10. Decision log

| Decision | Alternative rejected | Why |
| --- | --- | --- |
| Failover at the edge (Worker) | Cloudflare Load Balancer ($5/mo) | Free plan only; the Worker does the same job for reads and idempotent writes |
| Local Redis for rate limits and cache | Redis Cloud (242 ms RTT) | 1.4 s per request vs 3 ms on loopback |
| Postgres-backed limiter in serverless | In-memory per instance; Upstash | In-memory is no limit at all; Upstash adds a vendor and a secret |
| Auth0 with PKCE public client | Client secret | The secret could not be read back (scope) and adds a leak surface; PKCE is sufficient for a confidential-by-network app |
| Server-side OAuth state + cookie | Cookie only | Cookie loss was the observed failure mode (8 rejections in one afternoon) |
| Keep the password form | Auth0 only | Recovery path when the tenant is unreachable |
