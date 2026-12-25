# Reboot Resilience

How the cluster survives power cycles, ISP outages, and cold boots with
critical external dependencies unreachable.

## When the internet is down

What to expect in the house, from what the repo declares (no outage drill has
been run yet):

| Keeps working | Why |
|---|---|
| `*.eduuh.com` on the LAN | Pi-hole answers the wildcard itself; nodes and pods use the same Pi-hole |
| HTTPS | The certificate is already in the cluster. Renewal waits for the internet |
| Authentik sign-in, Jellyfin, Immich, Nextcloud, Paperless, Home Assistant | All local |
| Restarting a pod on the same node | Images are pinned and `IfNotPresent`, so the node's copy is used |
| A pod moving to a node that has never run its image | The LAN image cache (workstream 3) has it. A tag takes about 20 seconds longer to start pulling |

| Stops | Until then |
|---|---|
| A pod moving to a node, if its image was added since the last daily pre-warm and no node has pulled it | Leave the pod where it is |
| Recreating the `blog-web` pod | Its init container clones the posts from GitHub |
| Forge's Google sign-in | Existing sessions only |
| Deploys (Flux pulls GitHub) | The cluster keeps running the last applied state |
| Remote access over Tailscale, and the Cloudflare tunnel | Use the LAN |
| Downloads, speed tests, release widgets | Nothing to do |

If names stop resolving, go by IP: Proxmox `https://10.10.0.2:8006`, OPNsense
`https://10.10.0.1`, Pi-hole `http://10.10.0.106`, Jellyfin on the ThinkPad
`http://10.10.0.202:8096`.

`network/tests/test_wan_outage.py` runs in CI and fails if a manifest needs a
registry to restart (`imagePullPolicy: Always`, `:latest`) or a node patch loses
its `bootTimeout`.

## Threat model

A homelab without this hardening has these hard dependencies on internet at
boot:
- Container image pulls (`ghcr.io`, `registry.k8s.io`, `docker.io`, `quay.io`)
- Flux → GitHub clone
- Helm chart fetches
- NTP — Talos waits for time sync before starting Kubernetes, forever by default
- cert-manager ACME challenges (soft — existing certs still work)

UPS + graceful shutdown prevents hard-kill corruption. This doc covers the
remaining software resilience.

The cluster is `amd-w-minipc` (control plane, `10.10.0.200`) and the workers
`intel-w-desktop` (`10.10.0.201`) and `intel-w-lenovothinkpad` (`10.10.0.202`). What the
repo declares, checked 2026-12-24:

| Workstream | Status |
|---|---|
| 1. etcd snapshots | CronJob in `cluster/networking/etcd-snapshot.yaml`. Its Talos certificate expires after a year |
| 2. Boot without NTP | `bootTimeout: 2m0s` in all three node patches (`provisioning/nodes/`). Live on all three since 2026-12-24 |
| 3. LAN image cache | Live on all three nodes since 2026-12-24, and tested that day with the cache's internet blocked |

## Workstream 1 — etcd snapshots

A nightly CronJob snapshots the control plane's etcd. Where the snapshots are
stored and how long they are kept is in [storage.md](storage.md).

**Manifest:** `cluster/networking/etcd-snapshot.yaml`

**Scoped talosconfig (one-time setup):**

The CronJob mounts a Secret named `etcd-snapshot-talosconfig`. It must contain
a minimal talosconfig scoped to the `os:etcd:backup` role, so the CronJob
cannot do anything else via the Talos API.

```bash
# On the workstation: sets TALOSCONFIG and KUBECONFIG
source scripts/homelab-env.sh

# Generate a scoped config, on tmpfs. It expires after a year (8760h)
talosctl -e 10.10.0.200 -n 10.10.0.200 config new "$XDG_RUNTIME_DIR/homelab/etcd-snapshot.talosconfig" \
  --roles os:etcd:backup \
  --crt-ttl 8760h

# Store it. To renew, use: op item edit kube-system.etcd-snapshot-talosconfig --vault homelab "config[password]=..."
op item create --vault homelab --category login \
  --title kube-system.etcd-snapshot-talosconfig \
  "config[password]=$(base64 -w0 < "$XDG_RUNTIME_DIR/homelab/etcd-snapshot.talosconfig")"
```

Store it the way every other cluster Secret is stored
(`cluster/README-SECRETS.md`): a 1Password item
`kube-system.etcd-snapshot-talosconfig` in the `homelab` vault, with the file's
contents **base64-encoded** in a field named `config`. The `ExternalSecret` that
decodes it is in `cluster/networking/etcd-snapshot.yaml`. Then delete the file. Repeat before the certificate expires, or
the snapshots stop.

**Verify:**
```bash
kubectl -n kube-system get cronjob etcd-snapshot
kubectl -n kube-system create job --from=cronjob/etcd-snapshot manual-1
kubectl -n kube-system logs job/manual-1 -f
# Expect: a new etcd-<ts>.db in the directory listing
```

**Restore:** follow [RECOVER-AMD-NODE.md](RECOVER-AMD-NODE.md), case B. Do not
start with `talosctl bootstrap`: the steps before it decide whether the Longhorn
replicas on the node survive.

## Workstream 2 — Boot without NTP

Talos holds back etcd and the kubelet until the clock is synced. With
`bootTimeout` unset it waits forever, so a power cut during an internet outage
would keep the whole cluster down. Each node patch sets `bootTimeout: 2m0s`: the
node then starts on its own hardware clock and keeps retrying NTP.

OPNsense (`10.10.0.1`) does serve NTP to the LAN (checked 2026-12-24) but is not
in the list on purpose. It takes its clock from the Proxmox board, which came
back from the 2026-12-14 power cut set to 2025. Nodes with a correct clock of
their own could then be set back a year and reject every certificate. Reconsider
once the board's CMOS battery is replaced.

**Apply** (a git push does not change Talos; one node at a time):
```bash
source scripts/homelab-env.sh
talosctl apply-config -e 10.10.0.200 -n 10.10.0.200 --mode=no-reboot --dry-run \
  --file <(sops -d provisioning/controlplane.yaml) \
  --config-patch @provisioning/nodes/amd-w-minipc.yaml
```

Read the diff: it should show only `machine.time`. Then run it again without
`--dry-run`. The workers use `provisioning/worker.yaml` with their own patch:
`10.10.0.201` with `intel-w-desktop.yaml`, `10.10.0.202` with
`intel-w-lenovothinkpad.yaml`.

**Verify:**
```bash
talosctl -e 10.10.0.200 -n 10.10.0.200,10.10.0.201,10.10.0.202 get timestatus
# Expect SYNCED true on every node
```

## Workstream 3 — LAN image cache

A pull-through cache, so a pod can move to a node that has never run its image
while the internet is down. It is zot in LXC 103 on Proxmox, `10.10.0.203:5000`:
outside the cluster, because it must work when the cluster is what needs starting.
The zot at `registry.eduuh.com` (`cluster/apps/registry.yaml`) is a different one,
holds only our own images, and is itself cached here.

| Piece | Where |
|---|---|
| zot config, firewall, systemd unit, pinned version | `network/image-cache/` |
| creates and updates the container | `network/deploy-image-cache.sh` |
| mirrors, one `RegistryMirrorConfig` per registry | every patch in `provisioning/nodes/` |
| daily pre-warm at 13:00 | `cluster/apps/image-cache.yaml` |
| alerts `ImageCacheDown`, `ImageCacheNotPrewarmed` | `cluster/monitoring/image-cache.yaml` |
| daily check of zot and its disk | `network/nethealth-daily.sh` |
| offline test in CI | `network/image-cache/e2e.py` |

### How it behaves

- **One path per registry.** `docker.io/library/busybox` is
  `10.10.0.203:5000/v2/docker.io/library/busybox`. Upstreams sharing one path would
  let `quay.io/x/y` be answered with `docker.io/x/y`.
- **Fallback.** `skipFallback` is not set, so Talos pulls from the real registry
  when the cache is down or answers with an error.
- **Tags** are checked upstream at most once a day. With the internet down that
  check gives up and the stored image is served, after about 20 seconds (it is
  tried twice).
- **Digest-pinned images** have no tag, and zot's default is to delete untagged
  images after a day. `keepUntagged` keeps them.
- **Retention.** An image goes 90 days after it was last pulled, but the newest two
  per repository always stay. The daily pre-warm counts as a pull.
- **Private images.** zot logs in to `ghcr.io` and `registry.eduuh.com` itself. A
  mirror never receives a pod's pull secret, so the cache serves private images
  without a login, and its firewall admits only the nodes and Proxmox. Any pod in
  the cluster can therefore read them.
- **GHCR token.** If it expires, public `ghcr.io` images stop being refreshed too.
  Rotate it in 1Password, then re-run `network/deploy-image-cache.sh`.

### Roll out

In this order. Merging first is harmless, but `ImageCacheDown` fires until step 1.

```bash
source scripts/homelab-env.sh

# 1. Create the container. Ends by pulling a public and two private images through it
./network/deploy-image-cache.sh

# 2. Merge, let Flux sync, then fill it. The first run downloads every image in use
kubectl -n registry create job --from=cronjob/image-cache-prewarm prewarm-1
kubectl -n registry logs -f job/prewarm-1

# 3. Point the nodes at it, one at a time, workers first
for ip in 10.10.0.202 10.10.0.201 10.10.0.200; do
  case $ip in
    *.200) base=controlplane node=amd-w-minipc ;;
    *.201) base=worker node=intel-w-desktop ;;
    *.202) base=worker node=intel-w-lenovothinkpad ;;
  esac
  talosctl -e 10.10.0.200 -n $ip apply-config --mode=no-reboot --dry-run \
    --file <(sops -d provisioning/$base.yaml) --config-patch @provisioning/nodes/$node.yaml
done
```

Read the dry-run diff before repeating without `--dry-run`. It should show only
the `RegistryMirrorConfig` documents (and `machine.time`, if workstream 2 was not
applied yet); anything else is drift between the node and
this repo, to settle first.

### Test it with the internet blocked

Blocks only the cache's own way out, so the house stays online:

```bash
# On Proxmox: drop everything the container sends beyond the LAN, and restart zot
pct exec 103 -- nft add table inet outage
pct exec 103 -- nft add chain inet outage out '{ type filter hook output priority 0; }'
pct exec 103 -- nft add rule inet outage out ip daddr != 10.10.0.0/24 oifname eth0 drop
pct exec 103 -- systemctl restart zot

# From the workstation: pull an image the node does not have (see `image list`)
talosctl -e 10.10.0.200 -n 10.10.0.202 image pull docker.io/longhornio/csi-resizer:v2.2.1
# Proof it came from the cache: the request is in its log
ssh root@10.10.0.2 "pct exec 103 -- journalctl -u zot --since -5min" | grep csi-resizer

# On Proxmox: undo
pct exec 103 -- nft delete table inet outage
```

A pull that succeeds without a line in that log came from the internet through the
fallback.

### Adding a registry or a node

- **Registry:** an entry in `network/image-cache/config.json` and a
  `RegistryMirrorConfig` in every node patch. `network/tests/test_image_cache.py`
  fails when an image in the repo uses a registry that is missing. Then re-run the
  deploy script and apply the patches.
- **Node:** its IP in `network/image-cache/nftables.conf`, and the mirror block in
  its patch.
- **Talos upgrade:** update `EXTRA_IMAGES` in `cluster/apps/image-cache.yaml` (etcd
  and pause, from `talosctl image default`), and pre-warm the new installer:
  `python3 cluster/apps/image-cache/prewarm.py --cache http://10.10.0.203:5000 <image>`
  from Proxmox.
## Out of scope (explicit)

- **etcd HA** (multi-node control plane) — separate effort; UPS + daily
  snapshots cover the common failures.
- **Local Git mirror** (Gitea) for offline Flux — GitHub availability is
  high enough that this isn't worth the complexity today.
- **Automated Talos upgrades** — covered by the regular upgrade docs, not
  reboot resilience.
