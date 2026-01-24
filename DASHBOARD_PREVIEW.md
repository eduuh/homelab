# Dashboard Previews

## Cluster Overview Dashboard (Single Pane of Glass)

### Top Row - Cluster Health Metrics
```
┌─────────────┬─────────────┬──────────────┬──────────┬──────────────┬──────────────┬─────────────┬──────────────┐
│ Nodes Ready │ Pods Running│ Pods NotReady│  Volumes │ Unhealthy Vol│ Certificates │ Ingress RPS │ Active Alerts│
│      2      │     48      │      0       │    12    │      0       │     15       │    25.3     │      0       │
│   ✅ Up     │   Running   │     OK       │  Total   │   Healthy    │    Valid     │   req/sec   │    None      │
└─────────────┴─────────────┴──────────────┴──────────┴──────────────┴──────────────┴─────────────┴──────────────┘
```

### Compute Resources
```
CPU Usage by Node                          Memory Usage by Node
┌─────────────────────────────────┐       ┌─────────────────────────────────┐
│ 📊                              │       │ 📊                              │
│ control-plane: 35%              │       │ control-plane: 55%              │
│ worker-1: 45%                   │       │ worker-1: 65%                   │
│ worker-2: 28%                   │       │ worker-2: 48%                   │
└─────────────────────────────────┘       └─────────────────────────────────┘
```

### Storage Overview
```
┌──────────────┬─────────────┬──────────────┬─────────────────────────────┐
│Storage Usage │Storage Used │Storage Avail │  Disk Usage Trends          │
│    68.5%     │   685 GB    │   315 GB     │  📈 Timeline chart          │
└──────────────┴─────────────┴──────────────┴─────────────────────────────┘
```

---

## Longhorn Storage Dashboard

### Storage Summary
```
┌──────────────┬─────────────┬──────────────┬──────────────┐
│Total Capacity│  Total Used │Total Available│ Usage %      │
│   1.0 TB     │   685 GB    │   315 GB     │   68.5%      │
└──────────────┴─────────────┴──────────────┴──────────────┘
```

### Volume Health
```
┌──────────────┬──────────────┬─────────────────────────────────────┐
│Total Volumes │Unhealthy Vol │        Volume Status Table          │
│     12       │      0       │ ┌────────────────┬────────┐         │
│              │              │ │ Volume         │ Status │         │
│              │              │ ├────────────────┼────────┤         │
│              │              │ │ pvc-mysql-data │ ✅ OK  │         │
│              │              │ │ pvc-grafana    │ ✅ OK  │         │
│              │              │ │ pvc-prometheus │ ✅ OK  │         │
└──────────────┴──────────────┴─┴────────────────┴────────┴─────────┘
```

### Node & Disk Status
```
Node Status Table                    Disk Usage per Node
┌─────────────┬────────┐            ┌─────────────────────────────┐
│    Node     │ Status │            │ 📊 Timeline chart           │
├─────────────┼────────┤            │ worker-1-nvme: 70%          │
│ worker-1    │ ✅ OK  │            │ worker-2-nvme: 65%          │
│ worker-2    │ ✅ OK  │            │ worker-2-hdd: 45%           │
└─────────────┴────────┘            └─────────────────────────────┘
```

---

## Ingress-Nginx Dashboard

### Controller Status
```
┌──────────────┬──────────────┬──────────────┬──────────────┬──────────────┬──────────────┐
│ Controller   │  Instances   │Request Rate  │   Active     │ 5xx Error %  │ 4xx Error %  │
│   Status     │              │              │ Connections  │              │              │
│   ✅ Up      │      2       │   25.3 rps   │     45       │    0.5%      │    2.3%      │
└──────────────┴──────────────┴──────────────┴──────────────┴──────────────┴──────────────┘
```

### Traffic Patterns
```
Request Rate by Status Code              Network I/O
┌─────────────────────────────────┐     ┌─────────────────────────────────┐
│ 📊 Timeline chart               │     │ 📊 Timeline chart               │
│ 2xx: 85% (21.5 rps)            │     │ Request:  5.2 MB/s              │
│ 3xx: 10% (2.5 rps)             │     │ Response: 8.7 MB/s              │
│ 4xx: 4%  (1.0 rps)             │     │                                 │
│ 5xx: 1%  (0.3 rps)             │     │                                 │
└─────────────────────────────────┘     └─────────────────────────────────┘
```

### Performance Metrics
```
Request Duration (Latency)               Connection States
┌─────────────────────────────────┐     ┌─────────────────────────────────┐
│ 📊 Timeline chart               │     │ 📊 Timeline chart               │
│ p50: 25ms                       │     │ Active:  45                     │
│ p95: 125ms                      │     │ Reading: 12                     │
│ p99: 350ms                      │     │ Writing: 8                      │
│                                 │     │ Waiting: 25                     │
└─────────────────────────────────┘     └─────────────────────────────────┘
```

---

## Alert Examples

### Critical Alerts
```
🔴 NodeDown
   Node worker-2 has been down for more than 5 minutes
   Severity: critical
   
🔴 LonghornVolumeStatusCritical
   Volume pvc-mysql-data is in faulted state
   Severity: critical
   
🔴 CertificateExpiryCritical
   Certificate grafana-tls will expire in less than 2 days
   Severity: critical
```

### Warning Alerts
```
⚠️  NodeHighMemory
   Memory usage is above 85% on worker-1 (current: 87%)
   Severity: warning
   
⚠️  PodCrashLooping
   Pod mysql/mysql-0 has restarted 5 times in the last 15 minutes
   Severity: warning
   
⚠️  LonghornDiskSpaceLow
   Disk nvme on worker-1 has less than 15% free space
   Severity: warning
```

---

## Key Metrics Being Monitored

### Node Health
- ✅ Node status (up/down)
- ✅ CPU usage per node
- ✅ Memory usage per node
- ✅ Disk space per node
- ✅ Network traffic per node

### Pod Health
- ✅ Running pod count
- ✅ Pending/Failed pod count
- ✅ Container restart count
- ✅ Pod resource usage

### Storage (Longhorn)
- ✅ Total capacity & usage
- ✅ Volume health status (healthy/degraded/faulted)
- ✅ Volume size & replica count
- ✅ Node disk usage
- ✅ Volume IOPS and throughput

### Networking (Ingress-Nginx)
- ✅ Request rate (total and per ingress)
- ✅ Error rates (4xx, 5xx)
- ✅ Request latency (p50, p95, p99)
- ✅ Active connections
- ✅ Network bandwidth

### Certificates (cert-manager)
- ✅ Certificate count
- ✅ Certificate expiry time
- ✅ Certificate renewal status
- ✅ Certificate readiness

### Alerts
- ✅ Active alerts count
- ✅ Alert severity levels
- ✅ Alert history

---

## Dashboard Auto-Discovery

All dashboards are automatically loaded into Grafana via ConfigMaps with the label `grafana_dashboard: "1"`.

**No manual import needed!** Flux deploys, Grafana discovers.

## Metric Sources

| Component      | Exporter/Endpoint              | Port  | Scrape Interval |
|---------------|--------------------------------|-------|-----------------|
| Nodes         | node-exporter                  | 9100  | 30s             |
| Pods          | kube-state-metrics             | 8080  | 30s             |
| Longhorn      | longhorn-manager               | 9500  | 30s             |
| Ingress-Nginx | ingress-nginx-controller       | 10254 | 30s             |
| cert-manager  | cert-manager                   | 9402  | 30s             |
| Prometheus    | prometheus-server              | 9090  | N/A             |

## Data Retention

- **Prometheus**: 30 days or 45GB (whichever first)
- **Longhorn**: 50Gi PVC
- **Grafana**: 10Gi PVC for dashboards
- **Alertmanager**: 5Gi PVC

## Next Steps After Deployment

1. **Wait for Flux to sync** (~2-5 minutes)
2. **Check Prometheus targets**: Visit https://prometheus.eduuh.com → Status → Targets
   - Verify: longhorn, ingress-nginx, cert-manager appear and are "UP"
3. **Access Grafana dashboards**: Visit https://grafana.eduuh.com
   - Browse → Search for "Cluster Overview", "Longhorn", "Ingress-Nginx"
4. **Verify alerts**: Visit https://prometheus.eduuh.com → Alerts
   - Should see 16 alert rules defined
5. **Test alerting**: Wait for natural alerts or temporarily adjust thresholds

## Troubleshooting

If dashboards don't appear:
```bash
# Check if ConfigMaps exist
kubectl get configmap -n monitoring | grep dashboard

# Restart Grafana to reload
kubectl rollout restart deployment -n monitoring monitoring-kube-prometheus-stack-grafana
```

If metrics missing:
```bash
# Check ServiceMonitors
kubectl get servicemonitor -n monitoring

# Check Prometheus targets
# Visit Prometheus UI → Status → Targets
```

If alerts not loading:
```bash
# Check PrometheusRule
kubectl get prometheusrule -n monitoring cluster-alerts

# Check Prometheus logs
kubectl logs -n monitoring prometheus-kube-prometheus-stack-prometheus-0
```
