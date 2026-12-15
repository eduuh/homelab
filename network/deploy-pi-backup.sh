#!/usr/bin/env bash
#
# Install (or update) the nightly backup copy from Proxmox to the Solar
# Assistant Pi (network/pi-backup.sh). Idempotent.
#   - Proxmox: its own key in /etc/pi-backup, the Pi's pinned host key, the
#     script at /usr/local/bin/pi-backup, cron at 05:45.
#   - Pi: /opt/homelab/backups/{proxmox,longhorn}, one key per folder,
#     write-only (rrsync -wo); the longhorn key also cannot delete (-no-del).

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"
KH="$REPO_ROOT/network/keys/known_hosts"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$KH"
          -o LogLevel=ERROR -o ConnectTimeout=8)
pve() { ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "$@"; }
pi()  { ssh "${SSH_OPTS[@]}" "$SOLARPI_USER@$SOLARPI_HOST" "$@"; }

echo "==> Proxmox: key, pinned Pi host key, script, cron"
pve 'install -d -m 700 /etc/pi-backup && for k in proxmox longhorn; do [ -s /etc/pi-backup/id_$k ] || ssh-keygen -q -t ed25519 -N "" -C pi-backup-$k@proxmox -f /etc/pi-backup/id_$k; done; rm -f /etc/pi-backup/id_ed25519 /etc/pi-backup/id_ed25519.pub'
grep "^$SOLARPI_HOST " "$KH" | pve 'cat > /etc/pi-backup/known_hosts'
pve 'cat > /usr/local/bin/pi-backup && chmod 755 /usr/local/bin/pi-backup' < "$REPO_ROOT/network/pi-backup.sh"
pve "cat > /etc/cron.d/pi-backup" <<'CRON'
# Third copy of the backups on the Solar Assistant Pi - see network/pi-backup.sh
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
45 5 * * * root /usr/local/bin/pi-backup >> /var/log/pi-backup.log 2>&1
CRON

echo "==> Pi: backups dirs and one write-only key per dir"
pub_px=$(pve 'cat /etc/pi-backup/id_proxmox.pub'); pub_lh=$(pve 'cat /etc/pi-backup/id_longhorn.pub')
pi "mkdir -p /opt/homelab/backups/proxmox /opt/homelab/backups/longhorn
    f=~/.ssh/authorized_keys; grep -v 'pi-backup.*@proxmox' \$f > \$f.new
    echo 'command=\"/usr/bin/rrsync -wo /opt/homelab/backups/proxmox\",restrict $pub_px' >> \$f.new
    echo 'command=\"/usr/bin/rrsync -wo -no-del /opt/homelab/backups/longhorn\",restrict $pub_lh' >> \$f.new
    chmod 600 \$f.new && mv \$f.new \$f
    grep -o 'rrsync [^\"]*' \$f | sed 's/^/  key: /'"

echo "==> done. First copy: ssh root@$PVE_HOST /usr/local/bin/pi-backup"
