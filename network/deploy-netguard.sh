#!/usr/bin/env bash
#
# Install (or update) netguard on the Proxmox host: every 15 minutes.
# Idempotent - re-run after editing netguard.sh.
#
# First install only: review `netguard unknown` on the host, then approve the
# devices you recognise (`netguard approve` takes them all). Until then every
# device alerts once as NEW.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
          -o LogLevel=ERROR -o ConnectTimeout=8)

echo "==> shipping netguard to $PVE_HOST"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'cat > /usr/local/bin/netguard && chmod +x /usr/local/bin/netguard' \
  < "$REPO_ROOT/network/netguard.sh"

echo "==> installing cron entry (every 15 minutes)"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'bash -s' <<'REMOTE'
cat > /etc/cron.d/netguard <<'CRON'
# netguard: unknown devices and open ways in. Notifies via ntfy on change only.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
*/15 * * * * root /usr/local/bin/netguard > /var/lib/netguard/last-run.txt 2>&1
CRON
chmod 644 /etc/cron.d/netguard
mkdir -p /var/lib/netguard /etc/netguard
# Pin OPNsense's host key once (trust on first use). netguard refuses any other
# key afterwards. If OPNsense is reinstalled, delete the file and re-deploy.
if [ ! -s /etc/netguard/known_hosts ]; then
  ssh-keyscan -t ed25519 10.10.0.1 2>/dev/null > /etc/netguard/known_hosts
  echo "  pinned: $(ssh-keygen -lf /etc/netguard/known_hosts)"
fi
REMOTE

echo "==> run now"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" '/usr/local/bin/netguard' || true
