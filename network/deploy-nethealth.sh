#!/usr/bin/env bash
#
# Install (or update) the daily network health check on the Proxmox host.
# Idempotent — re-run after editing nethealth-daily.sh.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8)
# nc proxy is a macOS workaround (as in backup.sh); Linux hosts may not have nc.
[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")

echo "==> shipping nethealth to $PVE_HOST"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'cat > /usr/local/bin/nethealth && chmod +x /usr/local/bin/nethealth' \
  < "$REPO_ROOT/network/nethealth-daily.sh"

echo "==> installing cron entry (07:00 daily)"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'bash -s' <<'REMOTE'
cat > /etc/cron.d/nethealth <<'CRON'
# Daily network health check — writes /var/log/nethealth/YYYY-MM-DD.json
# Runs on the always-on host on purpose: a check that needs a laptop lid open
# cannot see the outage that happened overnight.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
0 7 * * * root /usr/local/bin/nethealth >> /var/log/nethealth/run.log 2>&1
CRON
chmod 644 /etc/cron.d/nethealth
mkdir -p /var/log/nethealth
systemctl restart cron 2>/dev/null || service cron restart 2>/dev/null || true
echo "  cron installed:"; cat /etc/cron.d/nethealth | grep -v '^#' | grep .
REMOTE

echo "==> smoke test (runs the check now)"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" '/usr/local/bin/nethealth' || true
echo "==> done. Pull results with: ./network/sync-health.sh"
