# Recovering amd-w-minipc, and the 9 faulted volumes

**Status: 17 of 24 sites are down. Has been for roughly six days.**

## What broke

`amd-w-minipc` is running Talos **v1.13.7 with zero system extensions**. The
repo pins **v1.13.9** built from Image Factory schematic
`613e1592b2da41ae5e265e8789429f22e121aab91cb4deb6bc3c0b6262961245`, which carries
`iscsi-tools` and `util-linux-tools`.

Somewhere it was reinstalled from a plain Talos image and lost them. Proof:

```
10.10.0.200   extensions: (none)      /usr/local/sbin iscsi entries: 0
10.10.0.201   iscsi-tools v0.2.0      /usr/local/sbin iscsi entries: 10
```

Longhorn needs `iscsiadm` on the host. Without it `longhorn-manager` exits at
startup:

```
failed to check environment, please make sure you have iscsiadm/open-iscsi
installed on the host: nsenter: failed to execute iscsiadm: No such file or
directory: exit status 127
```

That is the whole outage. No manager on that node -> no volume can attach there
-> every stateful pod hangs -> 17 ingress hosts return 503.

This is the same failure the second node hit when it first joined while booted
from a stock USB image. It is a recurring class, not a one-off.

## What is at risk

**9 of 19 volumes have replicas ONLY on this node, and all 9 are `faulted`:**

| PVC | Last good backup |
|---|---|
| `immich-library` (photos) | 2026-08-29 |
| `data-immich-postgres-0` | 2026-08-29 |
| `syncthing-config` | 2026-08-29 |
| jellyfin / sonarr / radarr / prowlarr / qbittorrent / sabnzbd configs | 2026-08-29 |

Backups stopped on 29 Aug because Longhorn will not back up a faulted volume.
Newest backup in the system overall is 2026-09-04, but not for these nine. So the
realistic worst case is **losing six days** on those volumes, not losing them.

The other 10 volumes have replicas on `intel-w-acemagic` and are unaffected.

## THE flag that matters

```
talosctl upgrade --nodes 10.10.0.200 --preserve --image <factory image>
```

**`--preserve` is mandatory.** Longhorn stores its replicas under
`/var/lib/longhorn`, which lives on the EPHEMERAL partition. A Talos upgrade
without `--preserve` wipes EPHEMERAL. That would destroy the only copy of all
nine volumes and leave the 29 Aug backups as the sole survivor. Getting this
wrong turns "six days at risk" into "six days gone".

## Plan

### Phase 0 - safety net (do first, cheap)

1. **etcd snapshot.** Already taken: 114 MB, 1933 keys, revision 4789219.
   Copy it off this machine - the cluster has no etcd backup CronJob, so this is
   currently the only one that exists.
2. Confirm the Proxmox backup target is reachable and has room
   (916 GB free at last check).

### Phase 1 - fix the node

```bash
talosctl upgrade --nodes 10.10.0.200 --preserve \
  --image factory.talos.dev/installer/613e1592b2da41ae5e265e8789429f22e121aab91cb4deb6bc3c0b6262961245:v1.13.9
```

The node reboots. It is the only control plane, so the Kubernetes API is
unavailable for a few minutes and the ~7 pods on it restart. The seven sites
currently serving will blip.

Verify before going further:

```bash
talosctl -n 10.10.0.200 get extensions        # expect iscsi-tools v0.2.0
talosctl -n 10.10.0.200 version               # expect v1.13.9
kubectl -n longhorn-system get pods -o wide | grep longhorn-manager
```

`longhorn-manager` on that node must reach `Running`. If it does not, stop -
nothing downstream will work and the volumes stay faulted.

### Phase 2 - recover the volumes

Once the manager is healthy, Longhorn may bring the faulted replicas back on its
own. Give it a few minutes, then for any volume still faulted, restore from the
29 Aug backup through the Longhorn UI (Backup -> volume -> Restore).

Then **stop them being single-copy**: with both nodes healthy, ensure each of
those 9 volumes has `numberOfReplicas: 2` and let Longhorn rebuild onto
`intel-w-acemagic`. That is what should have prevented this being an outage at
all - a second replica would have kept them attached.

### Phase 3 - stop it recurring

- **Pin the installer image.** The node was reinstalled from a plain image. If
  the install image is not the factory schematic, extensions are silently lost
  and Longhorn breaks minutes later, with an error that names iscsiadm rather
  than the real cause.
- **Deploy the etcd snapshot CronJob.** `cluster/networking/etcd-snapshot.yaml`
  is still commented out of the kustomization pending an
  `etcd-snapshot-talosconfig` secret. The manual snapshot in Phase 0 proves the
  mechanism works.
- **Alert on `longhorn-manager` not Running.** It crashlooped for six days and
  the first anyone knew was the sites being down. There were alerts firing, but
  none of them said "storage is broken on a node".
- **Alert on backup age per volume.** These nine silently stopped being backed
  up on 29 Aug. Nothing noticed.

## Worst case, stated plainly

If the upgrade fails and the node does not come back:

- Data: the 29 Aug backups on Proxmox survive on a separate machine.
- Cluster: the etcd snapshot from Phase 0 restores the cluster definition, and
  everything under `cluster/` is in git and re-applies via Flux.
- The 10 volumes on `intel-w-acemagic` are untouched throughout.
