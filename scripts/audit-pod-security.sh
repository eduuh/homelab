#!/bin/bash
# Test script to validate Pod Security Standards implementation
# This script checks if namespaces have the correct PSS labels applied

echo "=== Pod Security Standards Audit ==="
echo ""

echo "Checking all namespaces for Pod Security Standards labels..."
echo ""

# Expected configurations
declare -A EXPECTED_LEVELS
# Application namespaces in audit mode (will enforce restricted later)
EXPECTED_LEVELS[glance]="audit"
EXPECTED_LEVELS[immich]="audit"
EXPECTED_LEVELS[memos]="audit"
EXPECTED_LEVELS[nextcloud]="audit"
EXPECTED_LEVELS[pihole]="audit"
EXPECTED_LEVELS[uptime-kuma]="audit"
EXPECTED_LEVELS[vaultwarden]="audit"
EXPECTED_LEVELS[n8n]="audit"
EXPECTED_LEVELS[stalwart]="audit"
EXPECTED_LEVELS[media]="audit"
EXPECTED_LEVELS[speedtest-tracker]="audit"

# Baseline namespaces (enforcing)
EXPECTED_LEVELS[metallb-system]="baseline"
EXPECTED_LEVELS[ingress-nginx]="baseline"
EXPECTED_LEVELS[tailscale]="baseline"
EXPECTED_LEVELS[external-dns]="baseline"
EXPECTED_LEVELS[monitoring]="baseline"
EXPECTED_LEVELS[cert-manager]="baseline"
EXPECTED_LEVELS[it-tools]="baseline"

# Privileged namespaces
EXPECTED_LEVELS[longhorn-system]="privileged"
EXPECTED_LEVELS[backup]="privileged"

# Get all namespaces
echo "Namespace Configuration:"
echo "------------------------"

# Query namespaces and format output
get_ns_pss_labels() {
  kubectl get namespaces -o json | jq -r '.items[] | 
    .metadata.name as $name | 
    (.metadata.labels["pod-security.kubernetes.io/enforce"] // "none") as $enforce |
    (.metadata.labels["pod-security.kubernetes.io/audit"] // "none") as $audit |
    (.metadata.labels["pod-security.kubernetes.io/warn"] // "none") as $warn |
    "\($name): enforce=\($enforce), audit=\($audit), warn=\($warn)"'
}

get_ns_pss_labels | while read line; do
  
  ns=$(echo "$line" | cut -d: -f1)
  config=$(echo "$line" | cut -d: -f2-)
  
  if [[ -n "${EXPECTED_LEVELS[$ns]}" ]]; then
    expected="${EXPECTED_LEVELS[$ns]}"
    if [ "$expected" = "audit" ]; then
      # For audit mode, check that audit/warn are restricted but enforce is privileged
      if echo "$config" | grep -q "audit=restricted" && echo "$config" | grep -q "warn=restricted"; then
        echo "✓ $line (audit mode: auditing restricted)"
      else
        echo "✗ $line (expected: audit mode with audit/warn=restricted)"
      fi
    else
      # For baseline/privileged, check enforce mode
      if echo "$config" | grep -q "enforce=$expected"; then
        echo "✓ $line (enforcing: $expected)"
      else
        echo "✗ $line (expected enforce: $expected)"
      fi
    fi
  else
    echo "  $line (not managed)"
  fi
done

echo ""
echo "=== Checking for Pod Security violations ==="
echo ""

# Check for pods that might violate security standards
for ns in "${!EXPECTED_LEVELS[@]}"; do
  level="${EXPECTED_LEVELS[$ns]}"
  echo "Checking namespace: $ns (mode: $level)"
  
  # Get pods in namespace
  pod_count=$(kubectl get pods -n "$ns" 2>/dev/null | grep -v NAME | wc -l)
  if [ "$pod_count" -gt 0 ]; then
    # Check pod statuses
    failed_pods=$(kubectl get pods -n "$ns" \
      --field-selector=status.phase!=Running,status.phase!=Succeeded 2>/dev/null \
      | grep -v NAME || true)
    if [ -n "$failed_pods" ]; then
      echo "  ⚠ Found non-running pods:"
      echo "$failed_pods" | sed 's/^/    /'
    else
      echo "  ✓ All $pod_count pods running"
    fi
  else
    echo "  ℹ No pods found"
  fi
done

echo ""
echo "=== Pod Security Warnings/Violations ==="
echo "Looking for restricted policy violations in audit-mode namespaces..."
kubectl get events --all-namespaces \
  --field-selector reason=FailedCreate \
  -o custom-columns=NAMESPACE:.metadata.namespace,NAME:.metadata.name,REASON:.reason,MESSAGE:.message 2>/dev/null \
  | grep -i "podsecurity" || echo "No PodSecurity-related failures found"

echo ""
echo "=== Audit Complete ==="
echo ""
echo "Next Steps:"
echo "1. Review any warnings or violations above"
echo "2. Fix workloads that violate restricted policy (see docs/pod-security-standards.md)"
echo "3. Once all violations are fixed, update namespaces to enforce restricted policy"

exit 0

