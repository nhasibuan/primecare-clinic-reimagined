#!/usr/bin/env bash
# Quarterly cold-start drill.
#
# The interesting failure in this architecture is not "the app is down" — the
# Worker covers that in about a second. It is "the app is up but the database
# is asleep": Neon scales to zero after a few idle minutes, and the first
# request afterwards pays for the wake-up. If that wake-up is longer than the
# Worker's 12 s budget, a healthy VM gets failed over for no reason, and the
# mirror waits on the same database.
#
# This drill stops the app, waits long enough for the compute to suspend,
# restarts it, and times the first deep request. It takes production down for
# the duration, so it refuses to run without an explicit flag and says so.
#
# Usage: sudo scripts/drillColdStart.sh --i-accept-downtime [--wait 900]
set -uo pipefail

WAIT=900
CONFIRMED=0
while [ $# -gt 0 ]; do
  case "$1" in
    --i-accept-downtime) CONFIRMED=1; shift ;;
    --wait) WAIT="${2:-900}"; shift 2 ;;
    *) echo "unknown argument: $1"; exit 2 ;;
  esac
done

if [ "$CONFIRMED" -ne 1 ]; then
  cat <<'TXT'
This drill stops primecare and leaves it stopped while the database suspends.
Re-run with:

    sudo scripts/drillColdStart.sh --i-accept-downtime [--wait 900]
TXT
  exit 1
fi

SERVICE=primecare
URL="${URL:-https://www.berkatinsani.id}"

restore() {
  if ! systemctl is-active --quiet "$SERVICE"; then
    echo "→ restarting $SERVICE"
    systemctl start "$SERVICE"
  fi
}
trap restore EXIT INT TERM

echo "── 1. stopping $SERVICE and waiting ${WAIT}s for Neon to suspend"
systemctl stop "$SERVICE"
sleep "$WAIT"

echo "── 2. restarting and timing the first deep request"
start=$(date +%s%3N)
systemctl start "$SERVICE"
until curl -sf -m 30 -o /dev/null "$URL/livez"; do sleep 0.5; done
up=$(date +%s%3N)

first=$(curl -s -o /tmp/cold.json -w '%{time_total}' -m 30 "$URL/healthz")
echo "   process answering after $((up - start)) ms"
echo "   first /healthz took ${first}s"
cat /tmp/cold.json | head -c 200; echo

python3 - "$first" <<'PY'
import sys
t = float(sys.argv[1])
print("   verdict:", "ok" if t < 10 else "SLOW — raise the Worker timeout or the DB budget")
PY

echo "── 3. warm request for comparison"
warm=$(curl -s -o /dev/null -w '%{time_total}' -m 30 "$URL/healthz")
echo "   second /healthz took ${warm}s"
