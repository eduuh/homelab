#!/bin/bash
set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}Discord Webhook Configuration Setup${NC}"
echo -e "${BLUE}========================================${NC}"
echo ""

# Check if SOPS_AGE_KEY is set
if [ -z "$SOPS_AGE_KEY" ]; then
    echo -e "${YELLOW}Warning: SOPS_AGE_KEY environment variable is not set${NC}"
    echo -e "Please set it with: ${GREEN}export SOPS_AGE_KEY=\$(op read \"op://Personal/Talos Age Key/notesPlain\")${NC}"
    echo -e "Or load from file: ${GREEN}export SOPS_AGE_KEY_FILE=./keys.txt${NC}"
    echo ""
    read -p "Continue anyway? (y/N) " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        exit 1
    fi
fi

# Function to prompt for webhook URL
prompt_webhook() {
    local name=$1
    local default=$2
    local webhook_url=""
    
    echo -e "${YELLOW}Enter Discord webhook URL for ${name}:${NC}"
    echo -e "${BLUE}(Discord: Server Settings → Integrations → Webhooks → New Webhook)${NC}"
    if [ -n "$default" ]; then
        echo -e "${BLUE}Leave empty to keep existing: ${default:0:50}...${NC}"
    fi
    read -p "> " webhook_url
    
    if [ -z "$webhook_url" ] && [ -n "$default" ]; then
        echo "$default"
    else
        echo "$webhook_url"
    fi
}

# Create Discord webhooks secret
echo -e "\n${GREEN}Step 1: Configure Discord Webhooks${NC}"
echo -e "${BLUE}----------------------------------------${NC}"

SECURITY_WEBHOOK=$(prompt_webhook "#security channel" "")
ALERTS_WEBHOOK=$(prompt_webhook "#alerts channel" "")
NETWORK_WEBHOOK=$(prompt_webhook "#network channel" "")

# Validate webhooks
if [ -z "$SECURITY_WEBHOOK" ] || [ -z "$ALERTS_WEBHOOK" ] || [ -z "$NETWORK_WEBHOOK" ]; then
    echo -e "${RED}Error: All webhook URLs are required${NC}"
    exit 1
fi

# Create the secret file
cat > cluster/security/discord-webhooks-secret.yaml <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: discord-webhooks
  namespace: monitoring
type: Opaque
stringData:
  security-webhook: ${SECURITY_WEBHOOK}
  alerts-webhook: ${ALERTS_WEBHOOK}
  network-webhook: ${NETWORK_WEBHOOK}
EOF

echo -e "${GREEN}✓ Created cluster/security/discord-webhooks-secret.yaml${NC}"

# Update Alertmanager config
echo -e "\n${GREEN}Step 2: Configure Alertmanager${NC}"
echo -e "${BLUE}----------------------------------------${NC}"

cat > cluster/security/alertmanager-config-secret.yaml <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: alertmanager-config
  namespace: monitoring
type: Opaque
stringData:
  alertmanager.yaml: |
    global:
      resolve_timeout: 5m
    
    route:
      group_by: ['alertname', 'cluster', 'service']
      group_wait: 30s
      group_interval: 5m
      repeat_interval: 4h
      receiver: 'default'
      routes:
        # Security alerts (Falco, Trivy CVEs)
        - match:
            severity: critical
            category: security
          receiver: 'discord-security'
          continue: true
        
        # Network alerts (Cilium, Hubble)
        - match:
            category: network
          receiver: 'discord-network'
          continue: true
        
        # General alerts (Prometheus, node issues, etc.)
        - match:
            severity: critical
          receiver: 'discord-alerts-critical'
        
        - match:
            severity: warning
          receiver: 'discord-alerts-warning'
    
    receivers:
      - name: 'default'
        # Fallback receiver - no action
        
      - name: 'discord-security'
        webhook_configs:
          - url: '${SECURITY_WEBHOOK}'
            send_resolved: true
            
      - name: 'discord-network'
        webhook_configs:
          - url: '${NETWORK_WEBHOOK}'
            send_resolved: true
            
      - name: 'discord-alerts-critical'
        webhook_configs:
          - url: '${ALERTS_WEBHOOK}'
            send_resolved: true
            
      - name: 'discord-alerts-warning'
        webhook_configs:
          - url: '${ALERTS_WEBHOOK}'
            send_resolved: true
    
    inhibit_rules:
      - source_match:
          severity: 'critical'
        target_match:
          severity: 'warning'
        equal: ['alertname', 'cluster', 'service']
EOF

echo -e "${GREEN}✓ Created cluster/security/alertmanager-config-secret.yaml${NC}"

# Update Falco configuration
echo -e "\n${GREEN}Step 3: Configure Falcosidekick${NC}"
echo -e "${BLUE}----------------------------------------${NC}"

# Backup original file
if [ ! -f cluster/security/falco.yaml.bak ]; then
    cp cluster/security/falco.yaml cluster/security/falco.yaml.bak
fi

# Replace webhook placeholder in Falco config
sed -i.tmp "s|DISCORD_SECURITY_WEBHOOK_URL_PLACEHOLDER|${SECURITY_WEBHOOK}|g" cluster/security/falco.yaml
rm -f cluster/security/falco.yaml.tmp

echo -e "${GREEN}✓ Updated cluster/security/falco.yaml${NC}"

# Encrypt secrets
echo -e "\n${GREEN}Step 4: Encrypt Secrets with SOPS${NC}"
echo -e "${BLUE}----------------------------------------${NC}"

if command -v sops &> /dev/null; then
    echo "Encrypting discord-webhooks-secret.yaml..."
    sops --encrypt --in-place cluster/security/discord-webhooks-secret.yaml
    echo -e "${GREEN}✓ Encrypted discord-webhooks-secret.yaml${NC}"
    
    echo "Encrypting alertmanager-config-secret.yaml..."
    sops --encrypt --in-place cluster/security/alertmanager-config-secret.yaml
    echo -e "${GREEN}✓ Encrypted alertmanager-config-secret.yaml${NC}"
else
    echo -e "${YELLOW}Warning: sops command not found. Please encrypt secrets manually:${NC}"
    echo -e "${BLUE}  sops --encrypt --in-place cluster/security/discord-webhooks-secret.yaml${NC}"
    echo -e "${BLUE}  sops --encrypt --in-place cluster/security/alertmanager-config-secret.yaml${NC}"
fi

# Test webhooks
echo -e "\n${GREEN}Step 5: Test Discord Webhooks${NC}"
echo -e "${BLUE}----------------------------------------${NC}"
read -p "Do you want to test the webhooks? (y/N) " -n 1 -r
echo
if [[ $REPLY =~ ^[Yy]$ ]]; then
    echo "Testing security webhook..."
    curl -X POST "${SECURITY_WEBHOOK}" \
        -H "Content-Type: application/json" \
        -d '{"content": "🧪 **Test Alert** - Security webhook is working! (from setup script)"}' \
        && echo -e "${GREEN}✓ Security webhook test sent${NC}" \
        || echo -e "${RED}✗ Security webhook test failed${NC}"
    
    echo "Testing network webhook..."
    curl -X POST "${NETWORK_WEBHOOK}" \
        -H "Content-Type: application/json" \
        -d '{"content": "🧪 **Test Alert** - Network webhook is working! (from setup script)"}' \
        && echo -e "${GREEN}✓ Network webhook test sent${NC}" \
        || echo -e "${RED}✗ Network webhook test failed${NC}"
    
    echo "Testing alerts webhook..."
    curl -X POST "${ALERTS_WEBHOOK}" \
        -H "Content-Type: application/json" \
        -d '{"content": "🧪 **Test Alert** - Alerts webhook is working! (from setup script)"}' \
        && echo -e "${GREEN}✓ Alerts webhook test sent${NC}" \
        || echo -e "${RED}✗ Alerts webhook test failed${NC}"
fi

# Summary
echo -e "\n${GREEN}========================================${NC}"
echo -e "${GREEN}Configuration Complete!${NC}"
echo -e "${GREEN}========================================${NC}"
echo ""
echo -e "${BLUE}Next steps:${NC}"
echo -e "  1. Review the generated files in cluster/security/"
echo -e "  2. Commit the encrypted secrets:"
echo -e "     ${GREEN}git add cluster/security/${NC}"
echo -e "     ${GREEN}git commit -m \"feat: configure Discord webhooks for alerting\"${NC}"
echo -e "     ${GREEN}git push origin main${NC}"
echo -e "  3. Wait for Flux to sync (1-2 minutes)"
echo -e "  4. Verify deployment:"
echo -e "     ${GREEN}kubectl get pods -n trivy-system${NC}"
echo -e "     ${GREEN}kubectl get pods -n falco-system${NC}"
echo -e "  5. Check Discord channels for test alerts"
echo ""
echo -e "${YELLOW}Note: If you need to update webhooks later:${NC}"
echo -e "  ${GREEN}sops cluster/security/discord-webhooks-secret.yaml${NC}"
echo -e "  ${GREEN}sops cluster/security/alertmanager-config-secret.yaml${NC}"
echo ""
