# CLAUDE.md

> Last updated: 2026-01-24

## Longhorn Disk Tags

Use these tags in StorageClasses or volume selectors for workload placement:

| Tag | Disks | Use Case |
|-----|-------|----------|
| `nvme` | System NVMe on both workers | Fast storage |
| `fast` | Same as `nvme` | Databases, apps needing low latency |
| `hdd` | `/var/mnt/sdb` on intel-w-acemagic | Bulk storage |
| `bulk` | Same as `hdd` | Media, backups, large files |

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a GitOps-managed Kubernetes home lab running on Talos Linux. Infrastructure is declarative—changes to `cluster/` are automatically applied by Flux v2.

**Stack:** Talos Linux, Kubernetes, Flux v2, SOPS/Age encryption, Longhorn storage, MetalLB, Ingress-Nginx, cert-manager

## Essential Commands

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

# Talos dashboard
talosctl dashboard -n 10.0.0.201 -e 10.0.0.201 --talosconfig <(sops -d provisioning/talosconfig)

# Apply Talos config to node
talosctl apply-config --insecure --nodes <IP> --file <(sops -d provisioning/worker.yaml) --config-patch @provisioning/nodes/<node>.yaml
```

## Repository Structure

- **`cluster/`**: Kubernetes manifests (Flux source of truth). Changes here auto-deploy.
  - `flux-system/`: Flux components
  - `networking/`: MetalLB, Ingress-Nginx, CoreDNS, External-DNS
  - `cert-manager/`: SSL certificate automation
  - `storage/`: Longhorn distributed storage
  - `monitoring/`: Prometheus, Grafana
  - `apps/`: Applications (media stack, home automation, databases, etc.)
- **`provisioning/`**: Talos machine configs for node bootstrapping only (not K8s manifests)
  - `nodes/`: Node-specific patches
- **`docs/`**: Operational documentation

## Critical Rules

1. **Never commit plaintext secrets.** All secrets must be SOPS-encrypted. Use `sops --encrypt --in-place`.

2. **GitOps workflow.** Don't manually `kubectl apply` for production changes—commit to git and let Flux sync. Manual apply is only for fast iteration.

3. **Talos is immutable.** No SSH access. Use `talosctl` for all node operations.

4. **Storage.** Use `longhorn` storage class for all PVCs. Do not use `local-path`.

5. **New applications.** Add to `cluster/apps/` and update `cluster/apps/glance.yaml` dashboard config.

6. **Ingress with SSL.** Use annotation `cert-manager.io/cluster-issuer: letsencrypt-prod` and define `tls` section.

## SOPS Encryption

Configured in `.sops.yaml`:
- Talos configs: encrypts sensitive fields only (token, ca, crt, key, secret, password)
- kubeconfig/talosconfig: encrypts entire file
- Kubernetes Secrets in `cluster/`: encrypts `data` and `stringData` fields

One-time setup (pulls age key from 1Password and stores locally):
```bash
./setup-sops-key.sh
```

This writes the key to `~/.config/sops/age/keys.txt`, which sops checks automatically.

## Network Layout

- Control plane: `10.0.0.201`
- Pod CIDR: `10.244.0.0/16`
- Service CIDR: `10.96.0.0/12`
- MetalLB IPs: `10.0.0.53` (CoreDNS), `10.0.0.54` (Ingress), `10.0.0.55` (Pi-hole)
- Domain: `*.eduuh.com`
