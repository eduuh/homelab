#!/usr/bin/env bash
#
# Install (or update) the inverter bridge on the Solar Assistant Pi.
# Idempotent. It installs only: Solar Assistant keeps running until you switch,
# as network/pi/inverter-bridge.service describes.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/inverter-view.sh"
fetch_readers inverter_bridge.py

# Host keys pinned in network/keys/known_hosts: this carries the broker password
# from Proxmox to the Pi, so a key mismatch aborts before it is sent.
KH="$REPO_ROOT/network/keys/known_hosts"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$KH"
          -o LogLevel=ERROR -o ConnectTimeout=8 -o IdentitiesOnly=yes)
pi() { ssh "${SSH_OPTS[@]}" -i "$REPO_ROOT/$SOLARPI_KEY" "$SOLARPI_USER@$SOLARPI_HOST" "$@"; }

echo "==> broker password from $PVE_HOST"
ssh "${SSH_OPTS[@]}" -i "$REPO_ROOT/$PVE_KEY" "$PVE_USER@$PVE_HOST" 'cat /etc/power-guard.pass' \
  | pi 'sudo install -m 600 -o root -g root /dev/stdin /etc/inverter-bridge.pass'

echo "==> program and unit"
pi 'sudo install -D -m 644 -o root -g root /dev/stdin /opt/homelab/inverter_bridge.py' \
  < "$READERS/inverter_bridge.py"
pi 'sudo install -m 644 -o root -g root /dev/stdin /etc/systemd/system/inverter-bridge.service && sudo systemctl daemon-reload' \
  < "$REPO_ROOT/network/pi/inverter-bridge.service"

echo "==> installed, not started. On the Pi:"
echo "    sudo systemctl start inverter-bridge   # switch to the bridge"
echo "    sudo systemctl start influx-bridge     # back to Solar Assistant"
