# Recovering the control plane (amd-w-minipc)

`amd-w-minipc` (`10.10.0.200`) is the only control-plane node. While it is down
there is no Kubernetes API, no etcd and no Flux, and `*.eduuh.com` stops
answering: only this node announces the MetalLB addresses
(`cluster/networking/metallb-config.yaml`). Reach the other boxes by IP, e.g.
Proxmox at `https://10.10.0.2:8006`.

The worker `intel-w-desktop` (`10.10.0.201`) should hold the second replica of
every 2-replica Longhorn volume, since replicas must land on separate nodes. The other worker, `intel-w-lenovothinkpad` (`10.10.0.202`), holds none.

This file covers repairing or rebuilding the node. Related:

- [storage.md](storage.md): where backups and etcd snapshots are kept, and how
  to restore a volume
- [reboot-resilience.md](reboot-resilience.md): setting up etcd snapshots, NTP,
  registry mirror
- [operational-gotchas.md](operational-gotchas.md): power cuts, wrong clocks,
  CRD ordering on an empty cluster

## Two rules before touching anything

1. **`/var/lib/longhorn` is on the EPHEMERAL partition.** Anything that wipes
   EPHEMERAL (an upgrade that does not preserve it, a `talosctl reset`, a
   reinstall) destroys every Longhorn replica on this node.
   `provisioning/controlplane.yaml` also sets `install.wipe: true`, so a fresh
   install wipes the disk.
2. **The installer must be the Image Factory image from
   `provisioning/nodes/amd-w-minipc.yaml`.** Its schematic carries
   `iscsi-tools`, `util-linux-tools`, `amdgpu` and `amd-ucode`. Longhorn needs
   `iscsiadm` on the host; a plain Talos image has none, and `longhorn-manager`
   then exits at startup, so no volume can attach on the node.

   `provisioning/controlplane.yaml` on its own names an older image
   (v1.13.9, a different schematic). Always apply it with the node patch.

## Which case is it?

```bash
source scripts/homelab-env.sh
talosctl -e 10.10.0.200 -n 10.10.0.200 version
talosctl -e 10.10.0.200 -n 10.10.0.200 get extensions
talosctl -e 10.10.0.200 -n 10.10.0.200 service etcd
kubectl get nodes
kubectl -n longhorn-system get pods -o wide | grep longhorn-manager
```

| What you see | Go to |
|---|---|
| Nothing answers at `10.10.0.200` | Check it is powered on. It stayed off after the 2026-12-14 power cut and had to be started by hand; see "After a power cut" in [operational-gotchas.md](operational-gotchas.md). If it will not boot, case B |
| Talos answers, extensions missing, `longhorn-manager` crashlooping with an `iscsiadm` error | Case A |
| Talos answers, etcd will not start, or the disk was lost or wiped | Case B if you have an etcd snapshot, otherwise case C |

## Case A: Talos is up but the extensions are missing

The node is running a plain Talos image. Put the factory image back.

1. While etcd still answers, take a snapshot and keep it off this node:

   ```bash
   talosctl -e 10.10.0.200 -n 10.10.0.200 etcd snapshot ./etcd-before-upgrade.db
   ```

   It contains the cluster's Secrets. Do not commit it, and delete it afterwards.

2. Check the Longhorn backup target is available and the backups are recent
   ("Check Backup Status" in [storage.md](storage.md)).

3. Upgrade with the image pinned in the node patch:

   ```bash
   IMAGE=$(sed -n 's/^ *image: \(factory\.talos\.dev.*\)/\1/p' provisioning/nodes/amd-w-minipc.yaml)
   echo "$IMAGE"    # factory.talos.dev/installer/<schematic>:<version>
   talosctl -e 10.10.0.200 upgrade --nodes 10.10.0.200 --preserve --image "$IMAGE"
   ```

   `--preserve` keeps EPHEMERAL, and with it the Longhorn replicas. Newer
   `talosctl` releases deprecate the flag: if yours warns about it or rejects
   it, read `talosctl upgrade --help` and confirm how EPHEMERAL is handled
   before going on without it.

   The node reboots and the API is unavailable until it is back.

4. Verify before going further:

   ```bash
   talosctl -e 10.10.0.200 -n 10.10.0.200 get extensions   # iscsi-tools, util-linux-tools, amdgpu, amd-ucode
   talosctl -e 10.10.0.200 -n 10.10.0.200 version          # the version in the image tag
   kubectl -n longhorn-system get pods -o wide | grep longhorn-manager
   ```

   `longhorn-manager` on `amd-w-minipc` must reach `Running`. If it does not,
   stop: no volume can attach on this node until it does.

5. Go to "Recover the volumes".

## Case B: rebuild the node from an etcd snapshot

This loses every Longhorn replica on the node. Volumes with a replica on
`intel-w-desktop` can rebuild from it; single-replica volumes on this node come
back from backup, or are re-downloaded in the case of media.

1. **Get the snapshot in hand first.** [storage.md](storage.md) says where the
   nightly ones are kept. If etcd still answers, take a fresh one as in case A.
   Copy it to your workstation and check it is not empty before wiping anything.

2. If the disk is new or unbootable, boot the node from an ISO built from the
   **same schematic** as its installer image, not a stock Talos ISO. The URL has
   the form `provisioning/desktop-vm.sh` uses:

   ```
   https://factory.talos.dev/image/<schematic>/<version>/metal-amd64.iso
   ```

3. Apply the machine config with the node patch. In maintenance mode the node
   has a DHCP address, not `.200`:

   ```bash
   source scripts/homelab-env.sh
   talosctl apply-config --insecure --nodes <dhcp-ip> \
     --file <(sops -d provisioning/controlplane.yaml) \
     --config-patch @provisioning/nodes/amd-w-minipc.yaml
   ```

   Check the install disk first: the config installs to `/dev/nvme0n1` and wipes it.

   If Talos is healthy and only etcd is broken, the reinstall is not needed.
   Talos's [disaster recovery guide](https://docs.siderolabs.com/talos/v1.13/build-and-extend-talos/cluster-operations-and-maintenance/disaster-recovery)
   clears the old etcd data by wiping EPHEMERAL instead, which destroys the
   Longhorn replicas just the same.

4. Wait for `service etcd` to report `Preparing`, then recover. Run this once;
   do not run a plain `bootstrap` first:

   ```bash
   talosctl -e 10.10.0.200 -n 10.10.0.200 service etcd
   talosctl -e 10.10.0.200 -n 10.10.0.200 bootstrap --recover-from=./<snapshot>.db
   ```

5. Verify:

   ```bash
   talosctl -e 10.10.0.200 -n 10.10.0.200 health
   talosctl -e 10.10.0.200 -n 10.10.0.200 get extensions
   kubectl get nodes
   flux get kustomization
   ```

   The snapshot carries Longhorn's volume records and the `sops-age` Secret, so
   neither needs recreating. Flux brings anything newer than the snapshot up to
   `main`.

6. Go to "Recover the volumes".

## Case C: no usable etcd snapshot

The cluster is rebuilt from git, and volume data comes from the Longhorn backups.

1. Reinstall as in case B, steps 2 and 3, then bootstrap an empty etcd:

   ```bash
   talosctl -e 10.10.0.200 -n 10.10.0.200 bootstrap
   ```

2. Flux applies all of `cluster/` as one Kustomization, and on an empty cluster
   it fails on resources whose CRDs do not exist yet. Comment those out on
   `main` first; the list is under "Flux bootstrap" in
   [operational-gotchas.md](operational-gotchas.md). Leave out the stateful apps
   too, so they do not start on new, empty volumes.

3. Install Flux and give it the age key:

   ```bash
   kubectl apply -f cluster/flux-system/gotk-components.yaml
   ./setup-flux-secrets.sh
   kubectl apply -f cluster/flux-system/gotk-sync.yaml
   ```

   App secrets then come from 1Password through External Secrets
   (`cluster/README-SECRETS.md`).

4. Once the controllers are installed, re-enable the CRD consumers.

5. Restore the volumes from backup ([storage.md](storage.md), "Restore
   Procedures"), recreating each PVC under its original name and namespace, then
   re-enable the apps. A StatefulSet finds its volume by PVC name:
   `immich-postgres` only binds `data-immich-postgres-0`.

## Recover the volumes

```bash
kubectl -n longhorn-system get volumes.longhorn.io \
  -o custom-columns='NAME:.metadata.name,STATE:.status.state,ROBUSTNESS:.status.robustness,REPLICAS:.spec.numberOfReplicas'
```

- **`degraded`**: one healthy replica is left. Leave it to rebuild, and do not
  reboot the other node meanwhile.
- **`faulted`**: no healthy replica. Once `longhorn-manager` is healthy, give
  Longhorn a few minutes to bring the replicas back, then restore what is still
  faulted from its latest backup ([storage.md](storage.md), "Restore from
  Backup").
- Longhorn does not back up a faulted volume. Check the date of each volume's
  own newest backup, not the newest one overall.

Finish by checking that every volume meant to be replicated has
`numberOfReplicas: 2`. `longhorn-single`, `longhorn-media` and
`longhorn-media-vm` volumes have 1 on purpose.

## Alerts that should catch this earlier

- `LonghornNodeDown` (`cluster/monitoring/cluster-alerts.yaml`): Longhorn on a
  node has not been ready for 5 minutes.
- `LonghornVolumeFaulted` and `LonghornDailyBackupStale`
  (`cluster/storage/longhorn-prometheus-rules.yaml`). The second watches the
  backup job as a whole, not each volume.
- With the whole cluster down none of these can fire. `nethealth` on Proxmox and
  Gatus on the Solar Assistant Pi watch from outside; see `network/README.md`.

## History

**2026-09-04, missing extensions.** `amd-w-minipc` was found running Talos
v1.13.7 with no system extensions, after a reinstall from a plain image.
`longhorn-manager` could not start there, 17 of 24 sites had been down for about
six days, and 9 of 19 volumes had their only replica on the node and were
faulted. Their last backups were from 2026-08-29, because faulted volumes are not
backed up, and nothing had flagged it. The second node had hit the same failure
earlier, when it first joined from a stock USB image. This file began as the
recovery plan for that outage; the original is in git (`1e16e44`).

**2026-12, worker lost.** The worker of that time, `intel-w-acemagic`, went down
on 2026-12-02 and was removed on 2026-12-12. Replicas on `amd-w-minipc` were
mid-rebuild and never became healthy, so the faulted volumes were restored from
the nightly backups. `intel-w-desktop` replaced it.
