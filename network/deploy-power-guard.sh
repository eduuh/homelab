#!/usr/bin/env bash
#
# Install (or update) the critical-battery shutdown guard on the Proxmox host.
# Idempotent — re-run after editing power-guard.sh.
#
# The MQTT password is read from the SOPS-sealed store rather than baked into
# the script, and lands in a root-only file on the host.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(-o "ProxyCommand=nc %h %p" -o BatchMode=yes -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8)

: "${MQTT_PASS:?set MQTT_PASS in the environment (the solar-assistant broker password)}"

echo "==> shipping power-guard to $PVE_HOST"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" \
  'cat > /usr/local/bin/power-guard && chmod +x /usr/local/bin/power-guard' \
  < "$REPO_ROOT/network/power-guard.sh"

echo "==> installing broker credential (root-only)"
printf '%s' "$MQTT_PASS" | ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" \
  'cat > /etc/power-guard.pass && chmod 600 /etc/power-guard.pass'

echo "==> installing cron entry (every minute)"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'bash -s' <<'REMOTE'
apt-get install -y bc mosquitto-clients >/dev/null 2>&1 || true

cat > /etc/cron.d/power-guard <<'CRON'
# Graceful shutdown when the battery is nearly flat during a grid outage.
# Every minute: it needs to react inside the last hour of runtime, and a poll
# this cheap (one MQTT read) costs nothing.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
* * * * * root /usr/local/bin/power-guard >/dev/null 2>&1
CRON
chmod 644 /etc/cron.d/power-guard
mkdir -p /var/lib/power-guard
systemctl restart cron 2>/dev/null || service cron restart 2>/dev/null || true
echo "  cron installed"
REMOTE

echo "==> current view from the host"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" '/usr/local/bin/power-guard --status'

cat <<'EOF'

==> installed. Two things to know:

  Disable at any time:  ssh root@PVE 'touch /etc/power-guard.disabled'
  Watch it think:       ssh root@PVE 'tail -f /var/log/power-guard.log'

  This only helps if the host powers itself back on when mains returns.
  Check the BIOS "Restore on AC power loss" setting is set to Power On —
  it cannot be read or set from the OS.
EOF
