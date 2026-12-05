#!/usr/bin/env bash
# Deploy the failover Worker and re-assert the setting wrangler drops.
#
# `wrangler deploy` recreates the route from wrangler.toml, and the route's
# `request_limit_fail_open` comes back false every time — it is not expressible
# in the config file. False means an exhausted daily request quota returns
# Error 1027 for the whole site, which is a worse outage than the one the
# Worker exists to prevent. So the flag is re-applied, then read back.
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (or a `cf` login whose
# OAuth token is readable at the usual path).
#
# Usage: bash scripts/workerDeploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

ZONE_ID=903b94aa615e4013b207f0cfead66fae
PATTERN="www.berkatinsani.id/*"
SCRIPT="primecare-failover"
ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-8a4471be91c6a685fb35dee8344f94b7}"

cfg="${XDG_CONFIG_HOME:-$HOME/.config}/cloudflare/config/default.json"
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ] && [ -r "$cfg" ]; then
  CLOUDFLARE_API_TOKEN=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['oauth_token'])" "$cfg")
  export CLOUDFLARE_API_TOKEN
fi
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN or log in with cf}"

echo "→ wrangler deploy"
npx wrangler deploy

echo "→ re-applying fail-open on $PATTERN"
python3 - "$ZONE_ID" "$PATTERN" "$SCRIPT" <<'PY'
import json, os, sys, urllib.request

zone, pattern, script = sys.argv[1:4]
tok = os.environ["CLOUDFLARE_API_TOKEN"]
base = f"https://api.cloudflare.com/client/v4/zones/{zone}/workers/routes"
hdr = {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}

with urllib.request.urlopen(urllib.request.Request(base, headers=hdr), timeout=30) as r:
    routes = json.load(r)["result"]

match = next((r for r in routes if r["pattern"] == pattern), None)
if not match:
    sys.exit(f"route {pattern} not found after deploy")

body = {"pattern": pattern, "script": script, "request_limit_fail_open": True}
# PUT: PATCH answers 405 for OAuth-authenticated requests.
req = urllib.request.Request(f"{base}/{match['id']}", data=json.dumps(body).encode(),
                             method="PUT", headers=hdr)
with urllib.request.urlopen(req, timeout=30) as r:
    result = json.load(r)["result"]

print(f"   {result['pattern']} → {result['script']} | fail_open {result['request_limit_fail_open']}")
if not result.get("request_limit_fail_open"):
    sys.exit("fail-open did not stick")
PY

echo "→ smoke test"
curl -s -D- -o /dev/null -m 25 "https://${PATTERN%%/*}/livez" | grep -i "^x-served-by" || true
