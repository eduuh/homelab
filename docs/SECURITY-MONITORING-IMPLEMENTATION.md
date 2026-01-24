# Security & Network Monitoring Implementation

This document provides a comprehensive overview of the security and network monitoring implementation for the homelab Kubernetes cluster.

## Overview

This implementation adds comprehensive security monitoring and network observability to the GitOps-managed Kubernetes cluster, fulfilling the requirements outlined in the master plan issue.

## Components Implemented

### 1. Security Monitoring

#### Trivy Operator
- **Purpose**: Continuous vulnerability scanning for container images and Kubernetes resources
- **Features**:
  - CVE scanning for all container images (Critical, High, Medium severity)
  - Kubernetes configuration auditing
  - RBAC assessment
  - Compliance reporting
  - Prometheus metrics integration
- **Namespace**: `trivy-system`
- **Access**: Metrics available in Prometheus/Grafana
- **Deployment**: Helm via Flux

#### Falco
- **Purpose**: Runtime security monitoring using eBPF
- **Features**:
  - Detects unauthorized process execution in containers
  - Monitors syscall activity for suspicious patterns
  - File integrity monitoring
  - Network activity monitoring
  - Privilege escalation detection
- **Driver**: eBPF (no kernel module required)
- **Namespace**: `falco-system`
- **Deployment**: Helm via Flux

#### Falcosidekick
- **Purpose**: Routes Falco alerts to Discord and other outputs
- **Features**:
  - Webhook integration with Discord
  - Web UI for viewing alerts
  - Alert filtering and priority management
- **Web UI**: https://falco.eduuh.com
- **Integration**: Falco → Falcosidekick → Discord #security

#### Network Policies
- **Purpose**: Microsegmentation and traffic control
- **Baseline Policies**:
  - Default deny all ingress (applications must explicitly allow traffic)
  - Allow DNS queries to CoreDNS
  - Allow Ingress-Nginx to reach services
  - Allow Prometheus to scrape metrics
- **Deployment**: Applied via Kustomize

#### Pod Security Standards
- **Status**: Already implemented (see `docs/pod-security-standards.md`)
- **Application namespaces**: Currently in audit mode (restricted policy)
- **Infrastructure namespaces**: Enforcing baseline policy
- **Storage namespaces**: Privileged (required for block device access)

### 2. Alerting Infrastructure

#### Discord Integration
- **Purpose**: Route alerts from all monitoring sources to Discord channels
- **Channels**:
  - `#security`: Falco alerts, critical CVEs
  - `#network`: Cilium/Hubble alerts, network issues
  - `#alerts-critical`: Critical infrastructure alerts
  - `#alerts-warning`: Non-critical warnings
- **Configuration**: Alertmanager with Discord webhook receivers

#### Alertmanager Configuration
- **Features**:
  - Alert routing based on severity and category
  - Alert grouping and deduplication
  - Inhibition rules (critical alerts suppress warnings)
  - Discord webhook integration
- **Alert Flow**:
  ```
  Prometheus → Alertmanager → Discord webhooks
  Trivy → Prometheus → Alertmanager → Discord
  Falco → Falcosidekick → Discord
  Cilium/Hubble → Prometheus → Alertmanager → Discord
  ```

### 3. Network Monitoring

#### Cilium CNI
- **Purpose**: eBPF-based CNI with advanced networking capabilities
- **Features**:
  - High-performance packet processing
  - Native network policies
  - Service mesh capabilities (optional)
  - L3-L7 visibility
  - Bandwidth management
  - kube-proxy replacement
- **Namespace**: `kube-system`
- **Deployment**: Helm via Flux
- **Driver**: eBPF
- **Status**: ⚠️ Requires Talos node reconfiguration (see Migration section)

#### Hubble
- **Purpose**: Network observability for Cilium
- **Features**:
  - Service maps and dependency visualization
  - Network flow logs
  - DNS query monitoring
  - HTTP/TCP/ICMP metrics
  - Real-time network troubleshooting
- **Web UI**: https://hubble.eduuh.com
- **Metrics**: Integrated with Prometheus

#### Ingress-Nginx Enhanced Monitoring
- **Features**:
  - Enhanced metrics collection
  - Request rate monitoring
  - Error rate alerting (5xx errors)
  - Access logs with detailed upstream information
  - Prometheus ServiceMonitor
  - PrometheusRule for alerts
- **Alerts**:
  - High request rate (> 100 req/sec for 5min)
  - High 5xx error rate (> 5 errors/sec for 5min)

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        Security Monitoring                       │
├─────────────────────────────────────────────────────────────────┤
│                                                                   │
│  Trivy Operator ──→ Prometheus ──→ Alertmanager ──→ Discord      │
│                                                      #alerts-*    │
│                                                                   │
│  Falco (eBPF) ──→ Falcosidekick ──→ Discord #security           │
│                         │                                         │
│                         └──→ Falco Web UI                        │
│                                                                   │
│  Network Policies ──→ Enforce microsegmentation                 │
│                                                                   │
│  Pod Security Standards ──→ Already enforced (baseline/audit)   │
│                                                                   │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│                       Network Monitoring                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                   │
│  Cilium (eBPF CNI) ──→ Prometheus ──→ Alertmanager              │
│         │                                  │                     │
│         └──→ Hubble ──→ Hubble UI         └──→ Discord #network │
│                   │                                               │
│                   └──→ Prometheus metrics                        │
│                                                                   │
│  Ingress-Nginx ──→ Enhanced metrics ──→ Prometheus              │
│                                              │                    │
│                                              └──→ Alertmanager   │
│                                                    │              │
│                                                    └──→ Discord   │
└─────────────────────────────────────────────────────────────────┘
```

## Directory Structure

```
cluster/
├── security/                           # NEW
│   ├── README.md                       # Comprehensive security docs
│   ├── kustomization.yaml              # Security components
│   ├── trivy-operator.yaml             # CVE scanning
│   ├── falco.yaml                      # Runtime security + Falcosidekick
│   ├── network-policies-baseline.yaml  # Microsegmentation
│   ├── discord-webhooks-secret.yaml    # Discord webhook URLs (encrypt!)
│   ├── alertmanager-discord-config.yaml # Alert templates
│   └── alertmanager-config-secret.yaml # Alert routing (encrypt!)
│
├── networking/
│   ├── cilium.yaml                     # NEW - eBPF CNI with Hubble
│   ├── ingress-nginx.yaml              # UPDATED - Enhanced monitoring
│   └── kustomization.yaml              # UPDATED - Include cilium.yaml
│
└── apps/
    └── glance-config.yml               # UPDATED - Added security services

docs/
├── CILIUM-MIGRATION.md                 # NEW - CNI migration guide
└── (existing docs)
```

## Setup Instructions

### Prerequisites

1. **Discord Server**: Create Discord server with channels:
   - `#security` - Falco alerts, critical CVEs
   - `#network` - Network monitoring alerts
   - `#alerts-critical` - Critical infrastructure alerts
   - `#alerts-warning` - Warning-level alerts

2. **Discord Webhooks**: Create webhooks for each channel:
   - Server Settings → Integrations → Webhooks
   - Copy webhook URLs for configuration

3. **SOPS Age Key**: Ensure encryption key is loaded:
   ```bash
   export SOPS_AGE_KEY=$(op read "op://Personal/Talos Age Key/notesPlain")
   ```

### Installation Steps

#### Step 1: Configure Discord Webhooks

1. Edit the webhook secret:
   ```bash
   cd /path/to/kube-homelab
   sops cluster/security/discord-webhooks-secret.yaml
   ```

2. Replace placeholders with actual webhook URLs:
   ```yaml
   stringData:
     security-webhook: https://discord.com/api/webhooks/YOUR_SECURITY_WEBHOOK
     alerts-webhook: https://discord.com/api/webhooks/YOUR_ALERTS_WEBHOOK
     network-webhook: https://discord.com/api/webhooks/YOUR_NETWORK_WEBHOOK
   ```

3. Edit Alertmanager config:
   ```bash
   sops cluster/security/alertmanager-config-secret.yaml
   ```

4. Replace all `DISCORD_*_WEBHOOK_URL_PLACEHOLDER` with actual URLs

5. Edit Falco config:
   ```bash
   vim cluster/security/falco.yaml  # (or use sops if you encrypt this file)
   ```

6. Replace `DISCORD_SECURITY_WEBHOOK_URL_PLACEHOLDER` with actual webhook URL

7. Encrypt secrets:
   ```bash
   sops --encrypt --in-place cluster/security/discord-webhooks-secret.yaml
   sops --encrypt --in-place cluster/security/alertmanager-config-secret.yaml
   ```

#### Step 2: Deploy Security Monitoring (GitOps)

```bash
# Add and commit changes
git add cluster/security/
git add cluster/apps/glance-config.yml
git add docs/CILIUM-MIGRATION.md
git commit -m "feat: implement security monitoring stack"
git push origin main

# Flux will automatically deploy within 1-2 minutes
# Monitor deployment
source ./export-kubeconfig.sh
watch kubectl get pods -n trivy-system
watch kubectl get pods -n falco-system
```

#### Step 3: Verify Security Components

```bash
# Check Trivy Operator
kubectl get pods -n trivy-system
kubectl get vulnerabilityreports -A

# Check Falco
kubectl get pods -n falco-system
kubectl logs -n falco-system -l app.kubernetes.io/name=falco --tail=50

# Check Falcosidekick
kubectl logs -n falco-system -l app.kubernetes.io/name=falcosidekick --tail=50

# Access Falco UI
# Navigate to: https://falco.eduuh.com
```

#### Step 4: Deploy Cilium (Network Monitoring)

⚠️ **IMPORTANT**: Cilium deployment requires Talos node reconfiguration. This is a **breaking change** that will cause temporary network disruption.

**Recommended approach**: Deploy Cilium first without node reconfiguration to test functionality, then reconfigure nodes during maintenance window.

```bash
# Deploy Cilium (will run alongside existing CNI initially)
git add cluster/networking/cilium.yaml
git add cluster/networking/kustomization.yaml
git commit -m "feat: add Cilium CNI with Hubble observability"
git push origin main

# Wait for deployment
kubectl get pods -n kube-system -l app.kubernetes.io/name=cilium

# Check Cilium status
kubectl -n kube-system exec -it ds/cilium -- cilium status

# Access Hubble UI
# Navigate to: https://hubble.eduuh.com
```

**For full CNI migration**, follow the detailed instructions in `docs/CILIUM-MIGRATION.md`. This requires:
1. Updating Talos configuration to skip CNI installation
2. Applying configuration to all nodes
3. Rebooting nodes
4. Verifying network connectivity

#### Step 5: Verify Alerting

```bash
# Check Alertmanager configuration
kubectl get secret alertmanager-config -n monitoring

# Port-forward to Alertmanager
kubectl port-forward -n monitoring svc/alertmanager-operated 9093:9093

# Navigate to: http://localhost:9093
# Verify receivers are configured

# Test Discord webhook manually
curl -X POST "YOUR_DISCORD_WEBHOOK_URL" \
  -H "Content-Type: application/json" \
  -d '{"content": "🧪 Test alert from Kubernetes homelab"}'
```

#### Step 6: Test Security Monitoring

```bash
# Trigger Falco alert (should detect shell in container)
kubectl run test-shell --image=nginx --rm -it -- /bin/bash
# Type: ls
# Type: exit

# Check Discord #security channel for alert
# Check Falco UI for event

# Trigger Trivy scan
kubectl create deployment test-vuln --image=nginx:1.14.0
# Wait a few minutes for scan
kubectl get vulnerabilityreport -n default

# Check Prometheus for Trivy metrics
# Query: trivy_image_vulnerabilities
```

## Monitoring & Maintenance

### Daily Tasks

1. **Check Discord channels**: Review alerts in #security, #network, #alerts-*
2. **Review Falco UI**: https://falco.eduuh.com - Look for anomalies
3. **Check Hubble UI**: https://hubble.eduuh.com - Monitor network flows

### Weekly Tasks

1. **Review Trivy scan results**:
   ```bash
   kubectl get vulnerabilityreports -A
   ```

2. **Update vulnerable images**: Work through critical and high severity CVEs

3. **Review Grafana dashboards**: Check security and network metrics

4. **Tune Falco rules**: Adjust rules to reduce false positives

### Monthly Tasks

1. **Update security tools**: Let Renovate bot update Helm chart versions
2. **Review network policies**: Ensure policies align with current architecture
3. **Audit access**: Review who has access to security dashboards
4. **Test disaster recovery**: Ensure backups and restore procedures work

## Troubleshooting

See `cluster/security/README.md` for detailed troubleshooting guides.

Common issues:
- **Discord alerts not working**: Check webhook URLs, verify Alertmanager config
- **Trivy not scanning**: Check operator logs, ensure RBAC is correct
- **Falco not detecting events**: Verify eBPF probe is loaded
- **Cilium connectivity issues**: See `docs/CILIUM-MIGRATION.md`

## Security Considerations

1. **Secrets encryption**: All secrets MUST be encrypted with SOPS before committing
2. **Network policies**: Start with audit mode, gradually enforce per namespace
3. **Alert fatigue**: Tune alert thresholds to reduce false positives
4. **Access control**: Limit access to security dashboards
5. **Updates**: Keep security tools updated via Renovate

## Next Steps

1. **Complete Cilium migration**: Follow `docs/CILIUM-MIGRATION.md` for full CNI replacement
2. **Enforce network policies**: Gradually enable enforcement per namespace
3. **Tune Falco rules**: Customize rules for homelab workloads
4. **Add custom alerts**: Create application-specific security alerts
5. **Enable Pod Security Standards enforcement**: Move from audit to enforce mode

## Resources

- [Trivy Operator Documentation](https://aquasecurity.github.io/trivy-operator/)
- [Falco Documentation](https://falco.org/docs/)
- [Cilium Documentation](https://docs.cilium.io/)
- [Hubble Observability](https://docs.cilium.io/en/stable/observability/hubble/)
- [Kubernetes Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
- [Alertmanager Configuration](https://prometheus.io/docs/alerting/latest/configuration/)
