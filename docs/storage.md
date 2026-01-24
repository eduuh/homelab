# Longhorn Storage & Backup Strategy

## Overview

This cluster uses Longhorn for distributed block storage with automated backup to NFS servers.

## Storage Architecture

### Nodes & Disks

| Node | Role | Primary Disk | Extra Disk | Purpose |
|------|------|--------------|------------|---------|
| intel-c-firewall | control-plane | ~100GB NVMe | 1TB NVMe `/var/mnt/backup` | NFS backup server (primary) |
| amd-w-minipc | worker | ~1TB NVMe | - | Primary Longhorn storage |
| intel-w-acemagic | worker | ~1TB NVMe | SSD `/var/mnt/sdb` | Longhorn storage + NFS backup (secondary) |

### Disk Tags

Use these tags in StorageClasses or volume selectors:

| Tag | Disks | Use Case |
|-----|-------|----------|
| `nvme` | System NVMe on both workers | Fast storage |
| `fast` | Same as `nvme` | Databases, apps needing low latency |
| `backup` | `/var/mnt/sdb` on intel-w-acemagic | Secondary backup location |

## Storage Classes

| StorageClass | Replicas | Use Case |
|--------------|----------|----------|
| `longhorn` | 2 | Default - critical data (databases, configs) |
| `longhorn-single` | 1 | Non-critical data (media, downloads, caches) |

### Changing Replica Count on Existing Volumes

PVC `storageClassName` is **immutable after creation**. To change replicas on existing volumes, patch the Longhorn volume directly:

```bash
# Reduce single volume to 1 replica
kubectl patch volumes.longhorn.io <VOLUME_NAME> -n longhorn-system \
  --type='merge' -p '{"spec":{"numberOfReplicas":1}}'

# Reduce all volumes in a namespace to 1 replica
for vol in $(kubectl get pvc -n <NAMESPACE> -o jsonpath='{range .items[*]}{.spec.volumeName}{" "}{end}'); do
  echo "Reducing replicas for $vol"
  kubectl patch volumes.longhorn.io $vol -n longhorn-system \
    --type='merge' -p '{"spec":{"numberOfReplicas":1}}'
done

# Example: Reduce all media volumes to 1 replica
for vol in $(kubectl get pvc -n media -o jsonpath='{range .items[*]}{.spec.volumeName}{" "}{end}'); do
  kubectl patch volumes.longhorn.io $vol -n longhorn-system \
    --type='merge' -p '{"spec":{"numberOfReplicas":1}}'
done
```

### Verify Replica Count

```bash
# Check replica count for all volumes
kubectl get volumes.longhorn.io -n longhorn-system \
  -o custom-columns='NAME:.metadata.name,REPLICAS:.spec.numberOfReplicas'

# Check specific namespace volumes
kubectl get pvc -n media -o jsonpath='{range .items[*]}{.spec.volumeName}{"\n"}{end}' | \
  xargs -I {} kubectl get volumes.longhorn.io {} -n longhorn-system \
  -o custom-columns='NAME:.metadata.name,REPLICAS:.spec.numberOfReplicas'
```

## Backup Configuration

### Backup Targets

- **Primary**: `nfs://nfs-backup.backup.svc.cluster.local:/` (control plane)
- **Secondary**: `nfs://nfs-backup-secondary.backup.svc.cluster.local:/` (intel-w-acemagic)

Longhorn supports only a single configured backup target at a time. The primary NFS server is set as the global backup target in Longhorn settings; the secondary NFS server is available for redundancy but must be manually configured as the backup target (or used for manual backup operations) if the primary becomes unavailable.

### Recurring Jobs

| Job | Schedule | Retention | Description |
|-----|----------|-----------|-------------|
| `daily-backup` | 2 AM daily | 7 | Full backup to NFS |
| `weekly-backup` | 3 AM Sunday | 4 | Weekly full backup |
| `frequent-snapshot` | Every 6 hours | 8 | Local snapshots |

### Enabling Backups on Volumes

Apply labels to volumes to enable recurring jobs:

```bash
# Enable daily backups on a volume
kubectl label volumes.longhorn.io <volume-name> -n longhorn-system \
  recurring-job.longhorn.io/source=enabled \
  recurring-job-group.longhorn.io/daily-backup=enabled

# Enable both daily and weekly backups
kubectl label volumes.longhorn.io <volume-name> -n longhorn-system \
  recurring-job.longhorn.io/source=enabled \
  recurring-job-group.longhorn.io/daily-backup=enabled \
  recurring-job-group.longhorn.io/weekly-backup=enabled

# Enable snapshots
kubectl label volumes.longhorn.io <volume-name> -n longhorn-system \
  recurring-job.longhorn.io/source=enabled \
  recurring-job-group.longhorn.io/frequent-snapshot=enabled
```

### Bulk Apply to All Volumes

```bash
# Apply daily backup to all volumes
kubectl label volumes.longhorn.io -n longhorn-system --all \
  recurring-job.longhorn.io/source=enabled \
  recurring-job-group.longhorn.io/daily-backup=enabled
```

## Restore Procedures

### Restore from Backup

1. **List available backups**:
   ```bash
   kubectl get backups.longhorn.io -n longhorn-system
   ```

2. **Create volume from backup** (via UI or CLI):
   ```bash
   # Using Longhorn UI is recommended for restores
   # Navigate to Backup > Select backup > Restore
   ```

3. **Create PV/PVC for restored volume**:
   ```yaml
   apiVersion: v1
   kind: PersistentVolume
   metadata:
     name: restored-pv
   spec:
     capacity:
       storage: 10Gi
     volumeMode: Filesystem
     accessModes:
       - ReadWriteOnce
     persistentVolumeReclaimPolicy: Retain
     csi:
       driver: driver.longhorn.io
       fsType: ext4
       volumeHandle: <restored-volume-name>
   ---
   apiVersion: v1
   kind: PersistentVolumeClaim
   metadata:
     name: restored-pvc
   spec:
     accessModes:
       - ReadWriteOnce
     resources:
       requests:
         storage: 10Gi
     volumeName: restored-pv
   ```

### Restore from Snapshot

1. **List snapshots** (via Longhorn UI or):
   ```bash
   kubectl get snapshots.longhorn.io -n longhorn-system
   ```

2. **Revert volume to snapshot**:
   - Scale down workload using the volume
   - In Longhorn UI: Volume > Snapshots > Revert
   - Scale workload back up

## Monitoring

### Check Backup Status

```bash
# List recent backups
kubectl get backups.longhorn.io -n longhorn-system --sort-by=.metadata.creationTimestamp

# Check recurring job status
kubectl get recurringjobs.longhorn.io -n longhorn-system

# View backup volume info
kubectl get backupvolumes.longhorn.io -n longhorn-system
```

### Storage Capacity

```bash
# Check node disk usage
kubectl get nodes.longhorn.io -n longhorn-system -o yaml

# Via Longhorn UI: Node tab shows disk usage per node
```

### NFS Server Health

```bash
# Check NFS pods
kubectl get pods -n backup

# Check NFS services
kubectl get svc -n backup
```

## Troubleshooting

### Backup Failed

1. Check NFS server is running:
   ```bash
   kubectl get pods -n backup -l app=nfs-server
   ```

2. Verify backup target connectivity:
   ```bash
   kubectl logs -n longhorn-system -l app=longhorn-manager | grep backup
   ```

3. Check disk space on backup target

### Volume Degraded

1. Check replica status in Longhorn UI
2. Verify node connectivity
3. Check disk health:
   ```bash
   kubectl get nodes.longhorn.io -n longhorn-system
   ```

## Configuration Files

| File | Description |
|------|-------------|
| `cluster/storage/longhorn.yaml` | Longhorn Helm release & settings |
| `cluster/storage/longhorn-storageclass-single.yaml` | Single-replica StorageClass for non-critical data |
| `cluster/storage/longhorn-backup.yaml` | Primary NFS server (control plane) |
| `cluster/storage/longhorn-backup-secondary.yaml` | Secondary NFS server (intel-w-acemagic) |
| `cluster/storage/longhorn-recurring-jobs.yaml` | Recurring backup/snapshot jobs |
| `cluster/storage/node-*.yaml` | Per-node disk configuration |
