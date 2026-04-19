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

## Workstream 1 — etcd snapshots

Daily snapshot of the Talos control-plane etcd, landing on the NFS backup
share already used by Longhorn.

**Manifest:** `cluster/networking/etcd-snapshot.yaml`

**Scoped talosconfig (one-time setup):**

The CronJob mounts a Secret named `etcd-snapshot-talosconfig`. It must contain
a minimal talosconfig scoped to the `os:etcd:backup` role, so the CronJob
cannot do anything else via the Talos API.

```bash
# On the workstation with admin talosconfig loaded:
export TALOSCONFIG=<(sops -d provisioning/talosconfig)

# Generate a scoped config (roles can be further narrowed if needed)
talosctl -n 10.0.0.201 config new /tmp/etcd-snapshot.talosconfig \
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

# Add to cluster/networking/kustomization.yaml resources list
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
# Pick a recent snapshot from the NFS share
talosctl etcd snapshot /tmp/latest.db  # or copy from NFS to workstation
talosctl bootstrap --recover-from /tmp/latest.db -n 10.0.0.201
```

## Workstream 2 — Local NTP

Point Talos at the home router as the primary NTP server so the cluster can
boot with correct time even when WAN is down.

**Files:** `provisioning/controlplane.yaml`, `provisioning/worker.yaml`

**Patch:**
```yaml
machine:
  time:
    disabled: false
    servers:
      - 10.0.0.1          # home router (LAN NTP) — confirm IP
      - pool.ntp.org      # fallback when WAN is up
    bootTimeout: 2m0s
```

**Apply:**
```bash
# Decrypt, edit, re-encrypt (SOPS rules only touch token|ca|crt|key|id|secret
# fields — machine.time is plaintext, safe to edit via `sops`)
sops provisioning/controlplane.yaml   # opens editor, re-encrypts on save
sops provisioning/worker.yaml

# Apply per node
talosctl apply-config -n 10.0.0.201 \
  --file <(sops -d provisioning/controlplane.yaml) \
  --config-patch @provisioning/nodes/intel-c-firewall.yaml
talosctl apply-config -n 10.0.0.200 \
  --file <(sops -d provisioning/worker.yaml) \
  --config-patch @provisioning/nodes/amd-w-minipc.yaml
talosctl apply-config -n 10.0.0.202 \
  --file <(sops -d provisioning/worker.yaml) \
  --config-patch @provisioning/nodes/intel-w-acemagic.yaml
```

**Verify:**
```bash
talosctl -n 10.0.0.201 service timed status
# Expect: HEALTHY, synced against 10.0.0.1
```

## Workstream 3 — Local container registry mirror

Pull-through cache on Proxmox so Talos nodes can pull images without WAN.

### 3a. Provision Zot on Proxmox

Recommended: a small LXC (1 CPU, 512 MB RAM, 50 GB disk) on the always-on
Proxmox host. LXC (not VM) — faster boot, less overhead.

```bash
# On Proxmox host
pct create 900 local:vztmpl/debian-12-standard_*.tar.zst \
  --hostname zot \
  --cores 1 --memory 512 \
  --net0 name=eth0,bridge=vmbr0,ip=10.0.0.60/24,gw=10.0.0.1 \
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

**Files:** `provisioning/controlplane.yaml`, `provisioning/worker.yaml`

```yaml
machine:
  registries:
    mirrors:
      ghcr.io:
        endpoints:
          - http://10.0.0.60:5000
      registry.k8s.io:
        endpoints:
          - http://10.0.0.60:5000
      docker.io:
        endpoints:
          - http://10.0.0.60:5000
      quay.io:
        endpoints:
          - http://10.0.0.60:5000
    config:
      10.0.0.60:5000:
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
crane pull --insecure 10.0.0.60:5000/siderolabs/installer:v1.12.4 /tmp/installer.tar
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
