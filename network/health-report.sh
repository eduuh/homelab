#!/usr/bin/env bash
# Read-only status of the firewall, Proxmox and the Solar Pi, using only the
# restricted homelab-health key (deploy-health-key.sh) - works when 1Password
# is locked, and that key can run nothing but the report.
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
opts=(-i "$HOME/.ssh/homelab-health" -o IdentitiesOnly=yes -o IdentityAgent=none -o ControlPath=none
      -o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$REPO_ROOT/network/keys/known_hosts"
      -o LogLevel=ERROR -o ConnectTimeout=8)
for t in firewall:root@10.10.0.1 proxmox:root@10.10.0.2 solar-pi:solar-assistant@10.10.0.105; do
  echo "== ${t%%:*}"
  ssh "${opts[@]}" "${t#*:}" 2>&1 | sed 's/^/  /' || echo "  UNREACHABLE"
done
