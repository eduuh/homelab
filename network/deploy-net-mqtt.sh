#!/usr/bin/env bash
#
# Install (or update) the network→MQTT bridge on the Proxmox host.
# Idempotent — re-run after editing net-mqtt.sh.
#
# Reuses /etc/power-guard.pass for the broker credential, so there is one
# secret on the host rather than two copies of the same one.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8)
# nc proxy is a macOS workaround (as in backup.sh); Linux hosts may not have nc.
[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")

echo "==> shipping net-mqtt to $PVE_HOST"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" \
  'cat > /usr/local/bin/net-mqtt && chmod +x /usr/local/bin/net-mqtt' \
  < "$REPO_ROOT/network/net-mqtt.sh"

echo "==> installing cron entry (every 5 minutes)"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'bash -s' <<'REMOTE'
cat > /etc/cron.d/net-mqtt <<'CRON'
# Network telemetry -> MQTT -> Home Assistant.
# Every 5 minutes: matches the resolution of the netstats counters it reads,
# and the entities carry expire_after 1200 so two missed runs show as
# Unavailable rather than a stale value.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
*/5 * * * * root /usr/local/bin/net-mqtt >/dev/null 2>&1
CRON
chmod 644 /etc/cron.d/net-mqtt
systemctl restart cron 2>/dev/null || service cron restart 2>/dev/null || true
echo "  cron installed"
REMOTE

echo "==> announcing entities to Home Assistant + first sample"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" '/usr/local/bin/net-mqtt --announce'
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" '/usr/local/bin/net-mqtt --dry-run'

echo "==> done"
