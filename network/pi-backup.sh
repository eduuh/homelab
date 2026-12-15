#!/usr/bin/env bash
# Third copy of the backups, on the Solar Assistant Pi. Runs on Proxmox from
# cron (deploy-pi-backup.sh), after the 02:00 Longhorn and 04:30 vzdump runs.
#   Proxmox guest dumps  /var/lib/vz/dump/          -> Pi backups/proxmox/  (mirror; Proxmox keeps last 2)
#   Longhorn backupstore station HDD via pve-dump-alt -> Pi backups/longhorn/ (add only, never delete)
# The Longhorn store otherwise exists only on station's single HDD.
# Two keys, each pinned on the Pi to one folder, write-only (rrsync -wo):
#   id_proxmox  -> backups/proxmox   (may delete: it mirrors keep-last-2)
#   id_longhorn -> backups/longhorn  (-no-del: the Pi refuses deletes, so even a
#                  compromised Proxmox cannot empty the Longhorn copy)
set -euo pipefail

PI=solar-assistant@10.10.0.105
DIR=/etc/pi-backup
STAMP=/var/lib/pi-backup/last-success
LH=/mnt/pve/pve-dump-alt/backupstore
MAX_GB=150   # the Pi's NVMe also carries Solar Assistant; never fill it
SSH_OPTS="-o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$DIR/known_hosts -o ConnectTimeout=10"

fail() {
  echo "pi-backup: $*" >&2
  [ -s /etc/nethealth/ntfy-topic ] && curl -s -m 15 -H "Title: Pi backup copy failed" -H "Priority: high" \
    -d "pi-backup: $*" "https://ntfy.sh/$(cat /etc/nethealth/ntfy-topic)" >/dev/null || true
  exit 1
}

# An unmounted or emptied source must not become an empty copy.
mountpoint -q /mnt/pve/pve-dump-alt || fail "station's backup store is not mounted on Proxmox"
[ -n "$(find "$LH/volumes" -name 'backup_*.cfg' -print -quit 2>/dev/null)" ] || fail "Longhorn backupstore looks empty; not copying"
ls /var/lib/vz/dump/*.zst >/dev/null 2>&1 || fail "no guest dumps in /var/lib/vz/dump"
total=$(du -s --block-size=1G /var/lib/vz/dump "$LH" | awk '{s+=$1} END {print s}')
[ "$total" -le "$MAX_GB" ] || fail "source is ${total} GB, over the ${MAX_GB} GB cap for the Pi"

# -rlt, not -a: the receiving user cannot set root's owner/group.
rsync -rlt --delete -e "ssh -i $DIR/id_proxmox $SSH_OPTS" /var/lib/vz/dump/ "$PI:" || fail "copying guest dumps failed"
rsync -rlt -e "ssh -i $DIR/id_longhorn $SSH_OPTS" "$LH/" "$PI:" || fail "copying the Longhorn backupstore failed"

mkdir -p "$(dirname "$STAMP")"
date +%s > "$STAMP"
echo "pi-backup: done (${total} GB source)"
