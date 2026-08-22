# 🏗️ Cluster Overview

This document provides a snapshot of the current cluster configuration and status.

## 📊 Cluster Details

* **Kubernetes Version**: `v1.34.1`
* **Talos Version**: `v1.11.5`
* **Kernel Version**: `6.12.57-talos`
* **Container Runtime**: `containerd://2.1.5`
* **Control Plane Endpoint**: `https://10.0.0.201:6443`

## 🖥️ Nodes

| Name               | Role              | IP Address   | CPU | Memory | Primary Disk   | Additional Storage | OS Image        | Status |
|--------------------|-------------------|--------------|-----|--------|----------------|--------------------|-----------------|--------|
| `intel-c-firewall` | **Control Plane** | `10.0.0.201` | 4   | 6GB    | 100GB (VirtIO) | -                  | Talos (v1.11.5) | Ready  |
| `amd-w-minipc`     | Worker            | `10.0.0.200` | 16  | 13GB   | 1TB (NVMe)     | -                  | Talos (v1.11.5) | Ready  |
| `intel-w-acemagic` | Worker            | `10.0.0.202` | 4   | 16GB   | 1TB (NVMe)     | -                  | Talos (v1.11.5) | Ready  |

## 📊 Resource Capacity

* **Total CPU**: 24 Cores
* **Total Memory**: ~35 GB
* **Total Storage**: ~2.1 TB (Raw)
* **Max Pods**: 330 (110 per node)

## 🔄 GitOps Status (Flux)

The cluster is managed by Flux v2.

* **Source**: `github.com/eduuh/kube-homelab` (Branch: `main`)
* **Sync Status**: ✅ Ready
* **Managed Resources**:
  * `flux-system` (Core components)
  * `networking` (Ingress, MetalLB, ExternalDNS, Cert-Manager)
  * `storage` (Longhorn)
  * `apps` (Homepage, applications, monitoring)

## 🛠️ Network

* **CNI**: Flannel (Default Talos CNI)
* **Service CIDR**: `10.96.0.0/12` (Default)
* **Pod CIDR**: `10.244.0.0/16` (Default)
* **Inter-node Throughput**: ~909 Mbits/sec (Measured via iperf3 between `intel-c-firewall` and `amd-w-minipc` on 2025-12-26)
* **Load Balancer**: MetalLB (Layer 2 Mode)
* **Ingress Controller**: Ingress-Nginx

## 💾 Storage

* **Provider**: Longhorn (v1.5.x)
* **Type**: Distributed Block Storage
* **Dashboard**: `https://longhorn.eduuh.com`
* **Replicas**: 3 (Default)

## 📱 Applications

### General

| Application | URL | Description |
| ----------- | --- | ----------- |
| **Homepage** | `https://homepage.eduuh.com` | Main Dashboard |
| **Excalidraw** | Tailscale | Collaborative Whiteboard |
| **IT Tools** | Tailscale | Developer Utilities |
| **Immich** | Tailscale | Photo & Video Backup |
| **n8n** | Tailscale | Workflow Automation |
| **Memos** | Tailscale | Note Taking |
| **Bitwarden (Vaultwarden)** | Tailscale | Password Manager |
| **Syncthing** | `https://sync.eduuh.com` | File Synchronisation |
| **Sokoni** | Tailscale | Marketplace |

### Monitoring

| Application | URL | Description |
| ----------- | --- | ----------- |
| **Grafana** | Tailscale | Metrics Dashboards |
| **Prometheus** | Tailscale | Metrics Collection |
| **Alertmanager** | Tailscale | Alert Routing |

### Infrastructure

| Application | URL | Description |
| ----------- | --- | ----------- |
| **Longhorn** | Tailscale | Distributed Storage Management |
