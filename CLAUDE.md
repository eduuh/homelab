# CLAUDE.md

> Last updated: 2026-12-23

## Longhorn Disk Tags

Use these tags in StorageClasses or volume selectors for workload placement:

| Tag | Disks | Use Case |
|-----|-------|----------|
| `nvme` | The Longhorn disk on each of the three nodes | Fast storage |
| `fast` | Same as `nvme` | Databases, apps needing low latency |

The cluster has **three** nodes, all permanent (see Network Layout):
`amd-w-minipc` (control plane), the worker `intel-w-desktop`, a libvirt VM on the
Omarchy desktop at `10.10.0.201`, and the worker `intel-w-lenovothinkpad`, a ThinkPad at
`10.10.0.202`. All three hold Longhorn replicas; the ThinkPad joined on 2026-12-25 with
a 500GiB Talos user volume, `/var/mnt/portable`. The old worker `intel-w-acemagic` (ACEMAGIC
hardware until 2026-09-10, then a Dell laptop) went down on 2026-12-02 and is
gone for good; it was removed on 2026-12-12.

When the ACEMAGIC died, the replicas on `amd-w-minipc` were mid-rebuild and
never became healthy, so faulted volumes came back from the nightly backups
(NFS, then on Proxmox, now on station: `nfs://10.10.0.204:/srv/longhorn-backup`), not by salvage.
`intel-c-firewall` is still absent and its node config stays commented out in
`cluster/storage/kustomization.yaml`; the `hdd` and `bulk` tags still have no
backing disks.

Default replica count is **2** - `replica-soft-anti-affinity` is off, so
replicas must land on separate nodes. `longhorn-single` and `longhorn-media` deliberately override it to 1
for data that is re-downloadable.

Media is never replicated. The pool is four single-copy roots, each a
Sonarr/Radarr root folder and a Jellyfin library path: `/media` (`media-storage`,
400Gi on `amd-w-minipc`), `/media-vm` (`media-vm`, 300Gi pinned to
`intel-w-desktop` by `longhorn-media-vm` and its `media-vm` node tag, used
remotely from amd), `/media-thinkpad` (`media-thinkpad`, 100Gi, the same on
`intel-w-lenovothinkpad`) and `/archive` (station's 2TB HDD over NFS, imported onto
directly; `media-archiver` is suspended).

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a GitOps-managed Kubernetes home lab running on Talos Linux. Infrastructure is declarative—changes to `cluster/` are automatically applied by Flux v2.

**Stack:** Talos Linux, Kubernetes, Flux v2, External Secrets + 1Password Connect, SOPS/Age encryption, Longhorn storage, MetalLB, Ingress-Nginx, cert-manager

## Essential Commands

`source scripts/homelab-env.sh` exports `SOPS_AGE_KEY_FILE`, `KUBECONFIG` and
`TALOSCONFIG`, decrypted into `$XDG_RUNTIME_DIR/homelab` (tmpfs, gone on reboot).
It reads the age key from 1Password once per boot with `opa` (dotfiles: the
machine's read-only agent service account), so it never prompts and agents can
run it unattended. A new machine gets that token from dotfiles' `gh-ssh-eduuh`. Never write the key or a decrypted config elsewhere.

```bash
source scripts/homelab-env.sh
talosctl -e 10.10.0.200 -n 10.10.0.200 health
kubectl get nodes
```

Flux pulls this public repo over HTTPS with no deploy key.

```bash
# Load kubeconfig, talosconfig, age key (REQUIRED before kubectl/flux/talosctl/sops)
source scripts/homelab-env.sh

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
talosctl dashboard -n 10.10.0.200 -e 10.10.0.200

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
- **Inverter software is in `eduuh/inverter-view`, not here**: the solar page, the
  readers, the settings and automations service, and the script that builds the
  inverter container. Here are only this house's values (`network/solar.toml`,
  `cluster/monitoring/solar-*`), the pinned commits and Home Assistant's files.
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
   `cluster/apps/kustomization.yaml`, add a line to `cluster/apps/activity/apps.json`,
   and add the namespace to both reflector annotation lists in
   `cluster/cert-manager/wildcard-certificate.yaml` (`default` is already there).
   `apps.json` feeds the dashboard, activity.eduuh.com/apps, and its up/down checks.
   Add `__pods`, a regex, when the pods are not named after the Service, or `__on`,
   the machine, for a box outside the cluster. The dashboard is in namespace `glance`,
   after the one it replaced.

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
   the pod CIDR never reaches the device. Never trust `10.10.0.1`: that is what
   any client routed over Tailscale arrives as. This is what makes Home
   Assistant return `400`.
   See `docs/operational-gotchas.md`, "Proxied apps see the NODE IP".

8. **Shell or Python.** Use shell only to run commands in sequence. Use Python
   (standard library only) once a script parses structured data, does decimal
   maths, keeps state or decides whether something is healthy. Existing scripts
   that break this are ported one at a time, carrying their comments over.
   CI runs ShellCheck on every shell script.

## SOPS Encryption

Configured in `.sops.yaml`:
- Talos configs: encrypts sensitive fields only (token, ca, crt, key, secret, password)
- kubeconfig/talosconfig: encrypts entire file
- Kubernetes Secrets in `cluster/`: encrypts `data` and `stringData` fields (now only the two Connect bootstrap Secrets in `cluster/external-secrets/`)

`source scripts/homelab-env.sh` sets `SOPS_AGE_KEY_FILE`, so `sops` works with
no further setup.

## Network Layout

- LAN subnet: `10.10.0.0/24` (was `10.0.0.0/24`). Proxmox `nic0`, the old OFFICE
  port, joined the LAN bridge `vmbr0` on 2026-12-18; station's cable is on it.
  OFFICE (`10.20.0.0/24`, OPNsense opt4 on `vmbr1`) is empty and pending removal
- Control plane: `10.10.0.200` (`amd-w-minipc`, schedulable)
- Worker: `10.10.0.201` (`intel-w-desktop`) - a libvirt VM on station (the Omarchy
  desktop), bridged (`br0`) onto the LAN. Moved off OFFICE (`10.20.0.50`) on
  2026-12-14 when OFFICE lost link after a power cut. Labelled out of MetalLB.
  If station's `br0` is re-created after libvirt starts the VM, `vnet0` drops
  out of the bridge and the node goes `NotReady`: `sudo ip link set vnet0 master br0`.
  Built by `provisioning/desktop-vm.sh`; patch `provisioning/nodes/intel-w-desktop.yaml`.
  Static in Talos, and Kea-reserved on the LAN subnet for MAC
  `52:54:00:10:20:50` (set in `desktop-vm.sh`) so nothing else is handed `.201`
- Second worker: `10.10.0.202` (`intel-w-lenovothinkpad`) - the ThinkPad, ethernet
  only (Talos has no Wi-Fi), DHCP with a Kea reservation for MAC `00:2b:67:30:46:b5`.
  An ordinary worker that stays in the house: no taint, and it alerts like any
  other node when it is down. Away from home, reach it like the rest of the LAN,
  through OPNsense's Tailscale subnet route. Patch `provisioning/nodes/intel-w-lenovothinkpad.yaml`.
- Pod CIDR: `10.244.0.0/16`
- Service CIDR: `10.96.0.0/12`
- MetalLB pool: `10.10.0.53-10.10.0.60` - Ingress pinned to `10.10.0.54`, Syncthing `10.10.0.56`
- Station (the Omarchy desktop): `10.10.0.204`, static on `br0`
  (`provisioning/desktop-vm.sh`) and Kea-reserved. Its 2TB HDD
  serves `nfs-bulk`, the Longhorn backup target and Proxmox's second vzdump
  copy over NFS (`network/station-nfs.sh`). Moved from Proxmox 2026-12-14
- DNS: one Pi-hole, `10.10.0.106` (Proxmox LXC 101), outside the cluster
- Solar Assistant Pi: `10.10.0.105`, Kea-reserved for its wired MAC
  `2c:cf:67:b1:4d:5b` since 2026-12-27. Runs Gatus only: the inverter cable and
  the MQTT broker moved to Proxmox LXC 104 (`10.10.0.205`) on 2026-12-27. It was wrongly recorded as removed on
  2026-12-24: it had only moved to `.110` on DHCP
- Image cache: `10.10.0.203`, zot in Proxmox LXC 103 (`network/image-cache/`,
  deployed by `network/deploy-image-cache.sh`). Every node pulls through it and
  falls back to the internet. An image from a **new registry** needs an entry in
  its `config.json` and in all three node patches (CI checks). It is not the zot
  at `registry.eduuh.com`, which holds our own images
- Windows laptop (MetaTrader 5): `10.10.0.101` on Wi-Fi, needs a Kea reservation;
  `cluster/apps/mt5-api.yaml` proxies to it
- DHCP pool: `10.10.0.100-10.10.0.199` - static assignments live above `.200`
- Domain: `*.eduuh.com` (wildcard DNS -> ingress; not internet-facing)
