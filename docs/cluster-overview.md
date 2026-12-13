# 🏗️ Cluster Overview

A snapshot of the cluster as it runs (checked 2026-12-13).

## 📊 Cluster Details

* **Kubernetes Version**: `v1.36.3`
* **Talos Version**: `v1.14.8`
* **Kernel Version**: `6.18.67-talos`
* **Container Runtime**: `containerd://2.3.8`
* **Control Plane Endpoint**: `https://10.10.0.200:6443`

## 🖥️ Nodes

| Name               | Role              | IP Address   | CPU | Memory  | Longhorn disk (`/var/lib/longhorn`) | Where |
|--------------------|-------------------|--------------|-----|---------|-------------------------------------|-------|
| `amd-w-minipc`     | **Control Plane** (schedulable) | `10.10.0.200` | 16 | ~12.5 GiB | ~930 GiB | AMD mini PC, LAN |
| `intel-w-laptopvm` | Worker            | `10.20.0.50` | 8   | ~15.6 GiB | ~400 GiB | libvirt VM on the Omarchy desktop, OFFICE segment |

## 📊 Resource Capacity

* **Total CPU**: 24 cores
* **Total Memory**: ~28 GiB
* **Total Longhorn Storage**: ~1.3 TiB (raw)
* **Max Pods**: 220 (110 per node)

## 🔄 GitOps Status (Flux)

The cluster is managed by Flux v2: one Kustomization, `flux-system`, applies
`./cluster` from `github.com/eduuh/homelab` (branch `main`).

## 🛠️ Network

* **CNI**: Flannel (default Talos CNI)
* **Service CIDR**: `10.96.0.0/12`
* **Pod CIDR**: `10.244.0.0/16`
* **Load Balancer**: MetalLB (Layer 2), pool `10.10.0.53-10.10.0.60`
* **Ingress Controller**: Ingress-Nginx (`10.10.0.54`)

## 💾 Storage

* **Provider**: Longhorn (v1.13.0)
* **Type**: Distributed Block Storage
* **Dashboard**: `https://longhorn.eduuh.com`
* **Replicas**: 2 (default; `longhorn-single` and `longhorn-media` use 1)

## 📱 Applications

All under `*.eduuh.com` through Ingress-Nginx.

| Area | Hosts |
| ---- | ----- |
| Apps | `glance`, `images` (Immich), `sync` (Syncthing), `draw` (Excalidraw), `diagrams` (draw.io), `tools` (IT Tools), `memos`, `n8n`, `ntfy`, `matrix` + `element`, `blog`, `seo` (Open SEO), `speedtest` |
| Forge | `forge`, `forge-api`, `sokoni`, `admin`, `typing` |
| Media | `jellyfin`, `sonarr`, `radarr`, `prowlarr`, `sabnzbd`, `qbittorrent` |
| Monitoring | `grafana`, `prometheus`, `alertmanager` |
| Infrastructure | `longhorn`; proxies to devices outside the cluster: `firewall`, `proxmox`, `mikrotik`, `pihole`, `pihole2`, `hass`, `solar` |
