# Cluster Overview

Versions, nodes, network, storage classes and hosts were re-derived from the
repo on 2026-12-23: they are what git declares, not a reading of the live
cluster. Values marked "measured 2026-12-13" come from the last live check and
have not been repeated.

## Versions

| Component | Version | Source |
|---|---|---|
| Kubernetes | `v1.37.4` | kubelet and control-plane images in `provisioning/controlplane.yaml`, `worker.yaml` |
| Talos | `v1.14.8` | installer images in `provisioning/nodes/*.yaml` |
| Longhorn | `1.13.0` | `cluster/storage/longhorn.yaml` |
| Kernel | `6.18.67-talos` | measured 2026-12-13 |
| Container runtime | `containerd://2.3.8` | measured 2026-12-13 |

Control plane endpoint: `https://10.10.0.200:6443`

## Nodes

| Name | Role | IP address | Where |
|---|---|---|---|
| `amd-w-minipc` | Control plane, schedulable | `10.10.0.200` | AMD mini PC, LAN |
| `intel-w-desktop` | Worker | `10.10.0.201` | libvirt VM on station (the Omarchy desktop), LAN |
| `intel-w-lenovothinkpad` | Worker | `10.10.0.202` (DHCP, Kea-reserved) | ThinkPad, ethernet only, LAN |

All three stay in the house and take ordinary workloads. `intel-w-lenovothinkpad` holds no
Longhorn replicas: it has no node config in `cluster/storage/`. It also runs a
second Jellyfin as a Talos static pod (`provisioning/nodes/intel-w-lenovothinkpad.yaml`).

## Resource Capacity

Measured 2026-12-13, before `intel-w-lenovothinkpad` (8 CPU, ~30 GiB) was added:

| Node | CPU | Memory | Longhorn disk (`/var/lib/longhorn`) |
|---|---|---|---|
| `amd-w-minipc` | 16 | ~12.5 GiB | ~930 GiB |
| `intel-w-desktop` | 8 | ~15.6 GiB | ~950 GiB (2026-12-23) |

`provisioning/desktop-vm.sh` has given the VM 10 vCPUs since 2026-12-16.

## GitOps (Flux)

The cluster is managed by Flux v2: one Kustomization, `flux-system`, applies
`./cluster` from `github.com/eduuh/homelab` (branch `main`).

## Network

* **CNI**: Flannel (default Talos CNI)
* **Service CIDR**: `10.96.0.0/12`
* **Pod CIDR**: `10.244.0.0/16`
* **Load balancer**: MetalLB (Layer 2), pool `10.10.0.53-10.10.0.60`
* **Ingress controller**: ingress-nginx (`10.10.0.54`)

## Storage

* **Provider**: Longhorn, dashboard at `https://longhorn.eduuh.com`
* **Replicas**: 2 by default; `longhorn-single`, `longhorn-media` and
  `longhorn-media-vm` use 1
* **Bulk data**: `nfs-bulk`, NFS on station's HDD

See [storage.md](storage.md).

## Applications

Hosts with an Ingress under `cluster/`, all `*.eduuh.com` through ingress-nginx
unless noted.

| Area | Hosts |
| ---- | ----- |
| Apps | `glance`, `images` (Immich), `sync` (Syncthing), `draw` (Excalidraw), `diagrams` (draw.io), `tools` (IT Tools), `memos`, `karakeep`, `paperless`, `paperless-gpt`, `nextcloud`, `office` (its document editor), `scriberr`, `n8n`, `ntfy`, `matrix`, `element`, `postiz`, `seo` (Open SEO), `blog` (also the bare `eduuh.com`) |
| Forge and wira360 | `forge`, `forge-api`, `sokoni`, `admin`, `typing`, `hotspot`, `portfolio`, `work`, `dsa`, `money` (also `money.wira360.com`), `docs` (also `docs.wira360.com`) |
| Media | `jellyfin`, `seerr`, `sonarr`, `radarr`, `prowlarr`, `bazarr`, `sabnzbd`, `metube` |
| Monitoring | `grafana`, `prometheus`, `alertmanager`, `speedtest`, `netalertx`, `network` (network view) |
| Infrastructure | `auth` (Authentik), `longhorn`, `registry` (zot) |
| Devices outside the cluster | `firewall` (OPNsense), `proxmox`, `mikrotik`, `pihole2` (the only Pi-hole), `hass` (Home Assistant), `solar` (Solar Assistant) |
