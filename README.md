# Home Lab

A GitOps-powered Kubernetes cluster running on immutable infrastructure. Push to git, watch it deploy.

```
Talos Linux → Kubernetes → Flux → Your Apps
```

## What's Running

| Category | Apps |
|----------|------|
| **Media** | Plex, Sonarr, Radarr, Prowlarr, qBittorrent, Overseerr |
| **Photos** | Immich |
| **Files** | Nextcloud, Syncthing |
| **Security** | Vaultwarden, Pi-hole |
| **Mail** | Stalwart |
| **Automation** | n8n |
| **Monitoring** | Uptime Kuma, Prometheus, Grafana |

## The Stack

- **Talos Linux** — No SSH, no shell, no package manager. Just an API.
- **Flux** — Git is the source of truth. Commits become deployments.
- **SOPS + Age** — Secrets encrypted in git, decrypted at deploy time.
- **Longhorn** — Distributed storage across nodes with automatic replication.
- **MetalLB** — Bare metal load balancing on Layer 2.

## Quick Start

```bash
source ./export-kubeconfig.sh
kubectl get nodes
flux get kustomization
```

## Docs

- [Cluster Overview](docs/cluster-overview.md) — Hardware, network, capacity
- [Operations](docs/usage.md) — Day-to-day commands
- [Security](docs/security.md) — Encryption and secrets
