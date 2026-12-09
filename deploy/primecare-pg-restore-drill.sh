#!/usr/bin/env bash
# Monthly restore drill for PrimeCare Postgres.
#
# Proves the daily encrypted backups are actually restorable — the one thing the
# backup script cannot prove. It creates a scratch database on Neon, restores
# the newest archive into it, compares per-table row counts against production,
# verifies patient PII still decrypts (AES-256-GCM tags intact), then drops the
# scratch database. A backup that has never been restored is a hypothesis.
#
# Usage: primecare-pg-restore-drill.sh
set -uo pipefail

BACKUP_DIR="${BACKUP_DIR:-/root/backups/pg}"
ENV_FILE="${ENV_FILE:-/root/secrets/primecare.env}"
VAULT="${VAULT:-/root/secrets/primecare-secrets.asc}"
VAULT_KEY="${VAULT_KEY:-/root/secrets/master-passphrase.txt}"
NOTIFY="${NOTIFY:-/usr/local/lib/primecare-notify.sh}"
APP_DIR="${APP_DIR:-/g/primecare-clinic-reimagined}"
REPORT="${REPORT:-/root/restore-drill-report.txt}"
HISTORY="${HISTORY:-/root/restore-drill-history.log}"

# Postgres 18 client, wherever this host keeps it (see primecare-pg-backup.sh).
PG_BIN="${PG_BIN:-}"
if [ -z "$PG_BIN" ]; then
  for _dir in /usr/lib/postgresql/18/bin /usr/pgsql-18/bin /usr/local/pgsql/bin; do
    if [ -x "$_dir/pg_restore" ] && [ -x "$_dir/psql" ]; then PG_BIN="$_dir"; break; fi
  done
fi
PG_RESTORE="${PG_RESTORE:-$PG_BIN/pg_restore}"
PSQL="${PSQL:-$PG_BIN/psql}"

STAMP=$(date -u +%Y-%m-%dT%H%M%SZ)
SCRATCH="primecare_drill_$(date -u +%Y%m%d%H%M%S)"
log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$REPORT"; }

: >"$REPORT"
log "restore drill starting ($STAMP)"

ARCHIVE=$(find "$BACKUP_DIR" -maxdepth 1 -name 'primecare-*.dump.gpg' -type f -printf '%T@ %p\n' | sort -rn | head -1 | cut -d' ' -f2-)
[ -n "$ARCHIVE" ] || { log "FAIL: no archive in $BACKUP_DIR"; exit 1; }
log "archive: $(basename "$ARCHIVE") ($(du -h "$ARCHIVE" | cut -f1))"

LIVE_URL=$(grep -m1 '^DATABASE_URL_UNPOOLED=' "$ENV_FILE" | cut -d= -f2- | tr -d '"')
[ -n "$LIVE_URL" ] || LIVE_URL=$(grep -m1 '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2- | tr -d '"')
[ -n "$LIVE_URL" ] || { log "FAIL: no database URL in $ENV_FILE"; exit 1; }

PASS=$(gpg --batch --yes --pinentry-mode loopback --passphrase-file "$VAULT_KEY" -d "$VAULT" 2>/dev/null \
  | grep -m1 '^BACKUP_PASSPHRASE=' | cut -d= -f2- | tr -d '"')
[ -n "$PASS" ] || { log "FAIL: BACKUP_PASSPHRASE not found"; exit 1; }

# Swap the database name in the URL for the scratch name.
SCRATCH_URL=$(python3 - "$LIVE_URL" "$SCRATCH" <<'PY'
import sys, urllib.parse
url, db = sys.argv[1], sys.argv[2]
parts = urllib.parse.urlsplit(url)
print(urllib.parse.urlunsplit(parts._replace(path="/" + db)))
PY
)

cleanup() {
  "$PSQL" "$LIVE_URL" -q -c "drop database if exists \"$SCRATCH\" with (force);" >/dev/null 2>&1 \
    && log "scratch database dropped" \
    || log "WARN: scratch database $SCRATCH could not be dropped — remove it manually"
}
trap cleanup EXIT

log "creating scratch database $SCRATCH"
"$PSQL" "$LIVE_URL" -q -c "create database \"$SCRATCH\";" >/dev/null 2>&1 \
  || { log "FAIL: could not create scratch database"; exit 1; }

log "restoring"
if ! printf '%s' "$PASS" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 -d "$ARCHIVE" \
   | "$PG_RESTORE" --no-owner --no-privileges --exit-on-error -d "$SCRATCH_URL" >>"$REPORT" 2>&1; then
  log "FAIL: pg_restore reported errors"
  TITLE="PrimeCare restore drill FAILED"
  BODY="Restoring $(basename "$ARCHIVE") into $SCRATCH did not complete. See $REPORT."
  [ -x "$NOTIFY" ] && bash "$NOTIFY" "$TITLE" "$BODY" >/dev/null 2>&1
  exit 1
fi

log "comparing row counts and checking PII decryption"
if DRILL_DATABASE_URL="$SCRATCH_URL" LIVE_DATABASE_URL="$LIVE_URL" \
   PII_ENCRYPTION_KEY=$(grep -m1 '^PII_ENCRYPTION_KEY=' "$ENV_FILE" | cut -d= -f2- | tr -d '"') \
   npx --yes tsx "$APP_DIR/scripts/restoreDrillCheckPg.ts" >>"$REPORT" 2>&1; then
  RESULT="PASS"
else
  RESULT="FAIL"
fi

log "result: $RESULT"
echo "$STAMP $RESULT $(basename "$ARCHIVE")" >>"$HISTORY"

SUBJ="PrimeCare restore drill: $RESULT"
BODY="Archive: $(basename "$ARCHIVE")
Scratch database: $SCRATCH (dropped afterwards)
Result: $RESULT

$(tail -n +1 "$REPORT" | tail -n 20)"

[ -x "$NOTIFY" ] && bash "$NOTIFY" "$SUBJ" "$BODY" >/dev/null 2>&1
[ "$RESULT" = "PASS" ] || exit 1
