# Cluster Monitoring Setup

## Overview

This document describes the comprehensive monitoring setup for the Kubernetes cluster, including metrics collection, dashboards, and alerting.

## Components

### Metrics Collection

#### 1. Longhorn Storage Metrics
- **ServiceMonitor**: `cluster/monitoring/longhorn-servicemonitor.yaml`
- **Scrape Interval**: 30 seconds
- **Metrics Port**: `manager` port on longhorn-manager pods
- **Namespace**: longhorn-system

#### 2. Ingress-Nginx Metrics
- **Configuration**: Enabled in `cluster/networking/ingress-nginx.yaml`
- **ServiceMonitor**: Auto-created by Helm chart
- **Metrics**: Request rates, error rates, latency, connections, bandwidth

#### 3. cert-manager Metrics
- **Configuration**: Enabled in `cluster/cert-manager/cert-manager.yaml`
- **ServiceMonitor**: Auto-created by Helm chart
- **Metrics**: Certificate expiry, renewal status, readiness

### Grafana Dashboards

#### 1. Cluster Overview (Single Pane of Glass)
- **File**: `cluster/monitoring/cluster-overview-dashboard.yaml`
- **UID**: `cluster-overview`
- **Purpose**: High-level view of entire cluster health
- **Sections**:
  - Cluster Status (nodes, pods, volumes, certificates, alerts)
  - Compute Resources (CPU and memory by node)
  - Storage (Longhorn usage and capacity)
  - Network (traffic and ingress requests)
  - Recent Alerts

#### 2. Longhorn Storage Dashboard
- **File**: `cluster/monitoring/longhorn-dashboard.yaml`
- **UID**: `longhorn-dashboard`
- **Purpose**: Detailed storage monitoring
- **Sections**:
  - Cluster Storage Overview (capacity, usage, availability)
  - Volumes (count, health status, size, replicas)
  - Nodes & Disks (node status, disk usage per node)

#### 3. Ingress-Nginx Dashboard
- **File**: `cluster/monitoring/ingress-nginx-dashboard.yaml`
- **UID**: `ingress-nginx-dashboard`
- **Purpose**: Ingress controller and traffic monitoring
- **Sections**:
  - Controller Status (uptime, instances, request rate)
  - Traffic (requests by status code, network I/O)
  - Performance (request duration, connection states)
  - Ingresses (request rates per ingress)

#### 4. Solar and Battery
- **File**: `cluster/monitoring/solar-dashboard.yaml`
- **UID**: `solar-dashboard`
- **Purpose**: Battery, solar, grid and house load, from the inverter bridge over MQTT, on Solar Assistant's topics (`solar-mqtt-exporter.yaml`)
- **Data source**: `solar-history`, not Prometheus, so it reaches back further than 30 days
- **Not in it**: settings and modes that are text, such as output source priority. mqtt-exporter 1.13.1 drops mixed-case text even with `STATE_VALUES`

### Solar page

`https://sun.eduuh.com` (`cluster/monitoring/solar-view.yaml`): the same readings as a page in the style of Solar Assistant, read from `solar-history`. It has no login yet. It leaves out hours in which Solar Assistant was stuck repeating one value, which Grafana still shows. Three things on its Now tab are worked out, not read: the solar forecast is Solar Assistant's scaled by what the panels really made against it over 14 days (about a third), "the inverter is putting the grid first" is read off the power flows because the exporter drops text readings such as the inverter's mode, and money saved uses `KES_PER_KWH` at the top of the page's script. The time the battery got full is the first moment of the day at `FULL` (97%) or more after an hour below it. It is left out from 11 September to 29 November 2026, when the readings were stored with a clock about 12 hours wrong (`WRONG_CLOCK`); every other time of day in that stretch, in Grafana too, is wrong as well.

### Alerting Rules

**File**: `cluster/monitoring/cluster-alerts.yaml`

#### Node Alerts
- **NodeDown**: Node has been down for >5 minutes (critical)
- **NodeHighCPU**: CPU usage >80% for >10 minutes (warning)
- **NodeHighMemory**: Memory usage >85% for >10 minutes (warning)
- **NodeDiskSpaceLow**: Root disk <15% free for >5 minutes (warning)
- **NodeDiskSpaceCritical**: Root disk <5% free for >5 minutes (critical)

#### Pod Alerts
- **PodCrashLooping**: Pod has restarted in last 15 minutes for >5 minutes (warning)
- **PodNotReady**: Pod not in Running/Succeeded state for >15 minutes (warning)

#### Certificate Alerts
- **CertificateExpiringSoon**: Certificate expires in <7 days (warning)
- **CertificateExpiryCritical**: Certificate expires in <2 days (critical)
- **CertificateRenewalFailed**: Certificate not ready/failed renewal (critical)

#### Longhorn Storage Alerts
- **LonghornVolumeStatusCritical**: Volume in faulted state for >5 minutes (critical)
- **LonghornVolumeStatusWarning**: Volume degraded for >5 minutes (warning)
- **LonghornNodeDown**: Longhorn node down for >5 minutes (critical)
- **LonghornDiskSpaceLow**: Longhorn disk <15% free for >5 minutes (warning)

#### Ingress Alerts
- **NginxIngressHighErrorRate**: >5% 5xx error rate for >5 minutes (warning)
- **NginxIngressDown**: Controller down for >5 minutes (critical)
- **ForgeMcpUnreachable**: the Forge MCP tunnel or forge-api has no available replica for >5 minutes (critical)

## Accessing Dashboards

All dashboards are automatically loaded into Grafana via the sidecar mechanism:

1. **Grafana URL**: https://grafana.eduuh.com
2. **Dashboards Location**: Grafana UI → Dashboards → Browse
3. **Dashboard Tags**:
   - `cluster, overview` - Cluster Overview
   - `longhorn, storage` - Longhorn Storage
   - `ingress, nginx, networking` - Ingress-Nginx
   - `opnsense, firewall, network` - OPNsense (existing)
   - `solar, battery, power` - Solar and Battery

## Accessing Alerts

1. **Alertmanager URL**: https://alertmanager.eduuh.com
2. **Prometheus Rules**: View in Prometheus UI → Status → Rules
3. **Firing Alerts**: Visible in:
   - Alertmanager web UI
   - Prometheus UI → Alerts
   - Cluster Overview dashboard (Recent Alerts section)

## Maintenance

### Adding New Dashboards

1. Create a ConfigMap with label `grafana_dashboard: "1"`
2. Add dashboard JSON in the `data` section
3. Add to `cluster/monitoring/kustomization.yaml`
4. Commit and push - Flux will auto-deploy

### Adding New Alerts

1. Edit `cluster/monitoring/cluster-alerts.yaml`
2. Add rules under appropriate group or create new group
3. Commit and push - Flux will auto-deploy
4. Verify in Prometheus UI → Status → Rules

### Troubleshooting

#### Metrics Not Appearing
- Check ServiceMonitor exists: `kubectl get servicemonitor -n monitoring`
- Verify Prometheus targets: Prometheus UI → Status → Targets
- Check pod labels match ServiceMonitor selector

#### Dashboard Not Loading
- Verify ConfigMap exists: `kubectl get configmap -n monitoring`
- Check ConfigMap has label `grafana_dashboard: "1"`
- Restart Grafana if needed: `kubectl rollout restart deployment -n monitoring monitoring-kube-prometheus-stack-grafana`

#### Alerts Not Firing
- Verify PrometheusRule exists: `kubectl get prometheusrule -n monitoring`
- Check Prometheus logs for rule evaluation errors
- Verify alert expression returns data in Prometheus UI → Graph

## Metrics Retention

- **Prometheus Retention**: 30 days / 45GB (whichever comes first)
- **Prometheus Storage**: Longhorn PVC, 50Gi
- **Solar readings**: kept forever. `solar-history.yaml` (VictoriaMetrics, Longhorn PVC, 5Gi) scrapes `solar-mqtt-exporter` and the battery reader (`10.10.0.205:9106`, `battery_pack_*`) itself, so the solar page does not need Prometheus. `network/solar_backfill.py` loads what Solar Assistant recorded before that, since 2026-07-08
- **Alertmanager Storage**: Longhorn PVC, 5Gi
- **Grafana Storage**: Longhorn PVC, 10Gi
