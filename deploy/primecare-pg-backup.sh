#!/usr/bin/env bash
# Daily encrypted logical backup of the PrimeCare Postgres database.
#
# Replaces primecare-backup.sh, which dumped MySQL — obsolete since the move to
# Neon Postgres, and which had been failing since 2026-11-29 while its timer sat
# disabled. The lesson recorded here: a backup is not "a script that exists",
# it is an artefact that has been restored at least once (see the drill below).
#
#   dump → encrypt (AES-256, passphrase from the vault) → verify by decrypting
#   and reading the archive's table of contents → prune → notify on failure.
#
# Requires postgresql-client-18 (`/usr/lib/postgresql/18/bin/pg_dump`): Neon
# runs Postgres 18, and pg_dump refuses to talk to a newer server, so the
# version match is not cosmetic.
#
# Usage: primecare-pg-backup.sh
set -uo pipefail

BACKUP_DIR="${BACKUP_DIR:-/root/backups/pg}"
ENV_FILE="${ENV_FILE:-/root/secrets/primecare.env}"
VAULT="${VAULT:-/root/secrets/primecare-secrets.asc}"
VAULT_KEY="${VAULT_KEY:-/root/secrets/master-passphrase.txt}"
NOTIFY="${NOTIFY:-/usr/local/lib/primecare-notify.sh}"
KEEP_DAILY="${KEEP_DAILY:-14}"
MIN_BYTES="${MIN_BYTES:-20000}"
# Off-host copy. A dump that exists only on the machine it protects is not a
# backup: losing the VM loses the archives with it, and Neon's free-tier
# history retention is hours, not days.
OFFSITE="${OFFSITE:-1}"
APP_DIR="${APP_DIR:-/g/primecare-clinic-reimagined}"
NODE_BIN="${NODE_BIN:-/usr/bin/node}"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

fail() {
  log "FAIL $*"
  [ -x "$NOTIFY" ] && bash "$NOTIFY" "PrimeCare backup FAILED" "$*" >/dev/null 2>&1
  exit 1
}

# Locate a Postgres 18 client. The major version must match the server (Neon
# runs 18) or pg_dump refuses to connect, so "some pg_dump" is not good enough.
# Debian/Ubuntu keep clients in /usr/lib/postgresql/<v>/bin, PGDG on RHEL in
# /usr/pgsql-<v>/bin — this repo was originally deployed on the former and is
# hosted on the latter, which is exactly how the first daily run failed with
# "/usr/lib/postgresql/18/bin/pg_dump: No such file or directory".
PG_BIN="${PG_BIN:-}"
if [ -z "$PG_BIN" ]; then
  for _dir in /usr/lib/postgresql/18/bin /usr/pgsql-18/bin /usr/local/pgsql/bin; do
    if [ -x "$_dir/pg_dump" ] && [ -x "$_dir/pg_restore" ]; then PG_BIN="$_dir"; break; fi
  done
fi
[ -n "$PG_BIN" ] || fail "no Postgres 18 client found (looked for pg_dump/pg_restore in /usr/lib/postgresql/18/bin, /usr/pgsql-18/bin) — install postgresql18-client or set PG_BIN"
PG_DUMP="${PG_DUMP:-$PG_BIN/pg_dump}"
PG_RESTORE="${PG_RESTORE:-$PG_BIN/pg_restore}"
log "using postgres client at $PG_BIN ($("$PG_DUMP" --version 2>/dev/null))"

# ── credentials ──────────────────────────────────────────────────────────────
DATABASE_URL_UNPOOLED=$(grep -m1 '^DATABASE_URL_UNPOOLED=' "$ENV_FILE" | cut -d= -f2- | tr -d '"')
[ -n "$DATABASE_URL_UNPOOLED" ] || DATABASE_URL_UNPOOLED=$(grep -m1 '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2- | tr -d '"')
[ -n "$DATABASE_URL_UNPOOLED" ] || fail "no DATABASE_URL_UNPOOLED / DATABASE_URL in $ENV_FILE"

# The passphrase lives in the encrypted vault and is held in memory only.
BACKUP_PASS=$(gpg --batch --yes --pinentry-mode loopback --passphrase-file "$VAULT_KEY" -d "$VAULT" 2>/dev/null \
  | grep -m1 '^BACKUP_PASSPHRASE=' | cut -d= -f2- | tr -d '"')
[ -n "$BACKUP_PASS" ] || fail "BACKUP_PASSPHRASE not found in the vault"

STAMP=$(date -u +%Y-%m-%dT%H%M%SZ)
DUMP="$BACKUP_DIR/primecare-$STAMP.dump"
ENC="$DUMP.gpg"

# ── dump ─────────────────────────────────────────────────────────────────────
# Custom format (-Fc): compressed, and restorable selectively by table.
log "dumping to $DUMP"
if ! "$PG_DUMP" "$DATABASE_URL_UNPOOLED" -Fc --no-owner --no-privileges -f "$DUMP" 2>"$BACKUP_DIR/.last-error"; then
  fail "pg_dump failed: $(tail -2 "$BACKUP_DIR/.last-error" | tr '\n' ' ')"
fi
rm -f "$BACKUP_DIR/.last-error"

BYTES=$(stat -c%s "$DUMP" 2>/dev/null || echo 0)
[ "$BYTES" -ge "$MIN_BYTES" ] || fail "dump suspiciously small ($BYTES bytes < $MIN_BYTES) — refusing to keep it"

# ── encrypt ──────────────────────────────────────────────────────────────────
printf '%s' "$BACKUP_PASS" | gpg --batch --yes --symmetric --cipher-algo AES256 \
  --pinentry-mode loopback --passphrase-fd 0 -o "$ENC" "$DUMP" || fail "encryption failed"
shred -u "$DUMP" 2>/dev/null || rm -f "$DUMP"

# ── verify: the archive must decrypt and parse ────────────────────────────────
if ! printf '%s' "$BACKUP_PASS" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 -d "$ENC" \
     | "$PG_RESTORE" --list >"$BACKUP_DIR/.toc" 2>/dev/null; then
  fail "verification failed: archive does not decrypt or parse"
fi
TABLES=$(grep -c "TABLE DATA" "$BACKUP_DIR/.toc" || true)
ROWS=$(grep -cE "^[0-9]+;" "$BACKUP_DIR/.toc" || true)
rm -f "$BACKUP_DIR/.toc"
[ "$TABLES" -gt 0 ] || fail "verified archive contains no table data"

# ── offsite copy ─────────────────────────────────────────────────────────────
# Adapters tried in order; the first success wins. This mirrors the rate-limiter
# delegation already in the app: primary → fallback, and a degraded primary is
# reported rather than silently accepted.
#
#   s3  — Neon object storage, credentials read from the env file (verified by
#         reading the object back and comparing size + sha256).
#   ssh — the HA standby host (vm-17), verified by comparing remote size.
#
# `s3` is broken whenever its credential is rotated without updating the env
# (observed 2026-12-10: 403 on every request while the key id still matched),
# so the chain exists to keep an off-host copy landing during that window.
OFFSITE_TARGETS="${OFFSITE_TARGETS:-s3,ssh}"
OFFSITE_SSH_HOST="${OFFSITE_SSH_HOST:-100.89.82.20}"
OFFSITE_SSH_KEY="${OFFSITE_SSH_KEY:-/root/.ssh/id_ed25519_ha}"

offsite_s3() {
  local v
  for v in AWS_ENDPOINT_URL_S3 AWS_REGION AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY S3_BUCKET_PRIVATE; do
    export "$v=$(grep -m1 "^$v=" "$ENV_FILE" | cut -d= -f2- | tr -d '"')"
  done
  [ -n "$AWS_ACCESS_KEY_ID" ] && [ -n "$S3_BUCKET_PRIVATE" ] || { echo "s3 credential missing from env"; return 1; }
  ( cd "$APP_DIR" && "$NODE_BIN" scripts/uploadBackup.mjs "$ENC" 2>&1 | grep -v 'NodeVersionSupport\|will require node\|To continue receiving\|and security updates\|More information can\|trace-warnings' )
}

offsite_ssh() {
  local dest="/root/backups/pg/$(basename "$ENC")" local_bytes remote_bytes
  [ -n "$OFFSITE_SSH_HOST" ] || { echo "ssh target not configured"; return 1; }
  scp -q -i "$OFFSITE_SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new \
    -o ConnectTimeout=15 "$ENC" "root@$OFFSITE_SSH_HOST:$dest" || return 1
  local_bytes=$(stat -c%s "$ENC")
  remote_bytes=$(ssh -i "$OFFSITE_SSH_KEY" -o BatchMode=yes -o ConnectTimeout=15 \
    "root@$OFFSITE_SSH_HOST" "stat -c%s '$dest'" 2>/dev/null) || return 1
  [ "$local_bytes" = "$remote_bytes" ] || { echo "ssh size mismatch local=$local_bytes remote=$remote_bytes"; return 1; }
  # Same retention on the far side; the far host is not otherwise managed.
  ssh -i "$OFFSITE_SSH_KEY" -o BatchMode=yes -o ConnectTimeout=15 "root@$OFFSITE_SSH_HOST" \
    "find /root/backups/pg -maxdepth 1 -name 'primecare-*.dump.gpg' -type f -mtime +$KEEP_DAILY -delete" >/dev/null 2>&1 || true
  echo "offsite ok ssh://$OFFSITE_SSH_HOST$dest bytes=$remote_bytes"
}

OFFSITE_LINE="offsite: skipped (OFFSITE=0)"
OFFSITE_SUBJECT="PrimeCare backup OK"
if [ "$OFFSITE" = "1" ]; then
  OK_LINE=""
  DEGRADED=()
  for target in ${OFFSITE_TARGETS//,/ }; do
    if [ -z "$OK_LINE" ]; then
      if out=$("offsite_$target"); then OK_LINE="$out"; else DEGRADED+=("$target: $(printf '%s' "$out" | tail -2 | tr '\n' ' ')"); fi
    fi
  done
  if [ -z "$OK_LINE" ]; then
    fail "offsite copy failed on every target (${OFFSITE_TARGETS}): ${DEGRADED[*]}"
  fi
  OFFSITE_LINE="$OK_LINE"
  if [ "${#DEGRADED[@]}" -gt 0 ]; then
    OFFSITE_LINE="$OK_LINE
offsite degraded: ${DEGRADED[*]}"
    OFFSITE_SUBJECT="PrimeCare backup OK (offsite degraded)"
  fi
  log "$OFFSITE_LINE"
fi

# ── prune ────────────────────────────────────────────────────────────────────
DELETED=$(find "$BACKUP_DIR" -maxdepth 1 -name 'primecare-*.dump.gpg' -type f -mtime "+$KEEP_DAILY" -print -delete | wc -l)
KEPT=$(find "$BACKUP_DIR" -maxdepth 1 -name 'primecare-*.dump.gpg' -type f | wc -l)

SIZE=$(du -h "$ENC" | cut -f1)
log "OK $(basename "$ENC") size=$SIZE tables=$TABLES entries=$ROWS kept=$KEPT pruned=$DELETED"

# A backup that only exists is a hope; say so in the log too.
[ -x "$NOTIFY" ] && bash "$NOTIFY" "$OFFSITE_SUBJECT" \
  "Database backup completed at $STAMP.

Archive: $(basename "$ENC") ($SIZE)
Tables with data: $TABLES
Archives retained: $KEPT (daily, $KEEP_DAILY max), pruned: $DELETED
Verified: decrypted and parsed with pg_restore --list.
$OFFSITE_LINE

Restore drill runs monthly (primecare-pg-restore-drill.timer) and proves the archive
actually restores, not just that it parses." >/dev/null 2>&1

exit 0
