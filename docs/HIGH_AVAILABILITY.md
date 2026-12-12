# High availability — one host, one mirror, one database

*Live since 2026-12-08: `vm-33-253-rockylinux` (100.88.49.106) primary, with the
Vercel deployment as the second layer. Every claim below was measured by running
the drill shown, including the one that turned out to be wrong.*

*Changed 2026-12-12: the `vm-17-99-ubuntu` standby (`origin.berkatinsani.id`)
was decommissioned. It was never a real standby — `DEPLOY_HOST` pointed at it, so
it received deploys to `main` by accident rather than by policy and drifted
behind the primary, meaning a failover to it would have served a stale build.
The Worker now targets the primary only and falls back to Vercel.*

## 1. What HA means here, and what it does not

```
                      ┌──────────── Cloudflare (DNS + proxy) ────────────┐
visitor ── www ──────►│  Worker primecare-failover (fail-open)            │
                      └───────┬───────────────────────────────┬──────────┘
                              │                               │ 5xx / timeout / unreachable
                    primary.berkatinsani.id                primecare-clinic-reimagined.vercel.app
                              │                                       (second layer, same database)
                  ┌───────────┴────────────┐
                  │ tunnel, 1 connector    │
        vm-33-253-rockylinux
        (primary: app+redis+tunnel)
                  └───────────┬────────────┘

                              │
                     Neon Postgres (single instance, shared)
```

| Covered | Not covered |
| --- | --- |
| The application process dying on one host — the other host serves | **The database.** One Neon project: if it is down or out of CU-hours, both hosts are down |
| A host disappearing from the tunnel — Cloudflare has a second connector | Cloudflare itself |
| The whole origin failing — the Worker moves traffic to Vercel | Total loss of the tailnet (then only Vercel serves) |
| A bad deploy on one host — the other keeps serving the last good build | Split-brain writes: both hosts write to the same database by design, which is safe only because submissions are idempotent |

**Why one database:** the clinic has one source of truth for appointments. Two
databases would mean two answer sets during an incident, which is worse than a
brief outage. The mitigation for database risk is backups (§5), not replication.

## 2. What is already true (verified)

| Fact | Evidence |
| --- | --- |
| One public port on the current host: SSH | `ss -ltnp` → `0.0.0.0:22` only |
| App, Redis, database reachable on loopback only | `127.0.0.1:3000`, `127.0.0.1:6379` |
| Tunnel is outbound-only, three hostnames configured | tunnel ingress read from the Cloudflare API |
| Daily encrypted backup + monthly restore drill | `primecare-pg-backup.timer` next 02:31; drill ran 2026-12-08 → **PASS**, 10 tables matched, 7 PII fields decrypted, 0 unreadable |
| Watchdog restarts the app or the tunnel within 2 minutes | `/root/uptime-history.log` shows real actions |
| Second host is reachable on the tailnet | `ping 100.88.49.106` → 0.9 ms |

## 3. Split of duties

| Duty | Primary (vm-33) | Standby (vm-17) |
| --- | --- | --- |
| Serve HTTP | yes | yes |
| Tunnel connector | yes | yes |
| Local Redis (rate limits, CAG cache, OAuth state) | yes | yes |
| Watchdog + reverse-tunnel healthcheck | yes | **off** |
| Weekly uptime report + alert emails | yes | **off** |
| Daily database backup + monthly restore drill | yes | **off** |

Timers off on the standby is deliberate: two hosts emailing the same address
and dumping the same database is how a quiet standby turns into a noisy one
(duplicate alerts) and a slow one (two 16 KB dumps is harmless, two restore
drills racing for one scratch-database name is not).

## 4. Cloudflare side

* **Two tunnels, one per host, deliberately.** The first attempt gave both hosts
  the *same* tunnel token so the tunnel had two connectors. Measured on
  2026-12-08: that does **not** fail over at the application level. Cloudflare
  keeps sending traffic to a connector whose tunnel is healthy, even when the
  process behind it is dead; stopping the app on one host produced 502s from that
  connector until the Worker fell through to Vercel. The healthy second host was
  never used. Connectors are tunnel-level redundancy, not application failover.
* So each host has its own tunnel:
  `primary.berkatinsani.id` → `primecare-vm33` (vm-33),
  `origin.berkatinsani.id` → the original tunnel (vm-17).
  The Worker tries them in order and reports which one answered via
  `x-served-by: primary | standby-1 | vercel`.
* `PRIMARY_ORIGIN` stays `https://origin.berkatinsani.id`.
* The Worker still fails over to Vercel on 5xx/timeout/unreachable, and still
  never fails over `/api/auth0/*` or `/api/auth/*`.
* Fail-open on the route stays on: an exhausted Worker quota bypasses the Worker
  rather than returning Error 1027.

## 4b. Measured drill (2026-12-08)

```
1. baseline                       primary   vps
2. stop the app on vm-33          standby-1 vps      ← automatic, no human, no Vercel
3. stop the app on vm-17 as well  vercel    vercel   ← the third layer
4. start both again               primary   vps      ← back to normal
```

Command: stop `primecare` on each host in turn and read `x-served-by` +
`runtime` from `https://www.berkatinsani.id/livez`. Recovery needs no action
beyond starting the service.

## 5. Known limitations (stated, not hidden)

1. **Auth across two connectors.** A login started on one host stores its PKCE
   state in that host's Redis and in the browser cookie. If the callback lands on
   the other host, the cookie is the only thing that can complete it. Options:
   (a) accept it — the cookie covers the ordinary case; (b) run Redis on the
   primary, bind it to the tailnet interface, and point both hosts at it with a
   password (`requirepass`), which removes the gap but adds a dependency. Not
   done today.
2. **Rate limits are per host.** Two hosts means up to double the allowance for
   a determined sender. The CAPTCHA remains per request. The Postgres limiter on
   Vercel is shared, the Redis ones are not.
3. **Backups live on the host that runs them.** A `pg_dump` on the same machine
   as the app protects against mistakes, not against losing the machine. Copying
   the archive off-host (object storage, or the standby) is the next step.
4. **Only one host runs the drill.** If the primary is down for a month, no drill
   runs. The weekly report should say so (not yet checked).

## 6. Cutover runbook

Run on the **new** host as root. `provision-primecare-host.sh` pulls the runtime,
code, secrets and units from the host that works, so both machines stay identical.

```bash
# 0. one-time: authorise this key on the new host
#    (append the public key printed below to the new host's /root/.ssh/authorized_keys)
cat /root/.ssh/id_ed25519_ha.pub

# 1. provision as primary
bash provision-primecare-host.sh --source-host 100.89.82.20 --role primary

# 2. verify locally on the new host
curl -s http://127.0.0.1:3000/livez   | jq -r '.runtime + " " + .build'
curl -s http://127.0.0.1:3000/healthz | jq -r '.status + " " + .db'

# 3. verify from outside (tunnel now has two connectors)
curl -sD- -o /dev/null https://www.berkatinsani.id/livez | grep -i x-served-by
curl -s https://www.berkatinsani.id/livez | jq -r .build      # must match the new host's build

# 4. demote the old host to standby (timers off, app stays)
ssh root@100.89.82.20 'systemctl disable --now primecare-watchdog.timer \
  reverse-tunnel-healthcheck.timer primecare-uptime-weekly.timer \
  primecare-pg-backup.timer primecare-pg-restore-drill.timer'
```

**Rollback** (the old host is still running the same code and shares the
database, so this is a re-enable, not a rebuild):

```bash
ssh root@100.89.82.20 'systemctl enable --now primecare-watchdog.timer \
  reverse-tunnel-healthcheck.timer primecare-uptime-weekly.timer \
  primecare-pg-backup.timer primecare-pg-restore-drill.timer'
bash provision-primecare-host.sh --source-host 100.89.82.20 --role secondary   # on the new host
```

## 7. Verification after cutover

| Check | Expected |
| --- | --- |
| `curl https://www.berkatinsani.id/livez` | `{"runtime":"vps","build":"<head>"}` |
| Stop the primary app for 30 s | The site still answers, `x-served-by: standby-1` |
| `pnpm drill:failover` on the primary | Failover to Vercel still works for the case where *both* hosts are down |
| `primecare-pg-backup.service` on the primary | New archive in `/root/backups/pg`, `SENT http=200` in `/root/primecare-notify.log` |
| Standby timers | `systemctl list-timers | grep primecare` shows nothing enabled on the standby |
