#!/usr/bin/env bash
# Serve the 2TB HDD (ext4, label k8s-bulk) from station over NFS: nfs-bulk and
# the Longhorn backup store to the two nodes and Proxmox (its second vzdump copy
# lives there, and nethealth checks the backups through that mount).
# Idempotent; run as root on station: sudo ./network/station-nfs.sh
# Safe before the disk is in: nofail boots without it, mountpoint= exports nothing.
set -euo pipefail

UUID=23f4370c-ee1b-4642-aae5-0ba94e0cb4e5
NODES=(10.10.0.200 10.10.0.201)
PVE=10.10.0.2
# The Solar Pi pulls its own backup snapshots from here (network/pi/backup-pull):
# read-only, so nothing on the Pi can change station's copy. no_root_squash
# because backupstore/ is root-only; harmless on a read-only export.
SOLARPI=10.10.0.105

pacman -S --needed --noconfirm nfs-utils
mkdir -p /srv/k8s-bulk /srv/longhorn-backup

grep -q "$UUID" /etc/fstab || cat >> /etc/fstab <<EOF
UUID=$UUID /srv/k8s-bulk ext4 defaults,noatime,nofail 0 2
/srv/k8s-bulk/longhorn-backup /srv/longhorn-backup none bind,nofail,x-systemd.requires-mounts-for=/srv/k8s-bulk 0 0
EOF
systemctl daemon-reload
mount -a

# Own fsid per export: the bind mount shares the bulk filesystem, and without
# distinct fsids mountd resolves one export's paths inside the other.
opts="rw,sync,no_subtree_check,no_root_squash"
{
  for n in "${NODES[@]}" "$PVE"; do
    echo "/srv/longhorn-backup $n($opts,fsid=101,mountpoint=/srv/longhorn-backup)"
  done
  echo "/srv/longhorn-backup $SOLARPI(ro,sync,no_subtree_check,no_root_squash,fsid=101,mountpoint=/srv/longhorn-backup)"
  for n in "${NODES[@]}"; do
    echo "/srv/k8s-bulk $n($opts,fsid=102,mountpoint=/srv/k8s-bulk)"
  done
} > /etc/exports.d/k8s-bulk.exports

systemctl enable --now nfsv4-server
exportfs -ra

for ip in "${NODES[@]}" "$PVE" "$SOLARPI"; do
  ufw allow from "$ip" to any port 2049 proto tcp comment nfs
done

exportfs -v
