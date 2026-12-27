# Longhorn Storage & Backup Strategy

## Overview

This cluster uses Longhorn for replicated block storage, with nightly backups
to NFS on the Proxmox host, plus an NFS-backed `nfs-bulk` class for large data.

## Storage Architecture

### Nodes & Disks

| Node | Role | IP | Longhorn disk | Reserved |
|------|------|----|---------------|----------|
| amd-w-minipc | control-plane (schedulable) | 10.10.0.200 | `/var/lib/longhorn`, ~1TB NVMe | 100 GiB |
| intel-w-desktop | worker (libvirt VM, LAN) | 10.10.0.201 | `/var/lib/longhorn`, ~950 GiB NVMe | 30 GiB |
| intel-w-lenovothinkpad | worker (ThinkPad, LAN) | 10.10.0.202 | `/var/mnt/portable`, 500 GiB NVMe | 30 GiB |

Per-node disk config: `cluster/storage/node-<name>.yaml`.

### Settings

| Setting | Value |
|---------|-------|
| `default-replica-count` | 2 |
| `replica-soft-anti-affinity` | false (replicas must land on separate nodes, so 3 is the maximum) |
| `node-down-pod-deletion-policy` | `delete-both-statefulset-and-deployment-pod` |
| `storage-over-provisioning-percentage` | 150 |
| `storage-minimal-available-percentage` | 15 |

### Disk Tags

Use these tags in StorageClasses or volume selectors:

| Tag | Disks | Use Case |
|-----|-------|----------|
| `nvme` | The Longhorn disk on every node | Fast storage |
| `fast` | Same as `nvme` | Databases, apps needing low latency |

## Storage Classes

| StorageClass | Provisioner | Replicas | Reclaim | Use Case |
|--------------|-------------|----------|---------|----------|
| `longhorn` (default) | Longhorn | 2 (best-effort locality) | Retain | Critical data (databases, configs) |
| `longhorn-single` | Longhorn | 1 | Delete | Non-critical, re-downloadable data (caches, downloads) |
| `longhorn-media` | Longhorn | 1 (best-effort locality) | Retain | The media library |
| `longhorn-media-vm`, `longhorn-media-thinkpad` | Longhorn | 1 (pinned to that node) | Retain | More room for the media library |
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

### Volumes Reduced to One Replica

Reduced by hand on 2026-12-26; their PVCs still say `longhorn`. A re-created or
restored volume may come back with 2, so patch it again as above.

| Volume | Kept on | Why one copy is enough |
|--------|---------|------------------------|
| Prometheus | `intel-w-desktop` | Metrics are expendable and not backed up. No metrics or metric alerts while this node is down |
| `karakeep-meilisearch` | `intel-w-lenovothinkpad` | Search index, rebuilt from Karakeep's own data |
| `speedtest-tracker-config` | `intel-w-lenovothinkpad` | Speed history, backed up daily |
| `bazarr`, `jellyfin`, `prowlarr`, `radarr`, `sabnzbd`, `sonarr` (`-config`), `netalertx-data` | `amd-w-minipc` | The pods are pinned to this node, so a second copy gave no failover. Backed up daily to station, a different machine |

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
| `daily-backup` | 07:00 UTC daily | 7 | Backup to NFS |
| `weekly-backup` | 07:30 UTC Sunday | 4 | Weekly backup |
| `frequent-snapshot` | Every 6 hours | 8 | Local snapshots |
| `snapshot-cleanup` | 10:00 UTC Sunday | - | Frees space held by leftover system snapshots (`no-backup` group only) |

The first three jobs are in the `default` group, so every volume gets them
(`recurring-job-group.longhorn.io/default=enabled`) unless it is moved to
another group. Media, CI runner and Prometheus volumes are in `no-backup`.

`filesystem-trim` (11:00 UTC Sunday) runs on `default` and `no-backup`. It can
only trim a volume a pod has mounted, and one detached volume fails the whole
job. A volume that is mostly detached (`job-scout-data`, the old `laptop-home`)
goes in `unmounted`, labelled on the PVC like `no-backup` below: the first
three jobs cover that group too, the trim does not.

### Opting a Volume Out of Backups

Label the PVC. Without the `source` label Longhorn ignores the other one:

```yaml
labels:
  recurring-job.longhorn.io/source: enabled
  recurring-job-group.longhorn.io/no-backup: enabled
```

A StatefulSet's `volumeClaimTemplates` only label new PVCs; label existing ones
with `kubectl label pvc`. Backups already taken stay until deleted.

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

## Dumps and Snapshots on `nfs-bulk`

Kept outside Longhorn so they can be read without the cluster: on station
(`10.10.0.204`) they are plain files, readable by root only.

| What | When (UTC) | Kept | On station, under `/srv/k8s-bulk/` |
|------|------------|------|------------------------------------|
| Postgres dumps (`cluster/apps/postgres-backups.yaml`) | 08:00-08:40 daily | 7 days | `<namespace>-postgres-dumps/<timestamp>/<db>.dump` for `authentik`, `forge`, `postiz`, `immich`, `nextcloud` |
| etcd snapshot (`cluster/networking/etcd-snapshot.yaml`) | 02:00 daily | 7 days | `kube-system-etcd-snapshots/etcd-<timestamp>.db` |

**Station is a single point of failure for all of this.** The dumps, the etcd
snapshots and the Longhorn backup target share its one HDD, and it also hosts
the worker VM. While its NFS server is unreachable no backup of any kind is
taken: the jobs hit `activeDeadlineSeconds`, fail, and raise `KubeJobFailed`. If
the disk dies, every backup is gone and only the live volumes are left.

### Database Dumps

Take one now, for example before an upgrade:

```bash
kubectl -n forge create job --from=cronjob/postgres-backup manual-1
kubectl -n forge logs job/manual-1 -f
```

To restore, stop the app, copy the dump off station and feed it to the server.
`--clean` drops the existing objects first. For forge (database `tracker`):

```bash
kubectl -n forge scale deployment forge-api --replicas=0
kubectl -n forge exec -i forge-postgres-0 -- \
  sh -c 'pg_restore -U "$POSTGRES_USER" -d tracker --clean --if-exists --no-owner --exit-on-error --single-transaction' \
  < tracker.dump
kubectl -n forge scale deployment forge-api --replicas=1
```

Flux may scale the app back up on its next sync; `flux suspend kustomization
flux-system` first, and resume it afterwards. `postiz-postgres` also holds
Temporal's `temporal` database: restore it from the same timestamp.

Immich's vector extensions need `public` on the search path, which dumps clear.
Restore into an empty database, through `sed` as Immich's own docs do:

```bash
kubectl -n immich exec -i immich-postgres-0 -- sh -c 'pg_restore -f - \
  | sed "s/SELECT pg_catalog.set_config(.search_path., .., false);/SELECT pg_catalog.set_config('"'search_path', 'public, pg_catalog'"', true);/" \
  | psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" --single-transaction -v ON_ERROR_STOP=1' \
  < immich.dump
```

### etcd Snapshots

For a control plane that has lost its etcd data. The node needs the same machine
config as before (`provisioning/controlplane.yaml`): it holds the key that
encrypts the Secrets inside the snapshot.

```bash
talosctl -e 10.10.0.200 -n 10.10.0.200 bootstrap --recover-from=./etcd-<timestamp>.db
```

Do not run this on its own: the steps before it decide whether the Longhorn
replicas on the node survive. Follow [RECOVER-AMD-NODE.md](RECOVER-AMD-NODE.md),
case B.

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

1. Check the backup target is available (the NFS server is station,
   `10.10.0.204`, outside the cluster):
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
| `cluster/apps/postgres-backups.yaml` | Nightly Postgres dumps |
| `cluster/networking/etcd-snapshot.yaml` | etcd snapshots |
| `cluster/storage/node-*.yaml` | Per-node disk configuration |
