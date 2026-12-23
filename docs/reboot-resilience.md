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

| Stops | Until then |
|---|---|
| A pod moving to a node that has never run its image | Avoid draining nodes or deleting pods. Workstream 3 fixes this |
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
| 1. etcd snapshots | CronJob in `cluster/networking/etcd-snapshot.yaml`. It is deployed only if that file is listed, uncommented, in `cluster/networking/kustomization.yaml` |
| 2. Boot without NTP | `bootTimeout: 2m0s` in all three node patches (`provisioning/nodes/`). Live only after `talosctl apply-config` on each node |
| 3. Registry mirror | **Not built.** No config in `provisioning/` sets a registry mirror |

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
talosctl -n 10.10.0.200 config new "$XDG_RUNTIME_DIR/homelab/etcd-snapshot.talosconfig" \
  --roles os:etcd:backup \
  --crt-ttl 8760h
```

Store it the way every other cluster Secret is stored
(`cluster/README-SECRETS.md`): a 1Password item
`kube-system.etcd-snapshot-talosconfig` in the `homelab` vault, with the file's
contents **base64-encoded** in a field named `config`. The `ExternalSecret` that
decodes it is already in `cluster/networking/etcd-snapshot.yaml`; the exact
`op item create` command and the line to uncomment are in
`cluster/networking/kustomization.yaml`. Then delete the file. Repeat before the certificate expires, or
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

## Workstream 3 — Local container registry mirror

Proposed, not built: a pull-through cache on Proxmox so Talos nodes can pull
images without WAN. The zot at `registry.eduuh.com` (`cluster/apps/registry.yaml`)
is not this: it runs inside the cluster and holds our own images.
`<zot-ip>` below is unassigned: pick a static LAN address outside the DHCP pool (`.100-.199`) and the MetalLB pool (`.53-.60`).

### 3a. Provision Zot on Proxmox

Recommended: a small LXC (1 CPU, 512 MB RAM, 50 GB disk) on the always-on
Proxmox host. LXC (not VM) — faster boot, less overhead.

```bash
# On Proxmox host
pct create 900 local:vztmpl/debian-12-standard_*.tar.zst \
  --hostname zot \
  --cores 1 --memory 512 \
  --net0 name=eth0,bridge=vmbr0,ip=<zot-ip>/24,gw=10.10.0.1 \
  --rootfs local-lvm:50 \
  --onboot 1 --start 1

pct exec 900 -- bash -c 'apt-get update && apt-get install -y ca-certificates curl'
pct exec 900 -- bash -c '
  curl -L -o /usr/local/bin/zot \
    https://github.com/project-zot/zot/releases/latest/download/zot-linux-amd64
  chmod +x /usr/local/bin/zot
'
```

**Zot config** (`/etc/zot/config.json` in the LXC):
```json
{
  "storage": { "rootDirectory": "/var/lib/zot" },
  "http":    { "address": "0.0.0.0", "port": "5000" },
  "log":     { "level": "info" },
  "extensions": {
    "sync": {
      "enable": true,
      "registries": [
        { "urls": ["https://ghcr.io"],           "onDemand": true, "tlsVerify": true, "content": [{"prefix": "**"}] },
        { "urls": ["https://registry.k8s.io"],   "onDemand": true, "tlsVerify": true, "content": [{"prefix": "**"}] },
        { "urls": ["https://registry-1.docker.io"], "onDemand": true, "tlsVerify": true, "content": [{"prefix": "**"}] },
        { "urls": ["https://quay.io"],           "onDemand": true, "tlsVerify": true, "content": [{"prefix": "**"}] }
      ]
    }
  }
}
```

Install as a systemd service for auto-start on reboot.

### 3b. Talos registry mirrors

**Files:** `provisioning/nodes/amd-w-minipc.yaml`,
`provisioning/nodes/intel-w-desktop.yaml`

```yaml
machine:
  registries:
    mirrors:
      ghcr.io:
        endpoints:
          - http://<zot-ip>:5000
      registry.k8s.io:
        endpoints:
          - http://<zot-ip>:5000
      docker.io:
        endpoints:
          - http://<zot-ip>:5000
      quay.io:
        endpoints:
          - http://<zot-ip>:5000
    config:
      <zot-ip>:5000:
        tls:
          insecureSkipVerify: true   # plain HTTP on LAN
```

**Pre-warm cache** after Zot is up (triggers on-demand mirror):
```bash
# Shell out to a node and pull each image through the mirror.
# Easier: restart workloads one-at-a-time and let them pull.
kubectl get pods -A -o jsonpath='{.items[*].spec.containers[*].image}' \
  | tr ' ' '\n' | sort -u

# Talos installer image must also be cached before any upgrade
# (the installer image is set per node in provisioning/nodes/*.yaml)
crane pull --insecure <zot-ip>:5000/siderolabs/installer:<talos-version> /tmp/installer.tar
```

**Verify:**
```bash
# On Proxmox LXC
curl http://localhost:5000/v2/_catalog
# Expect: list of repositories that have been mirrored

# Block WAN at gateway, restart a Deployment — pods should come up from cache
```

## Out of scope (explicit)

- **etcd HA** (multi-node control plane) — separate effort; UPS + daily
  snapshots cover the common failures.
- **Local Git mirror** (Gitea) for offline Flux — GitHub availability is
  high enough that this isn't worth the complexity today.
- **Automated Talos upgrades** — covered by the regular upgrade docs, not
  reboot resilience.
