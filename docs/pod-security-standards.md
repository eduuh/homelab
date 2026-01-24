# Pod Security Standards Implementation

This document describes the Pod Security Standards (PSS) implementation for the Kubernetes homelab cluster.

## Overview

Pod Security Standards are Kubernetes built-in policies that enforce security best practices at the namespace level. They prevent common misconfigurations like running containers as root, using privileged mode, or accessing host namespaces.

## Current Implementation Status

### Phase 1: Audit Mode (Current Phase)

Application namespaces are currently in **audit mode** - they do not enforce restrictions but log violations:

- `glance`, `immich`, `memos`, `nextcloud`, `pihole`, `uptime-kuma`, `vaultwarden`, `n8n`, `stalwart`, `media`, `speedtest-tracker`
  - **Enforce**: `privileged` (no blocking)
  - **Audit**: `restricted` (log violations)
  - **Warn**: `restricted` (warn on violations)

This allows us to identify which workloads need security context adjustments before enforcing the policy.

### Phase 2: Infrastructure Enforcement (Active)

Infrastructure namespaces already enforce **baseline** policy:

- `metallb-system` - Load balancer (needs NET_RAW capability)
- `ingress-nginx` - Ingress controller (needs NET_BIND_SERVICE)
- `tailscale` - VPN networking (needs TUN/TAP device access)
- `external-dns` - DNS automation (needs cluster resource access)
- `monitoring` - Prometheus/Grafana (needs to scrape cluster metrics)
- `cert-manager` - TLS certificate management (needs cluster-wide access)
- `it-tools` - Developer tools (has initContainer needing brief root access)

### Phase 3: Full Enforcement (To Be Implemented)

Once all workloads are verified and fixed, application namespaces will enforce **restricted** policy.

## Implementation Summary

### Restricted (Most Secure) - Target for Application Namespaces

The **restricted** policy will be enforced on application namespaces after fixing any violations:

- `glance` - Dashboard application
- `immich` - Photo management
- `memos` - Note taking
- `nextcloud` - File sharing
- `pihole` - DNS filtering
- `uptime-kuma` - Uptime monitoring
- `vaultwarden` - Password manager
- `n8n` - Workflow automation
- `stalwart` - Email server
- `media` - Media server stack
- `speedtest-tracker` - Network speed testing

**Status**: Currently in audit/warn mode. Enforcement will be enabled after workloads are verified compliant.

**Restricted policy requirements:**
- Containers must run as non-root user
- Cannot use privilege escalation
- Cannot add dangerous capabilities
- Must drop ALL capabilities by default
- Must use seccomp profile (RuntimeDefault or Localhost)
- Cannot mount hostPath volumes
- Cannot access host namespaces (network, PID, IPC)

### Baseline (Moderate Security) - Applied to Infrastructure Namespaces

The following infrastructure namespaces enforce the **baseline** policy, which allows minimal privilege elevation needed for system operations:

- `metallb-system` - Load balancer (needs NET_RAW capability)
- `ingress-nginx` - Ingress controller (needs NET_BIND_SERVICE)
- `tailscale` - VPN networking (needs TUN/TAP device access)
- `external-dns` - DNS automation (needs cluster resource access)
- `monitoring` - Prometheus/Grafana (needs to scrape cluster metrics)
- `cert-manager` - TLS certificate management (needs cluster-wide access)
- `it-tools` - Developer tools (has initContainer needing brief root access)

**Baseline policy characteristics:**
- Prevents most dangerous configurations
- Allows some capabilities like NET_BIND_SERVICE, NET_RAW
- Allows running as any user (including root if needed)
- Still blocks privileged containers, host namespaces

### Privileged (No Restrictions) - Applied to Storage/System Namespaces

The following namespaces use **privileged** policy due to requiring low-level system access:

- `longhorn-system` - Distributed block storage (needs block device access)
- `backup` - NFS server (needs privileged operations for file sharing)
- `flux-system` - GitOps controller (auto-generated, uses restricted warn mode)

**Privileged policy:**
- No restrictions applied
- Should be used sparingly and only when absolutely necessary

## Migration Path to Full Enforcement

### Step 1: Identify Violations (Current)

With audit/warn mode enabled, check for policy violations:

```bash
# Run the audit script
./scripts/audit-pod-security.sh

# Check Kubernetes events for warnings
kubectl get events --all-namespaces | grep -i "podsecurity"

# Check specific namespace
kubectl get events -n <namespace> --field-selector reason=FailedCreate
```

### Step 2: Fix Workloads

For each workload that violates the restricted policy, add appropriate security contexts. See the "Troubleshooting" section below for common fixes.

### Step 3: Enable Enforcement

Once all workloads are compliant, update the namespace labels to enforce the policy:

```yaml
labels:
  pod-security.kubernetes.io/enforce: restricted  # Enable enforcement
  pod-security.kubernetes.io/audit: restricted
  pod-security.kubernetes.io/warn: restricted
```

## Verification

### Check Pod Security Labels on Namespaces

```bash
# View all namespaces with their Pod Security Standards
kubectl get namespaces -o custom-columns=\
NAME:.metadata.name,\
ENFORCE:.metadata.labels.pod-security\\.kubernetes\\.io/enforce,\
AUDIT:.metadata.labels.pod-security\\.kubernetes\\.io/audit,\
WARN:.metadata.labels.pod-security\\.kubernetes\\.io/warn
```

### Test a Namespace Policy

To verify a namespace is enforcing policies correctly, try creating an insecure pod:

```bash
# This should be blocked in a restricted namespace
kubectl run test-privileged --image=nginx --privileged=true -n nextcloud
# Expected: Error from server (Forbidden): pods "test-privileged" is forbidden: 
#           violates PodSecurity "restricted:latest": privileged
```

### Monitor Policy Violations

Check for pods that might be violating the policy (in audit/warn mode):

```bash
# Check audit logs for policy violations
kubectl get events -n <namespace> --field-selector reason=FailedCreate

# Check pod status for security context issues
kubectl get pods -n <namespace> -o wide
```

## Troubleshooting

### Pod Fails to Start After Applying Restricted Policy

If a pod fails to start with a PodSecurity error:

1. **Check the error message:**
   ```bash
   kubectl describe pod <pod-name> -n <namespace>
   ```

2. **Common fixes for restricted policy violations:**

   - **Running as root:** Add to pod spec:
     ```yaml
     securityContext:
       runAsNonRoot: true
       runAsUser: 1000
       runAsGroup: 1000
       fsGroup: 1000
     ```

   - **Missing seccomp profile:** Add to pod spec:
     ```yaml
     securityContext:
       seccompProfile:
         type: RuntimeDefault
     ```

   - **Missing capability drops:** Add to container spec:
     ```yaml
     securityContext:
       allowPrivilegeEscalation: false
       capabilities:
         drop:
           - ALL
     ```

3. **If the workload legitimately needs elevated privileges:**
   - Move it to a namespace with `baseline` policy
   - Or create a new namespace with `baseline` policy

### Helm Charts Not Compliant

Some Helm charts may not be compliant with restricted policies by default. Options:

1. **Check if the chart has security-related values:** Many charts support `podSecurityContext` and `securityContext` values
2. **Set appropriate values in the HelmRelease:**
   ```yaml
   values:
     podSecurityContext:
       runAsNonRoot: true
       runAsUser: 1000
       fsGroup: 1000
     securityContext:
       allowPrivilegeEscalation: false
       capabilities:
         drop:
           - ALL
   ```
3. **Use baseline instead of restricted** if the chart fundamentally requires elevated privileges

## Gradual Rollout (Audit Mode)

If you want to test policies without enforcing them, you can use audit/warn modes:

```yaml
labels:
  pod-security.kubernetes.io/enforce: privileged    # No enforcement
  pod-security.kubernetes.io/audit: restricted      # Log violations
  pod-security.kubernetes.io/warn: restricted       # Warn on violations
```

This allows you to see what would be blocked without actually blocking it.

## Security Benefits

Implementing Pod Security Standards provides:

1. **Defense in depth** - Even if a container is compromised, it cannot escalate privileges
2. **Reduced attack surface** - Containers cannot access host resources or namespaces
3. **Compliance** - Meets many security compliance requirements
4. **Best practices** - Enforces Kubernetes security best practices automatically

## References

- [Kubernetes Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
- [Pod Security Admission](https://kubernetes.io/docs/concepts/security/pod-security-admission/)
- [NSA/CISA Kubernetes Hardening Guide](https://media.defense.gov/2022/Aug/29/2003066362/-1/-1/0/CTR_KUBERNETES_HARDENING_GUIDANCE_1.2_20220829.PDF)
