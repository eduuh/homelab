# Pod Security Standards Implementation - Summary

## What Was Implemented

This implementation adds Kubernetes Pod Security Standards (PSS) to enforce security best practices across all namespaces in the homelab cluster.

### Changes Made

#### 1. Infrastructure Namespaces (Enforcing Baseline Policy)

The following infrastructure namespaces now **enforce** the `baseline` security policy:

- `metallb-system` - Load balancer
- `ingress-nginx` - Ingress controller  
- `tailscale` - VPN networking
- `external-dns` - DNS automation
- `monitoring` - Prometheus/Grafana stack
- `cert-manager` - TLS certificate management (new namespace created)
- `it-tools` - Developer tools

**Impact**: These namespaces will block privileged containers and dangerous configurations but allow necessary capabilities like `NET_BIND_SERVICE` and `NET_RAW`.

#### 2. Application Namespaces (Audit Mode)

The following application namespaces are in **audit mode** with the `restricted` policy:

- `glance`, `immich`, `memos`, `nextcloud`, `pihole`, `uptime-kuma`, `vaultwarden`, `n8n`, `stalwart`, `media`, `speedtest-tracker`

**Current state**:
- Enforce: `privileged` (not blocking anything yet)
- Audit: `restricted` (logging violations)
- Warn: `restricted` (showing warnings)

**Impact**: No enforcement yet - workloads continue running, but violations are logged for review.

#### 3. Privileged Namespaces (Unchanged)

These namespaces remain with `privileged` policy (no restrictions):
- `longhorn-system` - Storage system needing block device access
- `backup` - NFS server needing privileged operations
- `flux-system` - GitOps controller (auto-generated, has warn mode only)

#### 4. Documentation & Tools

- **Documentation**: `docs/pod-security-standards.md` - Comprehensive guide
- **Audit Script**: `scripts/audit-pod-security.sh` - Validation tool
- **Migration Guide**: Included in documentation

## Next Steps (Manual Actions Required)

### Step 1: Run the Audit Script

After these changes are deployed, run the audit script to identify any violations:

```bash
# Load kubeconfig
source ./export-kubeconfig.sh

# Run audit
./scripts/audit-pod-security.sh
```

This will show:
- Current namespace configurations
- Pod status in each namespace
- Any PSS violations logged by Kubernetes

### Step 2: Review Violations

Check for warnings in Kubernetes events:

```bash
# View all PSS-related warnings
kubectl get events --all-namespaces | grep -i "podsecurity"

# Check specific namespace
kubectl get events -n <namespace> | grep -i "restricted"
```

### Step 3: Fix Workloads (If Needed)

If the audit reveals violations, workloads need security contexts. Common fixes:

**For containers that must run as non-root:**
```yaml
spec:
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
    seccompProfile:
      type: RuntimeDefault
  containers:
  - name: app
    securityContext:
      allowPrivilegeEscalation: false
      capabilities:
        drop:
          - ALL
```

**For containers with initContainers needing root:**
- Move to a `baseline` namespace, or
- Remove the initContainer and handle permissions differently

### Step 4: Enable Enforcement

Once all violations are fixed, update application namespaces to enforce the policy:

```yaml
# Change from:
pod-security.kubernetes.io/enforce: privileged

# To:
pod-security.kubernetes.io/enforce: restricted
```

Update the files in `cluster/apps/` and commit.

## Expected Impact

### Immediate Impact (After This PR Merges)

1. **Infrastructure namespaces**: Will block insecure pod configurations
2. **Application namespaces**: No immediate impact (audit mode only)
3. **Existing workloads**: Continue running unchanged

### After Enabling Enforcement on Apps

Once enforcement is enabled for application namespaces:

1. **Prevented attacks**:
   - Containers cannot run as root (unless explicitly allowed)
   - Privilege escalation blocked
   - Host namespace access blocked
   - Dangerous capabilities blocked

2. **Compliance**: Meets many security frameworks' requirements

3. **Defense in depth**: Even if a container is compromised, damage is limited

## Troubleshooting

### If a Pod Fails After Enabling Enforcement

1. Check the error message:
   ```bash
   kubectl describe pod <pod-name> -n <namespace>
   ```

2. Look for "violates PodSecurity" in the output

3. Add appropriate security contexts (see Step 3 above)

4. If the workload legitimately needs elevated privileges:
   - Move it to a namespace with `baseline` policy, or
   - Create a new namespace with `baseline` policy for it

### If Infrastructure Services Have Issues

If infrastructure services (Ingress, MetalLB, etc.) have problems:

1. Check if they're running:
   ```bash
   kubectl get pods -n ingress-nginx
   kubectl get pods -n metallb-system
   ```

2. If they fail due to PSS violations:
   - These should work with `baseline` policy
   - Check the Helm chart for security context configuration
   - Temporarily revert to `privileged` if needed while investigating

## Rollback

If needed, rollback by reverting the labels to `privileged` for all namespaces:

```bash
git revert HEAD
git push origin copilot/enforce-pod-security-standards
```

## References

- Full documentation: `docs/pod-security-standards.md`
- Kubernetes PSS docs: https://kubernetes.io/docs/concepts/security/pod-security-standards/
- NSA Kubernetes Hardening Guide: https://media.defense.gov/2022/Aug/29/2003066362/-1/-1/0/CTR_KUBERNETES_HARDENING_GUIDANCE_1.2_20220829.PDF
