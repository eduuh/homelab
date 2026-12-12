# CLAUDE.md

> Last updated: 2026-12-12

## Longhorn Disk Tags

Use these tags in StorageClasses or volume selectors for workload placement:

| Tag | Disks | Use Case |
|-----|-------|----------|
| `nvme` | `/var/lib/longhorn` on `amd-w-minipc` and `intel-w-acemagic` | Fast storage |
| `fast` | Same as `nvme` | Databases, apps needing low latency |

The cluster has **two** nodes: `amd-w-minipc` (control plane) and the worker
named `intel-w-acemagic`. That name is historical: the ACEMAGIC hardware died on
2026-09-10, and since 2026-11-30 the worker is a **Dell laptop** running the
same Talos config, on a USB NIC (`80:6d:97:2a:ac:7e`, Kea-reserved at
`10.10.0.201`); its built-in NIC has no link. Its battery holds ~10% of design
capacity, so it is no UPS.

When the ACEMAGIC died, the replicas on `amd-w-minipc` were mid-rebuild and
never became healthy, so faulted volumes came back from the nightly backups
(NFS on Proxmox, `nfs://10.10.0.2:/srv/longhorn-backup`), not by salvage.
`intel-c-firewall` is still absent and its node config stays commented out in
`cluster/storage/kustomization.yaml`; the `hdd` and `bulk` tags still have no
backing disks.

Default replica count is **2** - `replica-soft-anti-affinity` is off, so
replicas must land on separate nodes and two is the most this cluster can
satisfy. `longhorn-single` and `longhorn-media` deliberately override it to 1
for data that is re-downloadable.

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a GitOps-managed Kubernetes home lab running on Talos Linux. Infrastructure is declarative—changes to `cluster/` are automatically applied by Flux v2.

**Stack:** Talos Linux, Kubernetes, Flux v2, External Secrets + 1Password Connect, SOPS/Age encryption, Longhorn storage, MetalLB, Ingress-Nginx, cert-manager

## Essential Commands

Cluster credentials live in 1Password (vault `homelab`, items prefixed `talos.`).
Stream them straight into the tools so nothing lands on disk:

```bash
talosctl --talosconfig <(op document get talos.talosconfig --vault homelab) -e 10.10.0.200 -n 10.10.0.200 health
kubectl --kubeconfig <(op document get talos.kubeconfig --vault homelab) get nodes
```

`flux ... --with-source` reads the kubeconfig twice and fails with `<(...)`; trigger
a sync with `kubectl annotate --overwrite gitrepository/flux-system -n flux-system
reconcile.fluxcd.io/requestedAt=$(date +%s)` instead. Flux pulls this public repo
over HTTPS with no deploy key.

```bash
# Load kubeconfig (REQUIRED before kubectl/flux commands)
source ./export-kubeconfig.sh

# Check cluster status
kubectl get nodes
flux get kustomization

# Trigger Flux sync after pushing changes
flux reconcile source git flux-system
flux reconcile kustomization flux-system --with-source

# Encrypt secrets before committing
sops --encrypt --in-place <file>

# Edit encrypted file (decrypts, opens editor, re-encrypts)
sops <file>

# Decrypt for viewing
sops -d <file>

# Bootstrap Flux secrets (one-time setup)
./setup-flux-secrets.sh

# One-time local setup: pre-commit snapshot hook + sops merge driver
./network/install-hooks.sh

# Snapshot every network device's config into network/ (OPNsense, MikroTik, ...)
./network/backup.sh

# Read a stored device config
sops -d --input-type binary --output-type binary network/secrets/opnsense-config.xml

# Talos dashboard
talosctl dashboard -n 10.10.0.200 -e 10.10.0.200 --talosconfig <(sops -d provisioning/talosconfig)

# Apply Talos config to node
talosctl apply-config --insecure --nodes <IP> --file <(sops -d provisioning/worker.yaml) --config-patch @provisioning/nodes/<node>.yaml
```

## Repository Structure

- **`cluster/`**: Kubernetes manifests (Flux source of truth). Changes here auto-deploy.
  - `flux-system/`: Flux components
  - `networking/`: MetalLB, Ingress-Nginx. (CoreDNS and External-DNS were removed
    in the 2026-08-22 DNS rework - see `cluster/README-DNS.md`.)
  - `cert-manager/`: SSL certificate automation
  - `storage/`: Longhorn distributed storage
  - `monitoring/`: Prometheus, Grafana
  - `apps/`: Applications (media stack, home automation, databases, etc.)
- **`provisioning/`**: Talos machine configs for node bootstrapping only (not K8s manifests)
  - `nodes/`: Node-specific patches
- **`network/`**: The devices outside the cluster - OPNsense, Proxmox, MikroTik,
  Pi-hole, Home Assistant. `backup.sh` snapshots each one into
  `network/secrets/` (SOPS-encrypted raw configs) and `network/plain/`
  (secret-stripped views for diffing, also SOPS-encrypted; `git diff`
  decrypts them via the `sops` textconv). A backup, not GitOps: none of
  it reconciles. See `network/README.md`.
- **`docs/`**: Operational documentation
  - `operational-gotchas.md`: non-obvious failure modes from the single-node revive (MetalLB exclude-lb, cert-manager DNS-01 vs OPNsense, Pi-hole `dnsmasq_lines`, CRD bootstrap ordering)

## Critical Rules

1. **Never commit plaintext secrets.** App/cluster Secret values live in the 1Password
   vault `homelab`, item `<namespace>.<name>`, and are declared as an `ExternalSecret`
   (see `cluster/README-SECRETS.md`). SOPS (`sops --encrypt --in-place`) is only for
   the Connect bootstrap Secrets, `provisioning/` and `network/`.

2. **GitOps workflow.** Don't manually `kubectl apply` for production changes—commit to git and let Flux sync. Manual apply is only for fast iteration.

3. **Talos is immutable.** No SSH access. Use `talosctl` for all node operations.

4. **Storage.** Use `longhorn` storage class for all PVCs. Do not use `local-path`.

5. **New applications.** Add to `cluster/apps/`, list the file in
   `cluster/apps/kustomization.yaml`, add a `monitor` site to
   `cluster/apps/glance/glance.yml`, and add the namespace to both reflector
   annotation lists in `cluster/cert-manager/wildcard-certificate.yaml`.
   Glance is the only dashboard. Its config is assembled into a hashed ConfigMap
   by the `configMapGenerator` in the same kustomization - editing it rolls the
   glance pod automatically. Namespace `default` is already in both reflector lists.

6. **Ingress with SSL.** Reference the shared wildcard: `secretName: eduuh-wildcard-tls`.
   Do **not** add a `cert-manager.io/cluster-issuer` annotation - one wildcard
   certificate is issued centrally and mirrored by reflector. See `cluster/README-DNS.md`.

7. **Non-cluster boxes** (Proxmox, Pi-holes, Home Assistant, MikroTik, OPNsense)
   get a `*.eduuh.com` name via reverse proxy, not DNS: a selector-less Service +
   hand-written EndpointSlice + Ingress, in `cluster/apps/external-hosts.yaml`
   (OPNsense is in `firewall.yaml`). Never `type: ExternalName` with an IP - it
   must be a DNS name and ingress-nginx 1.15 serves 503 for an IP.
   DNS needs no change; the `*.eduuh.com` wildcard already points at the ingress.

   If the proxied app filters on client IP, trust the **node** IPs
   (`10.10.0.200`, `10.10.0.201`) - Flannel's `--ip-masq` SNATs pod traffic, so
   the pod CIDR never reaches the device, and ingress-nginx is a DaemonSet so
   both nodes must be trusted. This is what makes Home Assistant return `400`.
   See `docs/operational-gotchas.md`, "Proxied apps see the NODE IP".

## SOPS Encryption

Configured in `.sops.yaml`:
- Talos configs: encrypts sensitive fields only (token, ca, crt, key, secret, password)
- kubeconfig/talosconfig: encrypts entire file
- Kubernetes Secrets in `cluster/`: encrypts `data` and `stringData` fields (now only the two Connect bootstrap Secrets in `cluster/external-secrets/`)

One-time setup (pulls age key from 1Password and stores locally):
```bash
./setup-sops-key.sh
```

This writes the key to `~/.config/sops/age/keys.txt`, which sops checks automatically.

## Network Layout

- LAN subnet: `10.10.0.0/24` (was `10.0.0.0/24`; office `10.20.0.0/24` and the LAN reach each other; OFFICE cannot reach IOT or the firewall)
- Control plane: `10.10.0.200` (`amd-w-minipc`, schedulable)
- Worker: `10.10.0.201` (`intel-w-acemagic` - a Dell laptop since 2026-11-30, USB NIC)
- Worker: `10.20.0.50` (`intel-w-laptopvm`, since 2026-12-12) - a libvirt VM on the
  Omarchy laptop, bridged (`br0`) onto the OFFICE segment, so OPNsense NATs its
  traffic to the LAN as `10.10.0.1`. Labelled out of MetalLB. Built by
  `provisioning/laptop-vm.sh`; patch `provisioning/nodes/intel-w-laptopvm.yaml`
- Pod CIDR: `10.244.0.0/16`
- Service CIDR: `10.96.0.0/12`
- MetalLB pool: `10.10.0.53-10.10.0.60` - Ingress pinned to `10.10.0.54`, Syncthing `10.10.0.56`
- DNS: Pi-hole on `10.10.0.105` / `10.10.0.106`, outside the cluster
- DHCP pool: `10.10.0.100-10.10.0.199` - static assignments live above `.200`
- **Never** use `10.10.0.208-10.10.0.223`: OPNsense force-routes that range
  through the Surfshark VPN with a kill-switch that blocks it when the tunnel drops
- Domain: `*.eduuh.com` (wildcard DNS -> ingress; not internet-facing)
