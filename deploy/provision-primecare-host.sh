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
APP_DIR="/g/primecare-clinic-reimagined"
APP_USER="primecare"

while [ $# -gt 0 ]; do
  case "$1" in
    --source-host) SOURCE_HOST="${2:?}"; shift 2 ;;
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

SSH=(ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 "root@$SOURCE_HOST")
RSYNC_SSH="ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new"

step "checking connectivity to $SOURCE_HOST (tailscale)"
"${SSH[@]}" 'hostname; tailscale ip -4 2>/dev/null | head -1' || {
  echo "cannot reach $SOURCE_HOST over SSH. Authorise this host's key first:" >&2
  echo "  cat /root/.ssh/id_ed25519_ha.pub    # add to $SOURCE_HOST:/root/.ssh/authorized_keys" >&2
  exit 1
}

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
  warn "copied redis-stack does not run here — install redis-stack-server from the Redis packages repo instead"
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
chmod -R a+rX "$APP_DIR"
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
for script in primecare-watchdog.sh primecare-bootcheck.sh reverse-tunnel-healthcheck.sh \
              primecare-notify.sh primecare-pg-backup.sh primecare-pg-restore-drill.sh uptime-weekly.sh; do
  [ -x "/usr/local/bin/$script" ] || "${SSH[@]}" "cat /usr/local/bin/$script" > "/usr/local/bin/$script"
  chmod 755 "/usr/local/bin/$script"
done
[ -f /usr/local/lib/primecare-notify.sh ] || "${SSH[@]}" 'cat /usr/local/lib/primecare-notify.sh' >/usr/local/lib/primecare-notify.sh
[ -f /usr/local/lib/primecare-alert.env ] || "${SSH[@]}" 'cat /usr/local/lib/primecare-alert.env' >/usr/local/lib/primecare-alert.env
chmod 755 /usr/local/lib/primecare-notify.sh
chmod 600 /usr/local/lib/primecare-alert.env
systemctl daemon-reload
ok "units installed"

step "starting the services every host runs"
systemctl enable --now redis-stack-server.service primecare.service cloudflared.service >/dev/null 2>&1 || true
sleep 5
systemctl is-active --quiet primecare && ok "primecare active" || warn "primecare is NOT active — check: journalctl -u primecare -n 50"
systemctl is-active --quiet cloudflared && ok "cloudflared active" || warn "cloudflared is NOT active"
systemctl is-active --quiet redis-stack-server && ok "redis active" || warn "redis is NOT active"

step "operations timers (role: $ROLE)"
if [ "$ROLE" = "primary" ]; then
  systemctl enable --now primecare-watchdog.timer reverse-tunnel-healthcheck.timer \
    primecare-uptime-weekly.timer primecare-pg-backup.timer primecare-pg-restore-drill.timer >/dev/null 2>&1 || true
  ok "watchdog, tunnel healthcheck, weekly report, backup, restore drill enabled"
else
  # A standby that also emails and dumps would double every notification.
  systemctl disable --now primecare-watchdog.timer reverse-tunnel-healthcheck.timer \
    primecare-uptime-weekly.timer primecare-pg-backup.timer primecare-pg-restore-drill.timer >/dev/null 2>&1 || true
  ok "timers left off (standby): the app and the tunnel still serve traffic"
fi

step "verifying"
curl -fsS -m 10 http://127.0.0.1:3000/livez && echo && ok "local /livez answers" || warn "local /livez did not answer"
curl -fsS -m 10 http://127.0.0.1:3000/healthz && echo && ok "local /healthz answers (database reachable)" || warn "local /healthz did not answer"
printf '\nDone. The tunnel now has an extra connector; verify from outside:\n'
printf '  curl -sD- -o /dev/null https://www.berkatinsani.id/livez | grep -i x-served-by\n'
printf '  curl -s https://www.berkatinsani.id/livez | jq -r .build\n'
