#!/usr/bin/env bash
# Proxmox side of moving the 2TB HDD to station. Run from a workstation.
#   ./network/proxmox-hdd-move.sh release   before powering Proxmox off to pull the disk
#   ./network/proxmox-hdd-move.sh attach    once station serves NFS (network/station-nfs.sh)
# The vzdump job keeps storage id pve-dump-alt; only its backend changes.
set -euo pipefail

PVE=root@10.10.0.2
STATION=10.10.0.204

case "${1:-}" in
release)
  ssh "$PVE" bash -s <<'EOF'
set -euo pipefail
pvesm set pve-dump-alt --disable 1 2>/dev/null || true
pvesh set /cluster/backup/441fd6a6-b4f0-4bcf-803e-e0b2ae744fe6 --enabled 0
sed -i '\#^/srv/\(longhorn-backup\|k8s-bulk\) #d' /etc/exports
exportfs -ra
sed -i '\#[[:space:]]/srv/\(longhorn-backup\|k8s-bulk\)[[:space:]]#d' /etc/fstab
systemctl daemon-reload
# Lazy: if the disk is already gone the mounts are dead and a plain umount hangs.
umount -l /srv/longhorn-backup 2>/dev/null || true
umount -l /srv/k8s-bulk 2>/dev/null || true
rmdir /srv/longhorn-backup /srv/k8s-bulk 2>/dev/null || true
cat /etc/exports; grep srv /etc/fstab; lsblk -o NAME,SIZE,MODEL,MOUNTPOINTS
EOF
  ;;
attach)
  ssh "$PVE" STATION="$STATION" bash -s <<'EOF'
set -euo pipefail
if grep -q '^dir: pve-dump-alt$' /etc/pve/storage.cfg; then
  pvesm remove pve-dump-alt
fi
pvesm status --storage pve-dump-alt >/dev/null 2>&1 ||
  pvesm add nfs pve-dump-alt --server "$STATION" --export /srv/longhorn-backup \
    --content backup --content-dirs backup=pve-dump/dump \
    --options vers=4.2 --prune-backups keep-last=2
pvesh set /cluster/backup/441fd6a6-b4f0-4bcf-803e-e0b2ae744fe6 --enabled 1
pvesm status --storage pve-dump-alt
pvesm list pve-dump-alt
EOF
  ;;
*) echo "usage: $0 release|attach" >&2; exit 2 ;;
esac
