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
| **Security** | Vaultwarden, Pi-hole, Trivy Operator, Falco |
| **Mail** | Stalwart |
| **Automation** | n8n |
| **Monitoring** | Uptime Kuma, Prometheus, Grafana, Alertmanager |
| **Network** | Cilium CNI, Hubble, Ingress-Nginx |

## The Stack

- **Talos Linux** — No SSH, no shell, no package manager. Just an API.
- **Flux** — Git is the source of truth. Commits become deployments.
- **SOPS + Age** — Secrets encrypted in git, decrypted at deploy time.
- **Longhorn** — Distributed storage across nodes with automatic replication.
- **MetalLB** — Bare metal load balancing on Layer 2.
- **Cilium** — eBPF-based CNI with Hubble for network observability.
- **Trivy Operator** — Continuous vulnerability scanning for container images.
- **Falco** — Runtime security monitoring with eBPF.

## Security & Monitoring

This cluster includes comprehensive security monitoring and network observability:

- **CVE Scanning**: Trivy Operator continuously scans all container images
- **Runtime Security**: Falco detects anomalous behavior in real-time
- **Network Observability**: Hubble provides service maps and flow visibility
- **Alerting**: Prometheus Alertmanager sends alerts to Discord channels
- **Network Policies**: Microsegmentation for traffic control
- **Pod Security Standards**: Enforced at namespace level

See [Security Monitoring Implementation](docs/SECURITY-MONITORING-IMPLEMENTATION.md) for details.

## Quick Start

```bash
source ./export-kubeconfig.sh
kubectl get nodes
flux get kustomization

# View security status
kubectl get vulnerabilityreports -A
kubectl get pods -n falco-system
kubectl get pods -n trivy-system

# Access monitoring dashboards
# - Grafana: https://grafana.eduuh.com
# - Prometheus: https://prometheus.eduuh.com
# - Alertmanager: https://alertmanager.eduuh.com
# - Falco UI: https://falco.eduuh.com
# - Hubble UI: https://hubble.eduuh.com
```

## Docs

- [Cluster Overview](docs/cluster-overview.md) — Hardware, network, capacity
- [Operations](docs/usage.md) — Day-to-day commands
- [Security](docs/security.md) — Encryption and secrets
- [Security Monitoring](docs/SECURITY-MONITORING-IMPLEMENTATION.md) — Security & network monitoring setup
- [Cilium Migration](docs/CILIUM-MIGRATION.md) — CNI migration guide
- [Pod Security Standards](docs/pod-security-standards.md) — PSS implementation
