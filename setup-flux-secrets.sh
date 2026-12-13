#!/bin/bash

# Check if sops is installed
if ! command -v sops &> /dev/null; then
    echo "Error: sops is not installed."
    exit 1
fi

# shellcheck source=scripts/homelab-env.sh
source "$(dirname "$0")/scripts/homelab-env.sh" || exit 1
KEY_CONTENT=$(cat "$SOPS_AGE_KEY_FILE")

echo "Creating sops-age secret in flux-system namespace..."

# Ensure namespace exists
kubectl create namespace flux-system --dry-run=client -o yaml | kubectl apply -f -

# Create the secret
kubectl create secret generic sops-age \
    --namespace=flux-system \
    --from-literal=age.agekey="$KEY_CONTENT" \
    --dry-run=client -o yaml | kubectl apply -f -

echo "Secret sops-age created successfully."
