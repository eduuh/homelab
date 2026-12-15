# Longhorn Storage & Backup Strategy

## Overview

This cluster uses Longhorn for replicated block storage, with nightly backups
to NFS on the Proxmox host, plus an NFS-backed `nfs-bulk` class for large data.

## Storage Architecture

### Nodes & Disks

| Node | Role | IP | Longhorn disk | Reserved |
|------|------|----|---------------|----------|
| amd-w-minipc | control-plane (schedulable) | 10.10.0.200 | `/var/lib/longhorn`, ~1TB NVMe | 100 GiB |
| intel-w-laptopvm | worker (libvirt VM, LAN) | 10.10.0.201 | `/var/lib/longhorn` | 30 GiB |

Per-node disk config: `cluster/storage/node-<name>.yaml`.

### Settings

| Setting | Value |
|---------|-------|
| `default-replica-count` | 2 |
| `replica-soft-anti-affinity` | false (replicas must land on separate nodes, so 2 is the maximum) |
| `node-down-pod-deletion-policy` | `delete-both-statefulset-and-deployment-pod` |
| `storage-over-provisioning-percentage` | 100 |
| `storage-minimal-available-percentage` | 15 |

### Disk Tags

Use these tags in StorageClasses or volume selectors:

| Tag | Disks | Use Case |
|-----|-------|----------|
| `nvme` | `/var/lib/longhorn` on both nodes | Fast storage |
| `fast` | Same as `nvme` | Databases, apps needing low latency |

## Storage Classes

| StorageClass | Provisioner | Replicas | Reclaim | Use Case |
|--------------|-------------|----------|---------|----------|
| `longhorn` (default) | Longhorn | 2 | Delete | Critical data (databases, configs) |
| `longhorn-single` | Longhorn | 1 | Delete | Non-critical, re-downloadable data (caches, downloads) |
| `longhorn-media` | Longhorn | 1 (best-effort locality) | Retain | The media library |
| `longhorn-static` | Longhorn | - | Delete | Created by Longhorn for pre-provisioned volumes |
| `nfs-bulk` | `nfs.csi.k8s.io` | - (NFS) | Retain | Bulk data on `10.10.0.204:/srv/k8s-bulk` (station's HDD), one subdirectory per PVC |

`longhorn` is defined by the Helm values in `longhorn.yaml`; `nfs-bulk` and the
NFS CSI driver are in `csi-driver-nfs.yaml`.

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

### Backup Target

`nfs://10.10.0.204:/srv/longhorn-backup` (NFS on station's HDD, outside the cluster).

### Recurring Jobs

| Job | Schedule | Retention | Description |
|-----|----------|-----------|-------------|
| `daily-backup` | 2 AM daily | 7 | Backup to NFS |
| `weekly-backup` | 4 AM Sunday | 4 | Weekly backup |
| `frequent-snapshot` | Every 6 hours | 8 | Local snapshots |

All three jobs are in the `default` group, so every volume gets them
(`recurring-job-group.longhorn.io/default=enabled`) unless it is moved to
another group. The media library volume is in `no-backup`.

### Opting a Volume Out of Backups

```bash
kubectl label volumes.longhorn.io <volume-name> -n longhorn-system \
  recurring-job-group.longhorn.io/default- \
  recurring-job-group.longhorn.io/no-backup=enabled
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

### Backup Target Health

```bash
# AVAILABLE should be true and LASTSYNCEDAT recent
kubectl get backuptargets.longhorn.io -n longhorn-system
```

## Troubleshooting

### Backup Failed

1. Check the backup target is available (the NFS server is the Proxmox host,
   `10.10.0.2`, outside the cluster):
   ```bash
   kubectl get backuptargets.longhorn.io -n longhorn-system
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
| `cluster/storage/longhorn-media-storageclass.yaml` | `longhorn-media` StorageClass |
| `cluster/storage/csi-driver-nfs.yaml` | NFS CSI driver and the `nfs-bulk` StorageClass |
| `cluster/storage/longhorn-recurring-jobs.yaml` | Recurring backup/snapshot jobs |
| `cluster/storage/node-*.yaml` | Per-node disk configuration |
