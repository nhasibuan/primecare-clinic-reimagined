#!/usr/bin/env bash
# Compare the build the primary serves with the build the failover mirror serves.
#
# Why: the two runtimes share one database, so a mirror on an older commit does
# not fail loudly — it silently serves different validation, different rate
# limits and different auth behaviour the moment traffic fails over. That is
# worse than being down, because nobody sees it happen. Measured 2026-12-10:
# primary 3a16807, mirror 91b5632, no monitor on either side.
#
# Alerts (via the shared notifier) when:
#   - either endpoint is unreachable or does not answer /livez, or
#   - the two build ids differ.
# Exits non-zero in both cases so a systemd timer records the failure too.
#
# Usage: primecare-build-drift.sh
set -uo pipefail

PRIMARY_URL="${PRIMARY_URL:-https://www.berkatinsani.id/livez}"
MIRROR_URL="${MIRROR_URL:-https://primecare-clinic-reimagined.vercel.app/livez}"
NOTIFY="${NOTIFY:-/usr/local/lib/primecare-notify.sh}"
LOG="${LOG:-/root/primecare-build-drift.log}"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$LOG"; }

build_of() { # build_of <url> -> prints build id, or "unreachable:<detail>"
  local body
  body=$(curl -fsS --max-time 20 "$1" 2>/dev/null) || { printf 'unreachable'; return 1; }
  printf '%s' "$body" | grep -o '"build":"[^"]*"' | head -1 | cut -d'"' -f4
}

PRIMARY_BUILD=$(build_of "$PRIMARY_URL"); PRIMARY_RC=$?
MIRROR_BUILD=$(build_of "$MIRROR_URL"); MIRROR_RC=$?

if [ "$PRIMARY_RC" -ne 0 ] || [ "$MIRROR_RC" -ne 0 ]; then
  msg="Build-drift check could not read /livez.
  primary ($PRIMARY_URL): $PRIMARY_BUILD
  mirror  ($MIRROR_URL): $MIRROR_BUILD"
  log "UNREACHABLE primary=$PRIMARY_BUILD mirror=$MIRROR_BUILD"
  [ -x "$NOTIFY" ] && bash "$NOTIFY" "PrimeCare build-drift check FAILED" "$msg" >/dev/null 2>&1
  exit 1
fi

if [ "$PRIMARY_BUILD" != "$MIRROR_BUILD" ]; then
  msg="The failover mirror is serving a different build than the primary.
  primary: $PRIMARY_BUILD
  mirror:  $MIRROR_BUILD

Both write to the same database, so a failover would change application
behaviour silently. Redeploy the mirror from the same commit, or confirm the
difference is intended and note it in docs/DUE_DILIGENCE.md."
  log "DRIFT primary=$PRIMARY_BUILD mirror=$MIRROR_BUILD"
  [ -x "$NOTIFY" ] && bash "$NOTIFY" "PrimeCare build drift: mirror != primary" "$msg" >/dev/null 2>&1
  exit 1
fi

log "ok primary=$PRIMARY_BUILD mirror=$MIRROR_BUILD"
exit 0
