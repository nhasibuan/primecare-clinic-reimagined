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

# ── prune ────────────────────────────────────────────────────────────────────
DELETED=$(find "$BACKUP_DIR" -maxdepth 1 -name 'primecare-*.dump.gpg' -type f -mtime "+$KEEP_DAILY" -print -delete | wc -l)
KEPT=$(find "$BACKUP_DIR" -maxdepth 1 -name 'primecare-*.dump.gpg' -type f | wc -l)

SIZE=$(du -h "$ENC" | cut -f1)
log "OK $(basename "$ENC") size=$SIZE tables=$TABLES entries=$ROWS kept=$KEPT pruned=$DELETED"

# A backup that only exists is a hope; say so in the log too.
[ -x "$NOTIFY" ] && bash "$NOTIFY" "PrimeCare backup OK" \
  "Database backup completed at $STAMP.

Archive: $(basename "$ENC") ($SIZE)
Tables with data: $TABLES
Archives retained: $KEPT (daily, $KEEP_DAILY max), pruned: $DELETED
Verified: decrypted and parsed with pg_restore --list.

Restore drill runs monthly (primecare-pg-restore-drill.timer) and proves the archive
actually restores, not just that it parses." >/dev/null 2>&1

exit 0
