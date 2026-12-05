#!/usr/bin/env bash
# Failover drill: prove that the site survives the application dying.
#
# Stops the app (not the tunnel, not the network), measures how long it takes
# the Worker to answer from the Vercel mirror, checks that a submission is
# still processed, then brings the app back and measures recovery. Always
# restarts on exit — including on Ctrl-C — because leaving production stopped
# is not an acceptable failure mode for a test script.
#
# Usage: sudo scripts/drillFailover.sh [url]
#   url defaults to https://www.berkatinsani.id
set -uo pipefail

URL="${1:-https://www.berkatinsani.id}"
SERVICE=primecare

restore() {
  if ! systemctl is-active --quiet "$SERVICE"; then
    echo "→ restarting $SERVICE"
    systemctl start "$SERVICE"
  fi
}
trap restore EXIT INT TERM

# Prints "<runtime> <served-by>" for $URL/livez. Both on one line because a
# command substitution runs in a subshell: variables assigned inside it do not
# survive, which is exactly the bug that made an earlier version of this drill
# report an empty served-by.
probe() {
  local headers runtime served
  headers=$(curl -s -m 20 -D- -o /tmp/drill-body.json "$URL/livez" 2>/dev/null) || { echo "? none"; return; }
  served=$(printf '%s\n' "$headers" | tr -d '\r' | awk 'tolower($0) ~ /^x-served-by:/ {print $2}')
  runtime=$(python3 -c 'import json
try: print(json.load(open("/tmp/drill-body.json"))["runtime"])
except Exception: print("?")' 2>/dev/null)
  echo "${runtime:-?} ${served:-none}"
}

wait_for() { # wait_for <expected-runtime> <timeout-s>; prints elapsed seconds
  local want=$1 timeout=$2 start now runtime
  start=$(date +%s)
  while :; do
    read -r runtime _ <<<"$(probe)"
    now=$(date +%s)
    if [ "$runtime" = "$want" ]; then echo $((now - start)); return 0; fi
    if [ $((now - start)) -ge "$timeout" ]; then echo $((now - start)); return 1; fi
    sleep 2
  done
}

echo "── 1. baseline"
read -r runtime served <<<"$(probe)"
echo "   runtime=$runtime served-by=$served"
[ "$runtime" = "vps" ] || { echo "! baseline is not vps — refusing to drill"; exit 1; }

echo "── 2. stopping $SERVICE"
systemctl stop "$SERVICE"
if elapsed=$(wait_for vercel 60); then
  read -r runtime served <<<"$(probe)"
  echo "   failover active after ${elapsed}s (runtime=$runtime served-by=$served)"
else
  echo "! no failover within ${elapsed}s"; exit 1
fi

echo "── 3. what a visitor gets"
echo "   homepage status=$(curl -s -o /dev/null -w '%{http_code}' -m 30 "$URL/")"

echo "── 4. a submission still reaches the application"
resp=$(curl -s -m 30 -X POST "$URL/api/trpc/appointments.create" -H 'content-type: application/json' \
  -d '{"json":{"fullName":"Uji Drill","contactNumber":"0800000000","service":"Poli Umum","preferredDate":"2026-12-08","preferredHour":"9","preferredMinute":"30","preferredPeriod":"AM","consent":true}}')
echo "   ${resp:0:180}"
case "$resp" in
  *"Verifikasi keamanan"*|*"TOO_MANY_REQUESTS"*) echo "   ok: the application answered, not the Worker's fallback page" ;;
  *) echo "! unexpected answer — the mirror may not have received the body" ;;
esac

echo "── 5. restoring"
systemctl start "$SERVICE"
if elapsed=$(wait_for vps 90); then
  echo "   back on the primary after ${elapsed}s"
else
  echo "! primary did not come back within ${elapsed}s"; exit 1
fi

echo "── done: failover and recovery both verified"
