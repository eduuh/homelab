#!/usr/bin/env bash
#
# Install (or update) the Solar Pi's own backup copy, which the Pi PULLS
# (network/pi/backup-pull). Idempotent. Needs station exporting its backup
# share read-only to the Pi (network/station-nfs.sh).
#   Pi:      read-only NFS mount of station's share (mounted on demand), a
#            root key for Proxmox, Proxmox's pinned host key, the script,
#            cron at 05:45, and a heartbeat token in gatus.env
#   Proxmox: that key, allowed only `rrsync -ro /var/lib/vz/dump`
# Then run deploy-pi.sh so Gatus loads the heartbeat endpoint.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"
KH="$REPO_ROOT/network/keys/known_hosts"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$KH"
          -o LogLevel=ERROR -o ConnectTimeout=8)
pve() { ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "$@"; }
pi()  { ssh "${SSH_OPTS[@]}" "$SOLARPI_USER@$SOLARPI_HOST" "$@"; }

echo "==> Pi: mount, key, pinned Proxmox host key, heartbeat token"
grep "^$PVE_HOST " "$KH" | pi 'sudo install -D -m 644 /dev/stdin /etc/homelab/known_hosts'
pi 'sudo bash -s' <<'REMOTE'
set -euo pipefail
mkdir -p /mnt/station-backups
line='10.10.0.204:/srv/longhorn-backup /mnt/station-backups nfs4 ro,soft,timeo=150,retrans=3,nofail,noauto,x-systemd.automount,x-systemd.idle-timeout=600,noexec,nosuid,nodev 0 0'
grep -q ' /mnt/station-backups ' /etc/fstab || echo "$line" >> /etc/fstab
systemctl daemon-reload
systemctl restart mnt-station\\x2dbackups.automount 2>/dev/null || true
[ -s /root/.ssh/pull-proxmox ] || { install -d -m 700 /root/.ssh; ssh-keygen -q -t ed25519 -N "" -C pi-pull@solar-pi -f /root/.ssh/pull-proxmox; }
grep -q '^BACKUP_HEARTBEAT_TOKEN=' /opt/homelab/gatus.env \
  || printf 'BACKUP_HEARTBEAT_TOKEN=%s\n' "$(openssl rand -hex 24)" >> /opt/homelab/gatus.env
REMOTE

echo "==> Proxmox: the Pi's key, read-only to the dump folder"
pub=$(pi 'sudo cat /root/.ssh/pull-proxmox.pub')
[[ "$pub" =~ ^ssh-ed25519\ [A-Za-z0-9+/]+=*\ pi-pull@solar-pi$ ]] || { echo "unexpected key format from the Pi - aborting" >&2; exit 1; }
k=$(awk '{print $2}' <<< "$pub")   # validated base64 above, safe to pass on
printf 'command="/usr/bin/rrsync -ro /var/lib/vz/dump",restrict %s\n' "$pub" \
  | pve "f=/root/.ssh/authorized_keys; grep -qF '$k' \$f || cat >> \$f; grep -c pi-pull@solar-pi \$f | sed 's/^/  pi-pull keys: /'"

echo "==> Pi: script and cron"
pi 'sudo install -m 755 /dev/stdin /usr/local/bin/backup-pull' < "$REPO_ROOT/network/pi/backup-pull"
printf '%s\n' '# The Pi pulls its own backup snapshots (network/pi/backup-pull)' \
  '45 5 * * * root /usr/local/bin/backup-pull' | pi 'sudo install -m 644 /dev/stdin /etc/cron.d/homelab-backup-pull'

echo "==> done. Run deploy-pi.sh for the Gatus heartbeat, then: ssh pi sudo backup-pull"
