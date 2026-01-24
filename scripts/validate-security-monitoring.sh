#!/bin/bash
set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}Security & Network Monitoring Validation${NC}"
echo -e "${BLUE}========================================${NC}"
echo ""

# Check if kubectl is available
if ! command -v kubectl &> /dev/null; then
    echo -e "${RED}Error: kubectl not found. Please install kubectl.${NC}"
    exit 1
fi

# Check if kubeconfig is set
if [ -z "$KUBECONFIG" ]; then
    echo -e "${YELLOW}Warning: KUBECONFIG not set. Trying default...${NC}"
fi

# Function to check pod status
check_pods() {
    local namespace=$1
    local app_name=$2
    
    echo -e "\n${BLUE}Checking ${app_name} pods in ${namespace}...${NC}"
    
    local pod_count=$(kubectl get pods -n "$namespace" --no-headers 2>/dev/null | wc -l)
    
    if [ "$pod_count" -eq 0 ]; then
        echo -e "${RED}✗ No pods found in namespace ${namespace}${NC}"
        return 1
    fi
    
    local ready_pods=$(kubectl get pods -n "$namespace" --no-headers 2>/dev/null | grep -c "Running" || echo "0")
    
    echo -e "  Found ${pod_count} pods, ${ready_pods} running"
    
    kubectl get pods -n "$namespace" --no-headers | while read -r line; do
        local pod_name=$(echo "$line" | awk '{print $1}')
        local status=$(echo "$line" | awk '{print $3}')
        
        if [ "$status" = "Running" ]; then
            echo -e "  ${GREEN}✓${NC} $pod_name - $status"
        else
            echo -e "  ${RED}✗${NC} $pod_name - $status"
        fi
    done
}

# Function to check service
check_service() {
    local namespace=$1
    local service_name=$2
    
    if kubectl get svc -n "$namespace" "$service_name" &> /dev/null; then
        echo -e "${GREEN}✓${NC} Service ${service_name} exists in ${namespace}"
        return 0
    else
        echo -e "${RED}✗${NC} Service ${service_name} not found in ${namespace}"
        return 1
    fi
}

# Function to check ingress
check_ingress() {
    local namespace=$1
    local ingress_name=$2
    local expected_host=$3
    
    if kubectl get ingress -n "$namespace" "$ingress_name" &> /dev/null; then
        local host=$(kubectl get ingress -n "$namespace" "$ingress_name" -o jsonpath='{.spec.rules[0].host}')
        if [ "$host" = "$expected_host" ]; then
            echo -e "${GREEN}✓${NC} Ingress ${ingress_name} configured for ${expected_host}"
            return 0
        else
            echo -e "${YELLOW}!${NC} Ingress ${ingress_name} configured for ${host} (expected ${expected_host})"
            return 1
        fi
    else
        echo -e "${RED}✗${NC} Ingress ${ingress_name} not found in ${namespace}"
        return 1
    fi
}

# Function to check CRD
check_crd() {
    local crd_name=$1
    
    if kubectl get crd "$crd_name" &> /dev/null; then
        echo -e "${GREEN}✓${NC} CRD ${crd_name} installed"
        return 0
    else
        echo -e "${RED}✗${NC} CRD ${crd_name} not installed"
        return 1
    fi
}

# Validation summary
ERRORS=0
WARNINGS=0

echo -e "\n${GREEN}=== Phase 1: Trivy Operator ===${NC}"
if kubectl get namespace trivy-system &> /dev/null; then
    echo -e "${GREEN}✓${NC} Namespace trivy-system exists"
    check_pods "trivy-system" "Trivy Operator" || ((ERRORS++))
    
    # Check for vulnerability reports
    echo -e "\n${BLUE}Checking for vulnerability reports...${NC}"
    local report_count=$(kubectl get vulnerabilityreports -A --no-headers 2>/dev/null | wc -l)
    if [ "$report_count" -gt 0 ]; then
        echo -e "${GREEN}✓${NC} Found ${report_count} vulnerability reports"
    else
        echo -e "${YELLOW}!${NC} No vulnerability reports found yet (scans may still be running)"
        ((WARNINGS++))
    fi
    
    # Check CRDs
    check_crd "vulnerabilityreports.aquasecurity.github.io" || ((ERRORS++))
    check_crd "configauditreports.aquasecurity.github.io" || ((ERRORS++))
else
    echo -e "${RED}✗${NC} Namespace trivy-system not found"
    ((ERRORS++))
fi

echo -e "\n${GREEN}=== Phase 2: Falco ===${NC}"
if kubectl get namespace falco-system &> /dev/null; then
    echo -e "${GREEN}✓${NC} Namespace falco-system exists"
    check_pods "falco-system" "Falco" || ((ERRORS++))
    
    # Check Falco DaemonSet
    echo -e "\n${BLUE}Checking Falco DaemonSet...${NC}"
    if kubectl get daemonset falco -n falco-system &> /dev/null; then
        local desired=$(kubectl get daemonset falco -n falco-system -o jsonpath='{.status.desiredNumberScheduled}')
        local ready=$(kubectl get daemonset falco -n falco-system -o jsonpath='{.status.numberReady}')
        echo -e "  Desired: ${desired}, Ready: ${ready}"
        if [ "$desired" = "$ready" ]; then
            echo -e "${GREEN}✓${NC} Falco DaemonSet fully ready"
        else
            echo -e "${YELLOW}!${NC} Falco DaemonSet not fully ready"
            ((WARNINGS++))
        fi
    else
        echo -e "${RED}✗${NC} Falco DaemonSet not found"
        ((ERRORS++))
    fi
    
    # Check Falcosidekick
    check_service "falco-system" "falcosidekick" || ((ERRORS++))
    
    # Check Falco UI ingress
    check_ingress "falco-system" "falcosidekick-ui" "falco.eduuh.com" || ((WARNINGS++))
else
    echo -e "${RED}✗${NC} Namespace falco-system not found"
    ((ERRORS++))
fi

echo -e "\n${GREEN}=== Phase 3: Cilium ===${NC}"
if kubectl get pods -n kube-system -l app.kubernetes.io/name=cilium &> /dev/null; then
    echo -e "${GREEN}✓${NC} Cilium pods found in kube-system"
    check_pods "kube-system" "Cilium" || ((ERRORS++))
    
    # Check Cilium status
    echo -e "\n${BLUE}Checking Cilium status...${NC}"
    local cilium_pod=$(kubectl get pods -n kube-system -l app.kubernetes.io/name=cilium -o jsonpath='{.items[0].metadata.name}')
    if [ -n "$cilium_pod" ]; then
        echo -e "  Running cilium status in pod ${cilium_pod}..."
        if kubectl exec -n kube-system "$cilium_pod" -- cilium status --brief 2>/dev/null; then
            echo -e "${GREEN}✓${NC} Cilium status check passed"
        else
            echo -e "${YELLOW}!${NC} Cilium status check failed (may need full CNI migration)"
            ((WARNINGS++))
        fi
    fi
    
    # Check Hubble
    echo -e "\n${BLUE}Checking Hubble...${NC}"
    if kubectl get pods -n kube-system -l app.kubernetes.io/name=hubble-relay &> /dev/null; then
        echo -e "${GREEN}✓${NC} Hubble Relay found"
        check_pods "kube-system" "Hubble" || ((WARNINGS++))
        
        # Check Hubble UI
        if kubectl get pods -n kube-system -l app.kubernetes.io/name=hubble-ui &> /dev/null; then
            echo -e "${GREEN}✓${NC} Hubble UI found"
            check_ingress "kube-system" "hubble-ui" "hubble.eduuh.com" || ((WARNINGS++))
        else
            echo -e "${YELLOW}!${NC} Hubble UI not found"
            ((WARNINGS++))
        fi
    else
        echo -e "${YELLOW}!${NC} Hubble Relay not found"
        ((WARNINGS++))
    fi
else
    echo -e "${YELLOW}!${NC} Cilium not found in kube-system (may not be deployed yet)"
    ((WARNINGS++))
fi

echo -e "\n${GREEN}=== Phase 4: Network Policies ===${NC}"
local netpol_count=$(kubectl get networkpolicies -A --no-headers 2>/dev/null | wc -l)
if [ "$netpol_count" -gt 0 ]; then
    echo -e "${GREEN}✓${NC} Found ${netpol_count} network policies"
    kubectl get networkpolicies -A --no-headers | while read -r line; do
        local ns=$(echo "$line" | awk '{print $1}')
        local name=$(echo "$line" | awk '{print $2}')
        echo -e "  • ${ns}/${name}"
    done
else
    echo -e "${YELLOW}!${NC} No network policies found"
    ((WARNINGS++))
fi

echo -e "\n${GREEN}=== Phase 5: Alertmanager ===${NC}"
if kubectl get pods -n monitoring -l app.kubernetes.io/name=alertmanager &> /dev/null; then
    echo -e "${GREEN}✓${NC} Alertmanager pods found"
    check_pods "monitoring" "Alertmanager" || ((ERRORS++))
    
    # Check if custom config is applied
    echo -e "\n${BLUE}Checking Alertmanager configuration...${NC}"
    if kubectl get secret alertmanager-config -n monitoring &> /dev/null; then
        echo -e "${GREEN}✓${NC} Custom Alertmanager config secret found"
    else
        echo -e "${YELLOW}!${NC} Custom Alertmanager config not found (using default)"
        ((WARNINGS++))
    fi
    
    # Check Discord webhooks secret
    if kubectl get secret discord-webhooks -n monitoring &> /dev/null; then
        echo -e "${GREEN}✓${NC} Discord webhooks secret found"
    else
        echo -e "${RED}✗${NC} Discord webhooks secret not found"
        ((ERRORS++))
    fi
    
    # Check Alertmanager ingress
    check_ingress "monitoring" "alertmanager-kube-prometheus-stack-alertmanager" "alertmanager.eduuh.com" || ((WARNINGS++))
else
    echo -e "${RED}✗${NC} Alertmanager not found in monitoring namespace"
    ((ERRORS++))
fi

echo -e "\n${GREEN}=== Phase 6: Prometheus Rules ===${NC}"
local rules_count=$(kubectl get prometheusrules -n monitoring --no-headers 2>/dev/null | wc -l)
if [ "$rules_count" -gt 0 ]; then
    echo -e "${GREEN}✓${NC} Found ${rules_count} PrometheusRule resources"
    
    # Check for our custom rules
    if kubectl get prometheusrule security-alerts -n monitoring &> /dev/null; then
        echo -e "${GREEN}✓${NC} Security alerts PrometheusRule found"
    else
        echo -e "${YELLOW}!${NC} Security alerts PrometheusRule not found"
        ((WARNINGS++))
    fi
    
    if kubectl get prometheusrule network-alerts -n monitoring &> /dev/null; then
        echo -e "${GREEN}✓${NC} Network alerts PrometheusRule found"
    else
        echo -e "${YELLOW}!${NC} Network alerts PrometheusRule not found"
        ((WARNINGS++))
    fi
else
    echo -e "${YELLOW}!${NC} No PrometheusRule resources found"
    ((WARNINGS++))
fi

echo -e "\n${GREEN}=== Phase 7: Ingress-Nginx Monitoring ===${NC}"
if kubectl get pods -n ingress-nginx &> /dev/null; then
    echo -e "${GREEN}✓${NC} Ingress-Nginx pods found"
    check_pods "ingress-nginx" "Ingress-Nginx" || ((ERRORS++))
    
    # Check metrics
    echo -e "\n${BLUE}Checking Ingress-Nginx metrics...${NC}"
    if kubectl get servicemonitor -n ingress-nginx &> /dev/null; then
        local sm_count=$(kubectl get servicemonitor -n ingress-nginx --no-headers | wc -l)
        echo -e "${GREEN}✓${NC} Found ${sm_count} ServiceMonitor(s) for Ingress-Nginx"
    else
        echo -e "${YELLOW}!${NC} No ServiceMonitor found for Ingress-Nginx"
        ((WARNINGS++))
    fi
else
    echo -e "${RED}✗${NC} Ingress-Nginx not found"
    ((ERRORS++))
fi

# Summary
echo -e "\n${BLUE}========================================${NC}"
echo -e "${BLUE}Validation Summary${NC}"
echo -e "${BLUE}========================================${NC}"

if [ $ERRORS -eq 0 ] && [ $WARNINGS -eq 0 ]; then
    echo -e "${GREEN}✓ All checks passed!${NC}"
    echo ""
    echo -e "${GREEN}Security and network monitoring is fully deployed and operational.${NC}"
    exit 0
elif [ $ERRORS -eq 0 ]; then
    echo -e "${YELLOW}⚠ ${WARNINGS} warning(s) found${NC}"
    echo ""
    echo -e "${YELLOW}Some components may not be fully configured or may still be deploying.${NC}"
    echo -e "Review the warnings above and check again in a few minutes."
    exit 0
else
    echo -e "${RED}✗ ${ERRORS} error(s) found${NC}"
    if [ $WARNINGS -gt 0 ]; then
        echo -e "${YELLOW}⚠ ${WARNINGS} warning(s) found${NC}"
    fi
    echo ""
    echo -e "${RED}Critical components are missing or not functioning correctly.${NC}"
    echo -e "Please review the errors above and redeploy missing components."
    exit 1
fi
