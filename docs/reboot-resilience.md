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

The cluster is `amd-w-minipc` (control plane, `10.10.0.200`) and
`intel-w-laptopvm` (worker, `10.20.0.50`, on the OFFICE segment). Status of
each workstream as of 2026-12-13:

| Workstream | Status |
|---|---|
| 1. etcd snapshots | Manifest written, **not enabled** (commented out of `cluster/networking/kustomization.yaml` until its Secret exists) |
| 2. Local NTP | **Not applied.** The worker uses `time.cloudflare.com` (`provisioning/nodes/intel-w-laptopvm.yaml`); the control plane uses the Talos default |
| 3. Registry mirror | **Not built.** `machine.registries` is empty on both nodes |

## Workstream 1 — etcd snapshots

Daily snapshot of the Talos control-plane etcd, written to a 5Gi Longhorn PVC
(`etcd-snapshots` in `kube-system`). NFS was the original target; see the
manifest's header for why it moved.

**Manifest:** `cluster/networking/etcd-snapshot.yaml`

**Scoped talosconfig (one-time setup):**

The CronJob mounts a Secret named `etcd-snapshot-talosconfig`. It must contain
a minimal talosconfig scoped to the `os:etcd:backup` role, so the CronJob
cannot do anything else via the Talos API.

```bash
# On the workstation: sets TALOSCONFIG and KUBECONFIG from provisioning/
source scripts/homelab-env.sh

# Generate a scoped config (roles can be further narrowed if needed)
talosctl -n 10.10.0.200 config new /tmp/etcd-snapshot.talosconfig \
  --roles os:etcd:backup \
  --crt-ttl 8760h

# Create the Secret (plaintext, then encrypt)
kubectl create secret generic etcd-snapshot-talosconfig \
  --namespace kube-system \
  --from-file=config=/tmp/etcd-snapshot.talosconfig \
  --dry-run=client -o yaml > /tmp/etcd-snapshot-secret.yaml

# Encrypt in place and commit
sops --encrypt --in-place /tmp/etcd-snapshot-secret.yaml
mv /tmp/etcd-snapshot-secret.yaml cluster/networking/etcd-snapshot-secret.yaml

# Add to cluster/networking/kustomization.yaml resources list, and
# uncomment etcd-snapshot.yaml there
#   - etcd-snapshot-secret.yaml

rm /tmp/etcd-snapshot.talosconfig
```

**Verify:**
```bash
kubectl -n kube-system get cronjob etcd-snapshot
kubectl -n kube-system create job --from=cronjob/etcd-snapshot manual-1
kubectl -n kube-system logs job/manual-1 -f
# Expect: talosctl pulls image, writes /snapshots/etcd/etcd-<ts>.db, lists dir
```

**Restore (in an outage):**
```bash
# Take a fresh one if etcd still answers, or copy one off the etcd-snapshots PVC
talosctl -n 10.10.0.200 etcd snapshot /tmp/latest.db
talosctl bootstrap --recover-from /tmp/latest.db -n 10.10.0.200
```

## Workstream 2 — Local NTP

Proposed: point Talos at a LAN NTP server so the cluster can boot with
correct time even when WAN is down. Before applying, confirm OPNsense
(`10.10.0.1`) serves NTP, and note that the worker sits on OFFICE, which may
reach `10.10.0.1` only on 443 and 53: it needs a firewall rule for UDP 123, or
keeps its public server.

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
talosctl apply-config -n 10.20.0.50 \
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
images without WAN. `<zot-ip>` below is unassigned: pick a static LAN address
outside the DHCP pool (`.100-.199`), the MetalLB pool (`.53-.60`) and the
VPN-routed `.208-.223`, and allow the OFFICE worker to reach it on 5000.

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
