# Docs

## Cluster

| Doc | What |
|---|---|
| [cluster-overview.md](cluster-overview.md) | how the cluster is laid out |
| [operational-gotchas.md](operational-gotchas.md) | non-obvious failure modes and their fixes |
| [RECOVER-AMD-NODE.md](RECOVER-AMD-NODE.md) | recovering the control-plane node |
| [reboot-resilience.md](reboot-resilience.md) | surviving restarts |
| [storage.md](storage.md) | Longhorn, replication, volumes |
| [MONITORING.md](MONITORING.md) | Prometheus, Grafana, Alertmanager |
| [monitoring-implementation.md](monitoring-implementation.md) | what was built, task by task |
| [dashboard-previews.md](dashboard-previews.md) | Grafana dashboard layouts |
| [SECURITY-MONITORING-IMPLEMENTATION.md](SECURITY-MONITORING-IMPLEMENTATION.md) | Trivy and Falco rollout |
| [pod-security-standards.md](pod-security-standards.md) | PSS design |
| [PSS-IMPLEMENTATION.md](PSS-IMPLEMENTATION.md) | PSS rollout |

## Network and the house

| Doc | What |
|---|---|
| [network-plan.md](network-plan.md) | segment design: TRUSTED, IOT, OFFICE, VPN |
| [usage.md](usage.md) | data usage tracking |
| [security.md](security.md) | the security posture |

See also `network/README.md`, the practical entry point for the devices outside
the cluster, and `network/homeassistant/README.md` for the automations.
