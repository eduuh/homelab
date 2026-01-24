# Security Monitoring

This directory contains security monitoring and observability components for the Kubernetes homelab cluster.

## Components

### 1. Trivy Operator

**Purpose**: Continuous vulnerability scanning for container images and Kubernetes resources.

**Features**:
- Scans container images for CVEs (Critical, High, Medium severity)
- Kubernetes configuration auditing
- RBAC assessment
- Compliance reporting
- Prometheus metrics integration

**Access**: Metrics available in Prometheus, alerts in Alertmanager

**Resources**: https://aquasecurity.github.io/trivy-operator/

### 2. Falco + Falcosidekick

**Purpose**: Runtime security monitoring using eBPF for detecting anomalous behavior.

**Features**:
- Detects unauthorized process execution in containers
- Monitors syscall activity for suspicious patterns
- File integrity monitoring
- Network activity monitoring
- Privilege escalation detection

**Architecture**:
```
Falco (eBPF) → Falcosidekick → Discord webhook
                            ↓
                      Falco Web UI
```

**Access**: 
- Web UI: https://falco.eduuh.com
- Alerts: Discord #security channel

**Resources**: 
- https://falco.org/docs/
- https://github.com/falcosecurity/falcosidekick

### 3. Network Policies

**Purpose**: Microsegmentation and network traffic control.

**Baseline Policies**:
- Default deny all ingress (applications must explicitly allow traffic)
- Allow DNS queries to CoreDNS from all pods
- Allow Ingress-Nginx to reach application services
- Allow Prometheus to scrape metrics

**Best Practices**:
- Start with monitoring mode (log violations)
- Gradually enforce policies per namespace
- Test connectivity before enforcing

### 4. Alertmanager Discord Integration

**Purpose**: Route security and infrastructure alerts to Discord channels.

**Configuration**:
- Security alerts → #security (Falco, critical CVEs)
- Network alerts → #network (Cilium, Hubble, Ingress)
- Critical alerts → #alerts-critical (Infrastructure issues)
- Warning alerts → #alerts-warning (Non-critical issues)

**Alert Routing**:
```yaml
route:
  - match: {severity: critical, category: security} → discord-security
  - match: {category: network} → discord-network
  - match: {severity: critical} → discord-alerts-critical
  - match: {severity: warning} → discord-alerts-warning
```

## Setup Instructions

### Prerequisites

1. **Discord Webhooks**: Create webhooks for each channel:
   - Discord Server → Server Settings → Integrations → Webhooks
   - Create webhooks for: #security, #alerts-critical, #alerts-warning, #network

2. **SOPS Age Key**: Ensure you have the Age encryption key loaded:
   ```bash
   export SOPS_AGE_KEY=$(op read "op://Personal/Talos Age Key/notesPlain")
   ```

### Installation Steps

1. **Update Discord webhook URLs**:
   
   Edit the secret files and replace placeholders:
   ```bash
   # Edit discord webhooks
   sops cluster/security/discord-webhooks-secret.yaml
   
   # Replace PLACEHOLDER_*_WEBHOOK_URL with actual webhook URLs
   
   # Edit alertmanager config
   sops cluster/security/alertmanager-config-secret.yaml
   
   # Replace DISCORD_*_WEBHOOK_URL_PLACEHOLDER with actual URLs
   
   # Edit Falcosidekick config
   sops cluster/security/falco.yaml
   
   # Replace DISCORD_SECURITY_WEBHOOK_URL_PLACEHOLDER
   ```

2. **Encrypt secrets**:
   ```bash
   sops --encrypt --in-place cluster/security/discord-webhooks-secret.yaml
   sops --encrypt --in-place cluster/security/alertmanager-config-secret.yaml
   ```

3. **Deploy** (via GitOps):
   ```bash
   git add cluster/security/
   git commit -m "feat: add security monitoring stack"
   git push origin main
   ```

4. **Verify deployment**:
   ```bash
   source ./export-kubeconfig.sh
   
   # Check Trivy Operator
   kubectl get pods -n trivy-system
   kubectl get vulnerabilityreports -A
   
   # Check Falco
   kubectl get pods -n falco-system
   kubectl logs -n falco-system -l app.kubernetes.io/name=falco
   
   # Check Alertmanager
   kubectl get secret -n monitoring alertmanager-config
   ```

## Monitoring & Alerts

### View Trivy Scan Results

```bash
# Get vulnerability reports
kubectl get vulnerabilityreports -A

# Get detailed report for a workload
kubectl get vulnerabilityreport <report-name> -n <namespace> -o yaml

# Check Trivy metrics in Prometheus
kubectl port-forward -n monitoring svc/prometheus-kube-prometheus-stack-prometheus 9090:9090
# Navigate to: http://localhost:9090
# Query: trivy_image_vulnerabilities
```

### View Falco Alerts

```bash
# Check Falco logs
kubectl logs -n falco-system -l app.kubernetes.io/name=falco --tail=100

# Access Falco Web UI
# Navigate to: https://falco.eduuh.com

# Test Falco detection (should trigger alert)
kubectl run test-shell --image=nginx --rm -it -- /bin/bash
```

### Test Discord Alerts

```bash
# Trigger a test alert
kubectl run prometheus-test-alert --image=alpine --rm -it -- sh -c "exit 1"

# Check Alertmanager
kubectl port-forward -n monitoring svc/alertmanager-kube-prometheus-stack-alertmanager 9093:9093
# Navigate to: http://localhost:9093
```

## Network Policies

### Check Network Policy Status

```bash
# List all network policies
kubectl get networkpolicies -A

# Describe a specific policy
kubectl describe networkpolicy default-deny-ingress -n default

# Test connectivity (should fail if policy blocks)
kubectl run test-pod --image=alpine --rm -it -- ping google.com
```

### Add Network Policy for an Application

Example for allowing traffic to a web application:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-web-traffic
  namespace: myapp
spec:
  podSelector:
    matchLabels:
      app: myapp
  policyTypes:
    - Ingress
  ingress:
    # Allow from Ingress controller
    - from:
        - namespaceSelector:
            matchLabels:
              name: ingress-nginx
      ports:
        - protocol: TCP
          port: 8080
    
    # Allow from Prometheus
    - from:
        - namespaceSelector:
            matchLabels:
              name: monitoring
      ports:
        - protocol: TCP
          port: 9090
```

## Troubleshooting

### Trivy Operator Not Scanning

```bash
# Check operator logs
kubectl logs -n trivy-system -l app.kubernetes.io/name=trivy-operator

# Manually trigger scan
kubectl annotate deploy/<deployment-name> -n <namespace> \
  trivy-operator.aquasecurity.github.io/report-ttl="24h"
```

### Falco Not Receiving Events

```bash
# Check Falco status
kubectl exec -n falco-system -it ds/falco -- falco-driver-loader status

# Check eBPF probe
kubectl exec -n falco-system -it ds/falco -- ls -la /sys/kernel/debug/tracing

# Restart Falco
kubectl rollout restart daemonset/falco -n falco-system
```

### Discord Alerts Not Working

```bash
# Check Alertmanager config
kubectl get secret alertmanager-config -n monitoring -o yaml

# Check Falcosidekick logs
kubectl logs -n falco-system -l app.kubernetes.io/name=falcosidekick

# Test webhook manually
curl -X POST "https://discord.com/api/webhooks/YOUR_WEBHOOK" \
  -H "Content-Type: application/json" \
  -d '{"content": "Test message from homelab"}'
```

### Network Policy Blocking Legitimate Traffic

```bash
# Temporarily disable policy
kubectl delete networkpolicy <policy-name> -n <namespace>

# Check pod connectivity
kubectl exec -n <namespace> <pod-name> -- curl -v <target-service>

# Review logs for denied connections
kubectl logs -n <namespace> <pod-name>
```

## Security Best Practices

1. **Regular Scanning**: Trivy runs continuous scans, review findings weekly
2. **Alert Tuning**: Adjust Falco rules to reduce false positives
3. **Network Segmentation**: Gradually roll out network policies per namespace
4. **Encryption**: Always encrypt secrets with SOPS before committing
5. **Monitoring**: Check Discord channels daily for security alerts
6. **Updates**: Keep security tools updated via Renovate bot

## References

- [Trivy Operator Documentation](https://aquasecurity.github.io/trivy-operator/)
- [Falco Rules](https://falco.org/docs/rules/)
- [Kubernetes Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
- [Alertmanager Configuration](https://prometheus.io/docs/alerting/latest/configuration/)
