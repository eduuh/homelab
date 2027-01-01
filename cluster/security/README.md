# Security

Alertmanager configuration, network policies and the agent that enforces them,
and the pod-security alert rule. Everything here is applied by Flux through
`kustomization.yaml`.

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

`network-policies-apps.yaml` limits who may reach these pods, mostly apps with
no login of their own that sit behind Authentik at the ingress. Without it, any
pod could go around Authentik through the Service.

| Policy (`namespace/name`) | Allowed in |
|---------------------------|------------|
| `paperless/paperless-gpt` | ingress-nginx, glance |
| `longhorn-system/longhorn-ui` | ingress-nginx, glance |
| `longhorn-system/longhorn-manager-metrics` | `monitoring`, port 9500 only |
| `monitoring/prometheus` | `monitoring`, ingress-nginx, glance, netalertx, `forge/forge-api`, `n8n/n8n` |
| `monitoring/alertmanager` | `monitoring`, ingress-nginx, glance |
| `monitoring/solar-settings` (in `monitoring/solar-settings.yaml`) | the ingress-nginx controller; egress to the MQTT broker only |
| `media/sonarr` | pods in `media` labelled `sonarr-client: "true"`, the ingress-nginx controller, `glance/{activity,blackbox}` |
| `forge/docs-web` | ingress-nginx, glance |
| `forge/mt5-web` | the ingress-nginx controller, `glance/blackbox` |
| `forge/dsa-runner` | the ingress-nginx controller, `glance/blackbox`; no egress at all, because it runs submitted code |
| `laptop/laptop` (in `apps/laptop.yaml`) | the ingress-nginx controller, `glance/blackbox`; egress to DNS and the internet only |

`kube-network-policies.yaml` enforces them. The CNI is Flannel, which ignores
NetworkPolicy, so the `kube-network-policies` DaemonSet in `kube-system` does it
on each node:

- Only pods selected by a policy are affected.
- It fails open: if the agent is not running on a node, packets pass.
- Peers are pods. Traffic from node addresses (kube-apiserver, `hostNetwork`
  pods) is denied unless a rule has no `from`, as in `allow-dns`. Kubelet probes
  run as root and are exempt.

### 3. Prometheus Rules

`prometheus-rules-security.yaml` (`security-alerts`) holds `PodSecurityViolation`.
The other alert rules live elsewhere. Define each condition once, in one of:

| Where | Conditions |
|-------|------------|
| `cluster/monitoring/cluster-alerts.yaml` | node down and CPU, Job pods, certificates, ingress error ratio and controller down, essential-app capacity, Flux |
| `cluster/storage/longhorn-prometheus-rules.yaml` | Longhorn volumes, disks, nodes, backups |
| `cluster/networking/ingress-nginx.yaml` (HelmRelease values) | ingress request rate, absolute 5xx rate |
| kube-prometheus-stack default rules | generic Kubernetes and node checks: memory, filesystems, crash loops, pods not ready |

### 4. Pod Disruption Budgets

None here. `minAvailable: 1` on a single-replica workload protects nothing and
blocks `kubectl drain` forever. Apps that run two replicas define their own next
to the Deployment in `cluster/apps/`.

## Checking

```bash
kubectl -n monitoring get externalsecret alertmanager-config
kubectl get networkpolicies -A
kubectl -n monitoring get prometheusrule security-alerts
kubectl -n kube-system get daemonset kube-network-policies
kubectl get pdb -A

# Alertmanager UI: https://alertmanager.eduuh.com
```

## References

- [Kubernetes Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
- [Alertmanager Configuration](https://prometheus.io/docs/alerting/latest/configuration/)
