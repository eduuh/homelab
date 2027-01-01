#!/usr/bin/env bash
#
# Install (or update) Docker and the containers in network/pi/ on the Solar
# Assistant Pi. Idempotent: re-run after editing anything in network/pi/, or to
# rebuild the Pi after a Solar Assistant reflash.
#
# Touches only /etc/docker, the Docker apt source, /opt/homelab and one unit,
# battery-reader.service - never
# Solar Assistant's own files, services or ports.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/inverter-view.sh"
fetch_inverter_view

# Host keys pinned in network/keys/known_hosts: this script carries the ntfy
# topic from Proxmox to the Pi, so a key mismatch aborts before it is sent.
KH="$REPO_ROOT/network/keys/known_hosts"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$KH"
          -o LogLevel=ERROR -o ConnectTimeout=8)
pi() { ssh "${SSH_OPTS[@]}" "$SOLARPI_USER@$SOLARPI_HOST" "$@"; }

echo "==> Docker on $SOLARPI_HOST"
pi 'sudo bash -s' < <(cat <<REMOTE
set -euo pipefail
mkdir -p /etc/docker
new='$(cat "$REPO_ROOT/network/pi/daemon.json")'
if ! printf '%s\n' "\$new" | cmp -s - /etc/docker/daemon.json; then
  printf '%s\n' "\$new" > /etc/docker/daemon.json
  changed=1
fi
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=\$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian \$(. /etc/os-release && echo \$VERSION_CODENAME) stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin
elif [ -n "\${changed:-}" ]; then
  systemctl restart docker
fi
# The Pi was a backup Tailscale subnet router until 2026-12-23. Undo what that
# needed: forwarding back off, and its node key gone (compose's
# --remove-orphans stops the container itself).
if [ -e /etc/sysctl.d/99-homelab-tailscale.conf ]; then
  rm -f /etc/sysctl.d/99-homelab-tailscale.conf
  sysctl -q -w net.ipv4.ip_forward=0
fi
rm -rf /opt/homelab/tailscale-state
docker --version
REMOTE
)

echo "==> shipping network/pi/ to /opt/homelab"
pi 'sudo mkdir -p /opt/homelab/gatus-data && sudo chown "$(id -u):$(id -g)" /opt/homelab'
tar -C "$REPO_ROOT/network/pi" --exclude=gatus.env --exclude=gatus-data -cf - . \
  | pi 'tar -C /opt/homelab -xf -'

echo "==> battery reader"
pi "sudo install -m 644 /dev/stdin /opt/homelab/battery_reader.py" < "$INVERTER_VIEW/reader/battery_reader.py"
pi 'sudo bash -s' <<'REMOTE'
set -euo pipefail
cd /opt/homelab
# The SRNE inverter was read here until 2027-01-01. It is on Proxmox now: solar.toml.
if [ -e /etc/systemd/system/srne-inverter.service ]; then
  systemctl disable -q --now srne-inverter
  rm -f /etc/systemd/system/srne-inverter.service /etc/udev/rules.d/99-srne-inverter.rules \
    srne-inverter.service 99-srne-inverter.rules
  udevadm control --reload
fi
install -m 644 battery-reader.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable -q battery-reader
systemctl restart battery-reader
REMOTE

# The ntfy topic is the only secret. Copy it from nethealth's file on Proxmox,
# straight across, never printed.
if ! pi 'test -s /opt/homelab/gatus.env'; then
  echo "==> ntfy topic from $PVE_HOST"
  ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'printf "NTFY_TOPIC=%s\n" "$(cat /etc/nethealth/ntfy-topic)"' \
    | pi 'umask 077; cat > /opt/homelab/gatus.env'
fi

echo "==> starting containers"
pi 'cd /opt/homelab && sudo docker compose pull -q && sudo docker compose up -d --remove-orphans && sudo docker compose restart gatus >/dev/null && sudo docker compose ps --format "table {{.Name}}\t{{.Status}}"'
echo "==> done. Watchdog UI: http://$SOLARPI_HOST:8090"
