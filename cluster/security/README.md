# Security

Alertmanager configuration, baseline network policies, Prometheus alert rules
and PodDisruptionBudgets for the cluster. Everything here is applied by Flux
through `kustomization.yaml`.

## Components

### 1. Alertmanager configuration

`alertmanager-config-secret.yaml` is an ExternalSecret that builds the
`monitoring/alertmanager-config` Secret from 1Password (vault `homelab`, item
`monitoring.alertmanager-config`). kube-prometheus-stack mounts it with
`useExistingSecret: true`.

Routing (receivers `null`, `n8n-telegram`, `n8n-watchdog`, `home-assistant`):

| Alerts | Receiver |
|--------|----------|
| `Watchdog` | `n8n-watchdog` (dead man's switch heartbeat) |
| `severity: critical` | `n8n-telegram` (Telegram via n8n) and `home-assistant` |
| `severity: warning` | `home-assistant` (`script.power_notify`) |

To change routing, edit the 1Password item; External Secrets refreshes the
Secret within an hour.

### 2. Network Policies

`network-policies-baseline.yaml`:

- `default/default-deny-ingress` - deny all ingress in `default`
- `kube-system/allow-dns` - CoreDNS accepts DNS from every namespace
- `default/allow-from-ingress` - ingress-nginx may reach `default`
- `default/allow-prometheus-scraping` - Prometheus may scrape `default`

The CNI is Flannel, which does not enforce NetworkPolicy, so these objects are
declarative only today: nothing is actually blocked.

### 3. Prometheus Rules

- `prometheus-rules-security.yaml` (`security-alerts`): `PodSecurityViolation`,
  plus Trivy and Falco rules.
- `prometheus-rules-network.yaml` (`network-alerts`): ingress-nginx request rate,
  5xx rate and certificate expiry, plus Cilium and Hubble rules.

Trivy, Falco, Cilium and Hubble are not deployed, so their rules never fire.

### 4. Pod Disruption Budgets

`pod-disruption-budgets.yaml` keeps one pod of `immich-postgres` and
`immich-valkey` available during voluntary disruptions (node drains).

## Checking

```bash
kubectl -n monitoring get externalsecret alertmanager-config
kubectl get networkpolicies -A
kubectl -n monitoring get prometheusrule security-alerts network-alerts
kubectl -n immich get pdb

# Alertmanager UI: https://alertmanager.eduuh.com
```

## References

- [Kubernetes Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
- [Alertmanager Configuration](https://prometheus.io/docs/alerting/latest/configuration/)
