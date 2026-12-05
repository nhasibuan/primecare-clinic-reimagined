#!/usr/bin/env bash
# Publish the static fallback page to Cloudflare Pages, stamped with the commit
# it was built from.
#
# The page has no API and no database, so it works when both the VM and Vercel
# are unavailable — but only if it is current. Stamping the SHA means a stale
# fallback is visible at a glance instead of being a silent lie.
#
# Needs a Cloudflare credential: CLOUDFLARE_API_TOKEN (preferred in CI) or an
# existing `cf` / `wrangler` login on this machine.
#
# Usage: bash scripts/deployFallback.sh
set -euo pipefail
cd "$(dirname "$0")/.."

SHA=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
SITE=fallback-site
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

cp "$SITE/index.html" "$TMP/index.html"
# Build identity goes in the footer, not in a comment: whoever opens this page
# during an incident should be able to tell how old it is.
python3 - "$TMP/index.html" "$SHA" <<'PY'
import sys
path, sha = sys.argv[1], sys.argv[2]
html = open(path, encoding="utf-8").read()
needle = "Halaman cadangan statis · tidak menyimpan data apa pun"
if needle in html:
    html = html.replace(needle, f"{needle} · build {sha}")
open(path, "w", encoding="utf-8").write(html)
PY

echo "→ deploying $SITE (build $SHA)"
npx wrangler pages deploy "$TMP" \
  --project-name primecare-fallback \
  --branch main \
  --commit-dirty=true

echo "→ verifying"
code=$(curl -s -o /tmp/fallback-check.html -w '%{http_code}' -m 20 https://primecare-fallback.pages.dev/)
echo "   https://primecare-fallback.pages.dev → $code"
grep -q "build $SHA" /tmp/fallback-check.html && echo "   build stamp present ($SHA)" || {
  echo "! build stamp missing — Cloudflare may still be propagating"
  exit 1
}
