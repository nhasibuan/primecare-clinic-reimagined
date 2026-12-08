#!/usr/bin/env bash
# Provision a second PrimeCare host so the clinic survives losing the first.
#
# Runs on the NEW host as root. It pulls the runtime, the code, the secrets and
# the unit files from the host that already works, so the two machines stay
# byte-identical instead of "similar". Every step is idempotent: running it
# twice is a no-op, which is what makes it safe to re-run after a failure.
#
# What it does NOT do, on purpose:
#   - it does not touch Cloudflare. Both hosts run the *same* tunnel token, so
#     the tunnel has two connectors and Cloudflare balances between them; the
#     Worker + Vercel mirror stay as they are.
#   - it does not enable the operations timers on a secondary. Two hosts running
#     two backups and two alert senders is how you get duplicate emails and two
#     restore drills racing for the same scratch database name.
#
# Usage (on the new host, as root):
#   bash provision-primecare-host.sh --source-host 100.89.82.20 --role primary
#   bash provision-primecare-host.sh --source-host 100.89.82.20 --role secondary
set -euo pipefail

SOURCE_HOST=""
ROLE="primary"
SSH_KEY="${SSH_KEY:-/root/.ssh/id_ed25519_ha}"
APP_DIR="/g/primecare-clinic-reimagined"
APP_USER="primecare"

PREFLIGHT=0
ADOPT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --preflight) PREFLIGHT=1; shift ;;
    --adopt) ADOPT=1; shift ;;   # resuming an interrupted run on this same host
    --source-host) SOURCE_HOST="${2:?}"; shift 2 ;;
    --ssh-key) SSH_KEY="${2:?}"; shift 2 ;;
    --role) ROLE="${2:?}"; shift 2 ;;
    --app-dir) APP_DIR="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

[ -n "$SOURCE_HOST" ] || { echo "--source-host is required (the working host's tailscale name/IP)" >&2; exit 2; }
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
case "$ROLE" in primary|secondary) ;; *) echo "--role must be primary or secondary" >&2; exit 2 ;; esac

step() { printf '\n== %s\n' "$*"; }
ok()   { printf '   ok  %s\n' "$*"; }
warn() { printf '   !!  %s\n' "$*"; }

SSH=(ssh -i "$SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 "root@$SOURCE_HOST")
RSYNC_SSH="ssh -i $SSH_KEY -o BatchMode=yes -o StrictHostKeyChecking=accept-new"

step "checking connectivity to $SOURCE_HOST (tailscale)"
"${SSH[@]}" 'hostname; tailscale ip -4 2>/dev/null | head -1' || {
  echo "cannot reach $SOURCE_HOST over SSH. Authorise this host's key first:" >&2
  echo "  cat /root/.ssh/id_ed25519_ha.pub    # add to $SOURCE_HOST:/root/.ssh/authorized_keys" >&2
  exit 1
}

step "preflight: is this host safe to take over?"
CONFLICTS=0
for port in 3000 6379 80 443; do
  if ss -ltnH "sport = :$port" 2>/dev/null | grep -q .; then
    warn "port $port is already in use: $(ss -ltnpH "sport = :$port" 2>/dev/null | awk '{print $6}' | head -1)"
    CONFLICTS=$((CONFLICTS + 1))
  else
    ok "port $port free"
  fi
done
if [ -d "$APP_DIR" ] && [ -n "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]; then
  if [ "$ADOPT" = "1" ]; then
    ok "$APP_DIR already populated — adopting (resuming an interrupted run)"
  else
    warn "$APP_DIR is not empty — provisioning would overwrite it (pass --adopt to resume)"
    CONFLICTS=$((CONFLICTS + 1))
  fi
else
  ok "$APP_DIR empty or absent"
fi
for unit in primecare.service cloudflared.service redis-stack-server.service; do
  if systemctl list-unit-files --no-legend "$unit" 2>/dev/null | grep -q .; then
    if [ "$ADOPT" = "1" ]; then
      ok "$unit already installed — adopting"
    else
      warn "$unit already exists on this host (pass --adopt to resume)"
      CONFLICTS=$((CONFLICTS + 1))
    fi
  fi
done
AVAIL_GB=$(df -BG --output=avail / | tail -1 | tr -dc '0-9')
if [ "${AVAIL_GB:-0}" -lt 5 ]; then
  warn "only ${AVAIL_GB}G free on / — the app plus node_modules needs ~2 GB"
  CONFLICTS=$((CONFLICTS + 1))
else
  ok "${AVAIL_GB}G free on /"
fi
if [ "$CONFLICTS" -gt 0 ]; then
  echo
  echo "Preflight found $CONFLICTS conflict(s). Nothing was changed. Resolve them, or pass a different --app-dir." >&2
  exit 1
fi
ok "preflight clean"

if [ "$PREFLIGHT" = "1" ]; then
  echo
  echo "Preflight only (--preflight). Re-run without it to provision."
  exit 0
fi

step "installing base packages"
if command -v dnf >/dev/null 2>&1; then
  dnf -y install curl rsync gnupg2 python3 policycoreutils >/dev/null
  ok "dnf packages present"
elif command -v apt-get >/dev/null 2>&1; then
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl rsync gnupg python3 >/dev/null
  ok "apt packages present"
else
  echo "neither dnf nor apt-get found" >&2; exit 1
fi

step "copying the pinned Node runtime from $SOURCE_HOST"
if [ ! -x /opt/primecare/node ]; then
  mkdir -p /opt/primecare
  rsync -a -e "$RSYNC_SSH" "root@$SOURCE_HOST:/opt/primecare/node" /opt/primecare/node
fi
if /opt/primecare/node --version >/dev/null 2>&1; then
  ok "node $(/opt/primecare/node --version)"
else
  warn "the copied Node binary does not run here (different libc?) — install Node 22+ from your OS repo and set ExecStart accordingly"
fi

step "copying redis-stack from $SOURCE_HOST"
if [ ! -x /opt/redis-stack/bin/redis-stack-server ]; then
  mkdir -p /opt/redis-stack
  rsync -a -e "$RSYNC_SSH" "root@$SOURCE_HOST:/opt/redis-stack/" /opt/redis-stack/
fi
if /opt/redis-stack/bin/redis-stack-server --version >/dev/null 2>&1; then
  ok "$(/opt/redis-stack/bin/redis-stack-server --version)"
else
  # A build copied from another distribution is linked against its libc; on
  # Rocky 9 (glibc 2.34) the Ubuntu build does not run, so install the vendor
  # package instead of pretending the copy worked.
  warn "copied redis-stack does not run here — installing from the Redis repo"
  if command -v dnf >/dev/null 2>&1; then
    rpm --import https://packages.redis.io/gpg || true
    cat >/etc/yum.repos.d/redis.repo <<'EOF'
[redis]
name=Redis Repository
baseurl=https://packages.redis.io/rpm/rhel9
enabled=1
gpgcheck=1
gpgkey=https://packages.redis.io/gpg
EOF
    dnf -y install redis-stack-server >/dev/null
  fi
  if /opt/redis-stack/bin/redis-stack-server --version >/dev/null 2>&1; then
    ok "$(/opt/redis-stack/bin/redis-stack-server --version)"
  elif command -v redis-stack-server >/dev/null 2>&1; then
    ok "redis-stack-server on PATH: $(redis-stack-server --version)"
  else
    warn "redis-stack is NOT available — the app still runs (rate limiting degrades to per-process memory), but fix this before calling the host ready"
  fi
fi

step "installing cloudflared"
if ! command -v cloudflared >/dev/null 2>&1; then
  if command -v dnf >/dev/null 2>&1; then
    curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg >/etc/pki/rpm-gpg/RPM-GPG-KEY-cloudflare
    cat >/etc/yum.repos.d/cloudflared.repo <<'EOF'
[cloudflared]
name=cloudflared
baseurl=https://pkg.cloudflare.com/cloudflared/rpm
enabled=1
gpgcheck=1
gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-cloudflare
EOF
    dnf -y install cloudflared >/dev/null
  else
    install -d /usr/share/keyrings
    curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg >/usr/share/keyrings/cloudflare-main.gpg
    echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" \
      >/etc/apt/sources.list.d/cloudflared.list
    apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq cloudflared >/dev/null
  fi
fi
ok "$(cloudflared --version 2>&1 | head -1)"

step "user and directories"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR" /root/secrets /etc/cloudflared /root/backups/pg
chmod 700 /root/secrets /root/backups/pg
ok "user $APP_USER, $APP_DIR"

step "copying the application (code + build artefacts)"
rsync -a --delete -e "$RSYNC_SSH" \
  --exclude '.git' --exclude '.env' --exclude '.env.*' --exclude '*.log' \
  "root@$SOURCE_HOST:$APP_DIR/" "$APP_DIR/"
chown -R root:root "$APP_DIR"
chmod -R aX "$APP_DIR"
chmod -R u+rX "$APP_DIR"
# The code is copied without .git, so the build stamp has nothing to read and
# /livez reported "unknown" on the first host provisioned this way. Stamp the
# same commit the source host is serving.
SRC_SHA=$("${SSH[@]}" "git -C $APP_DIR rev-parse HEAD 2>/dev/null" || true)
if [ -n "$SRC_SHA" ]; then
  if grep -q '^GIT_SHA=' /root/secrets/primecare.env; then
    sed -i "s|^GIT_SHA=.*|GIT_SHA=\"$SRC_SHA\"|" /root/secrets/primecare.env
  else
    printf '\n# Stamp of the code this host runs (copied without .git).\nGIT_SHA="%s"\n' "$SRC_SHA" >>/root/secrets/primecare.env
  fi
  chmod 600 /root/secrets/primecare.env
  ok "build stamp GIT_SHA=${SRC_SHA:0:7}"
else
  warn "could not read the source commit; /livez will report build=unknown"
fi
ok "$(du -sh "$APP_DIR" | cut -f1) in $APP_DIR"

step "copying secrets (never into git)"
rsync -a -e "$RSYNC_SSH" "root@$SOURCE_HOST:/root/secrets/" /root/secrets/
rsync -a -e "$RSYNC_SSH" "root@$SOURCE_HOST:/etc/cloudflared/token" /etc/cloudflared/token
chmod 600 /root/secrets/* /etc/cloudflared/token 2>/dev/null || true
chmod 700 /root/secrets
ok "secrets + tunnel token in place"

step "installing systemd units"
for unit in "$APP_DIR"/deploy/systemd/*.service "$APP_DIR"/deploy/systemd/*.timer; do
  [ -e "$unit" ] || continue
  install -m 644 "$unit" "/etc/systemd/system/$(basename "$unit")"
done
# The ops scripts the units call.
mkdir -p /usr/local/bin /usr/local/lib
# Paths matter: the notify lib and the weekly report live in lib/, the task
# scripts in bin/. Getting this wrong aborted an earlier run halfway.
for script in primecare-watchdog.sh primecare-bootcheck.sh reverse-tunnel-healthcheck.sh \
              primecare-pg-backup.sh primecare-pg-restore-drill.sh uptime-report \
              primecare-resend-rotate; do
  if [ -x "/usr/local/bin/$script" ]; then continue; fi
  if "${SSH[@]}" "test -f /usr/local/bin/$script" 2>/dev/null; then
    "${SSH[@]}" "cat /usr/local/bin/$script" > "/usr/local/bin/$script" && chmod 755 "/usr/local/bin/$script" \
      && ok "installed bin/$script" || warn "could not install bin/$script"
  else
    warn "bin/$script not present on the source host (skipped)"
  fi
done
for lib in primecare-notify.sh uptime-weekly.sh; do
  if [ -x "/usr/local/lib/$lib" ]; then continue; fi
  "${SSH[@]}" "cat /usr/local/lib/$lib" > "/usr/local/lib/$lib" 2>/dev/null \
    && chmod 755 "/usr/local/lib/$lib" && ok "installed lib/$lib" || warn "could not install lib/$lib"
done
if [ ! -f /usr/local/lib/primecare-alert.env ]; then
  "${SSH[@]}" 'cat /usr/local/lib/primecare-alert.env' >/usr/local/lib/primecare-alert.env 2>/dev/null || true
fi
[ -f /usr/local/lib/primecare-alert.env ] && chmod 600 /usr/local/lib/primecare-alert.env
systemctl daemon-reload
ok "units installed"

step "starting the application (before the tunnel)"
systemctl enable --now redis-stack-server.service >/dev/null 2>&1 || true
systemctl is-active --quiet redis-stack-server && ok "redis active" || warn "redis is NOT active"
systemctl enable --now primecare.service >/dev/null 2>&1 || true
# Wait for the app to answer locally BEFORE the tunnel joins the pool: a
# connector that starts first would send live traffic to a host that is not
# serving yet, and the Worker would read that as "origin down".
for i in $(seq 1 30); do
  curl -fsS -m 3 http://127.0.0.1:3000/livez >/dev/null 2>&1 && break
  sleep 2
done
if systemctl is-active --quiet primecare && curl -fsS -m 5 http://127.0.0.1:3000/livez >/dev/null 2>&1; then
  ok "primecare active and answering"
else
  warn "primecare is NOT answering — investigate before joining the tunnel"
  warn "journalctl -u primecare -n 50"
  if [ "$ROLE" = "primary" ]; then
    echo "Refusing to add a tunnel connector to a host that cannot serve." >&2
    exit 1
  fi
fi

step "joining the tunnel (second connector for the same tunnel)"
systemctl enable --now cloudflared.service >/dev/null 2>&1 || true
sleep 5
systemctl is-active --quiet cloudflared && ok "cloudflared active" || warn "cloudflared is NOT active"

step "operations timers (role: $ROLE)"
if [ "$ROLE" = "primary" ]; then
  systemctl enable --now primecare-watchdog.timer \
    primecare-uptime-weekly.timer primecare-pg-backup.timer primecare-pg-restore-drill.timer >/dev/null 2>&1 || true
  # Deliberately NOT enabled: reverse-tunnel-healthcheck.timer. It guards the
  # Muse → bastion reverse SSH tunnel, which lives on one specific host
  # (vm-17, listener 127.0.0.1:2222). Enabling it here restarts a tunnel this
  # machine does not serve.
  systemctl disable --now reverse-tunnel-healthcheck.timer >/dev/null 2>&1 || true
  ok "watchdog, weekly report, backup, restore drill enabled (muse tunnel check left alone)"
else
  # A standby that also emails and dumps would double every notification.
  systemctl disable --now primecare-watchdog.timer \
    primecare-uptime-weekly.timer primecare-pg-backup.timer primecare-pg-restore-drill.timer >/dev/null 2>&1 || true
  ok "timers left off (standby): the app and the tunnel still serve traffic"
fi

step "verifying"
curl -fsS -m 10 http://127.0.0.1:3000/livez && echo && ok "local /livez answers" || warn "local /livez did not answer"
curl -fsS -m 10 http://127.0.0.1:3000/healthz && echo && ok "local /healthz answers (database reachable)" || warn "local /healthz did not answer"
printf '\nDone. The tunnel now has an extra connector; verify from outside:\n'
printf '  curl -sD- -o /dev/null https://www.berkatinsani.id/livez | grep -i x-served-by\n'
printf '  curl -s https://www.berkatinsani.id/livez | jq -r .build\n'
