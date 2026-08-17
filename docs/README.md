# Docs

Two eras, kept apart so it is obvious which is which.

## Current — the network and the house

| Doc | What |
|---|---|
| [network-plan.md](network-plan.md) | segment design: TRUSTED, IOT, OFFICE, VPN |
| [usage.md](usage.md) | data usage tracking |
| [security.md](security.md) | the security posture, some of it cluster-era |

See also `network/README.md`, which is the practical entry point for everything
running today, and `network/homeassistant/README.md` for the automations.

## Archived — the Kubernetes cluster

The cluster was torn down. These are kept because they describe real decisions
and the reasoning survives the hardware.

| Doc | What |
|---|---|
| [cluster-overview.md](cluster-overview.md) | how the cluster was laid out |
| [storage.md](storage.md) | Longhorn, replication, volumes |
| [MONITORING.md](MONITORING.md) | Prometheus, Grafana, Alertmanager |
| [monitoring-implementation.md](monitoring-implementation.md) | what was built, task by task |
| [dashboard-previews.md](dashboard-previews.md) | Grafana dashboard layouts |
| [SECURITY-MONITORING-IMPLEMENTATION.md](SECURITY-MONITORING-IMPLEMENTATION.md) | Trivy and Falco rollout |
| [pod-security-standards.md](pod-security-standards.md) | PSS design |
| [PSS-IMPLEMENTATION.md](PSS-IMPLEMENTATION.md) | PSS rollout |
| [HUBBLE.md](HUBBLE.md) | flow visibility |
| [CILIUM-MIGRATION.md](CILIUM-MIGRATION.md) | moving to eBPF networking |
| [reboot-resilience.md](reboot-resilience.md) | surviving restarts |

Nothing here reconciles against anything now. Read it as history.
