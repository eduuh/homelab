# Reboot Resilience

How the cluster survives power cycles, ISP outages, and cold boots with
critical external dependencies unreachable.

## Threat model

A homelab without this hardening has these hard dependencies on internet at
boot:
- Container image pulls (`ghcr.io`, `registry.k8s.io`, `docker.io`, `quay.io`)
- Flux → GitHub clone
- Helm chart fetches
- NTP (`pool.ntp.org`) — no time = TLS breaks = nothing starts
- cert-manager ACME challenges (soft — existing certs still work)

UPS + graceful shutdown prevents hard-kill corruption. This doc covers the
remaining software resilience.

The cluster is `amd-w-minipc` (control plane, `10.10.0.200`),
`intel-w-laptopvm` (worker, `10.10.0.201`) and `intel-w-portable`, a laptop that
travels and serves Jellyfin without the control plane by design. This doc is
about the first two. What the repo declares, checked 2026-12-23:

| Workstream | Status |
|---|---|
| 1. etcd snapshots | CronJob in `cluster/networking/etcd-snapshot.yaml`. It is deployed only if that file is listed, uncommented, in `cluster/networking/kustomization.yaml` |
| 2. Local NTP | **Not applied.** The workers use `time.cloudflare.com` (`provisioning/nodes/`); the control plane config sets no time server, so it uses the Talos default |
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

## Workstream 2 — Local NTP

Proposed: point Talos at a LAN NTP server so the cluster can boot with
correct time even when WAN is down. Before applying, confirm OPNsense
(`10.10.0.1`) serves NTP to the LAN. Leave `intel-w-portable` on its public
server: away from home it cannot reach `10.10.0.1`.

**Files:** `provisioning/nodes/amd-w-minipc.yaml`,
`provisioning/nodes/intel-w-laptopvm.yaml` (the worker patch already sets
`machine.time`)

**Patch:**
```yaml
machine:
  time:
    disabled: false
    servers:
      - 10.10.0.1             # OPNsense (LAN NTP) — confirm it serves NTP
      - time.cloudflare.com   # fallback when WAN is up
    bootTimeout: 2m0s
```

**Apply:**
```bash
# The node patches are plaintext; edit them directly, then apply per node
talosctl apply-config -n 10.10.0.200 \
  --file <(sops -d provisioning/controlplane.yaml) \
  --config-patch @provisioning/nodes/amd-w-minipc.yaml
talosctl apply-config -n 10.10.0.201 \
  --file <(sops -d provisioning/worker.yaml) \
  --config-patch @provisioning/nodes/intel-w-laptopvm.yaml
```

**Verify:**
```bash
talosctl -n 10.10.0.200 service timed status
# Expect: HEALTHY, synced against 10.10.0.1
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
`provisioning/nodes/intel-w-laptopvm.yaml`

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
