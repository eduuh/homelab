#!/bin/bash
# Test script to validate Pod Security Standards implementation
# This script checks if namespaces have the correct PSS labels applied

echo "=== Pod Security Standards Audit ==="
echo ""

echo "Checking all namespaces for Pod Security Standards labels..."
echo ""

# Expected configurations
declare -A EXPECTED_LEVELS
# Restricted namespaces
EXPECTED_LEVELS[glance]="restricted"
EXPECTED_LEVELS[immich]="restricted"
EXPECTED_LEVELS[memos]="restricted"
EXPECTED_LEVELS[nextcloud]="restricted"
EXPECTED_LEVELS[pihole]="restricted"
EXPECTED_LEVELS[uptime-kuma]="restricted"
EXPECTED_LEVELS[vaultwarden]="restricted"
EXPECTED_LEVELS[n8n]="restricted"
EXPECTED_LEVELS[stalwart]="restricted"
EXPECTED_LEVELS[media]="restricted"
EXPECTED_LEVELS[speedtest-tracker]="restricted"

# Baseline namespaces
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
kubectl get namespaces -o json | jq -r '.items[] | 
  .metadata.name as $name | 
  (.metadata.labels["pod-security.kubernetes.io/enforce"] // "none") as $enforce |
  (.metadata.labels["pod-security.kubernetes.io/audit"] // "none") as $audit |
  (.metadata.labels["pod-security.kubernetes.io/warn"] // "none") as $warn |
  "\($name): enforce=\($enforce), audit=\($audit), warn=\($warn)"' | while read line; do
  
  ns=$(echo "$line" | cut -d: -f1)
  config=$(echo "$line" | cut -d: -f2-)
  
  if [[ -n "${EXPECTED_LEVELS[$ns]}" ]]; then
    expected="${EXPECTED_LEVELS[$ns]}"
    if echo "$config" | grep -q "enforce=$expected"; then
      echo "✓ $line (expected: $expected)"
    else
      echo "✗ $line (expected: $expected)"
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
  echo "Checking namespace: $ns (expected: $level)"
  
  # Get pods in namespace
  pod_count=$(kubectl get pods -n "$ns" 2>/dev/null | grep -v NAME | wc -l)
  if [ "$pod_count" -gt 0 ]; then
    # Check pod statuses
    failed_pods=$(kubectl get pods -n "$ns" --field-selector=status.phase!=Running,status.phase!=Succeeded 2>/dev/null | grep -v NAME || true)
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
echo "=== Recent events related to Pod Security ==="
kubectl get events --all-namespaces --field-selector reason=FailedCreate -o custom-columns=NAMESPACE:.metadata.namespace,NAME:.metadata.name,REASON:.reason,MESSAGE:.message 2>/dev/null | grep -i "podsecurity" || echo "No PodSecurity-related failures found"

echo ""
echo "=== Audit Complete ==="
