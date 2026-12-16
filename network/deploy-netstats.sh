#!/usr/bin/env bash
#
# Install the usage/speed collector on the Proxmox host. Idempotent.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8)
# nc proxy is a macOS workaround (as in backup.sh); Linux hosts may not have nc.
[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")

echo "==> shipping netstats to $PVE_HOST"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'cat > /usr/local/bin/netstats && chmod +x /usr/local/bin/netstats' \
  < "$REPO_ROOT/network/netstats.sh"

echo "==> installing cron"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'bash -s' <<'REMOTE'
cat > /etc/cron.d/netstats <<'CRON'
# Internet usage + speed tracking.
#
# Counter sampling every 15 min costs nothing — it reads interface counters.
# The active speed test costs real data, so it runs twice a day on a small
# payload: ~15MB a test, ~900MB a month. Frequent testing would spend more
# bandwidth measuring the line than most things use on it.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
*/15 * * * * root /usr/local/bin/netstats sample >> /var/log/netstats/run.log 2>&1
5 7,19 * * * root /usr/local/bin/netstats speed  >> /var/log/netstats/run.log 2>&1
CRON
chmod 644 /etc/cron.d/netstats
mkdir -p /var/log/netstats
systemctl restart cron 2>/dev/null || service cron restart 2>/dev/null || true
grep -v '^#' /etc/cron.d/netstats | grep . | sed 's/^/  /'
REMOTE

echo "==> priming with a first sample"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" '/usr/local/bin/netstats sample'
echo "==> done. Report with: ./network/netreport.sh"
