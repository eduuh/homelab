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

echo "==> Pi: wrapper, snapshots, backups dirs, one write-only key per dir"
# Keys come from Proxmox: accept only the exact expected shape, so a tampered
# .pub cannot smuggle options or commands into the Pi's authorized_keys.
key_ok() { [[ "$1" =~ ^ssh-ed25519\ [A-Za-z0-9+/]+=*\ pi-backup-(proxmox|longhorn)@proxmox$ ]]; }
pub_px=$(pve 'cat /etc/pi-backup/id_proxmox.pub'); pub_lh=$(pve 'cat /etc/pi-backup/id_longhorn.pub')
key_ok "$pub_px" && key_ok "$pub_lh" || { echo "unexpected public key format from Proxmox - aborting" >&2; exit 1; }
pi 'sudo install -m 755 /dev/stdin /usr/local/bin/rrsync-append-only' < "$REPO_ROOT/network/pi/rrsync-append-only"
pi 'sudo install -m 755 /dev/stdin /usr/local/bin/backup-snapshots' < "$REPO_ROOT/network/pi/backup-snapshots"
printf '%s\n' '# Hard-link snapshots of the Longhorn backup copy (network/pi/backup-snapshots)' \
  '30 6 * * * root /usr/local/bin/backup-snapshots' | pi 'sudo install -m 644 /dev/stdin /etc/cron.d/homelab-backup-snapshots'
{ printf 'command="/usr/bin/rrsync -wo /opt/homelab/backups/proxmox",restrict %s\n' "$pub_px"
  printf 'command="/usr/local/bin/rrsync-append-only",restrict %s\n' "$pub_lh"
} | pi 'set -e; mkdir -p /opt/homelab/backups/proxmox /opt/homelab/backups/longhorn
  f=~/.ssh/authorized_keys; { grep -v "pi-backup.*@proxmox" "$f"; cat; } > "$f.new"
  chmod 600 "$f.new"; mv "$f.new" "$f"; grep -o "command=\"[^\"]*\"" "$f" | sed "s/^/  key: /"'

echo "==> done. First copy: ssh root@$PVE_HOST /usr/local/bin/pi-backup"
