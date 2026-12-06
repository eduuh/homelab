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

# Host keys are pinned in network/keys/known_hosts (public keys, verified
# 2026-12-07 against each host's own key file). A mismatch aborts the deploy.
KH="$REPO_ROOT/network/keys/known_hosts"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$KH"
          -o LogLevel=ERROR -o ConnectTimeout=8)

echo "==> shipping netguard to $PVE_HOST"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'cat > /usr/local/bin/netguard && chmod +x /usr/local/bin/netguard' \
  < "$REPO_ROOT/network/netguard.sh"

echo "==> pinning OPNsense's host key for netguard"
grep "^$OPN_HOST " "$KH" | ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" \
  'mkdir -p /etc/netguard && cat > /etc/netguard/known_hosts && ssh-keygen -lf /etc/netguard/known_hosts'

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
REMOTE

echo "==> run now"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" '/usr/local/bin/netguard' || true
