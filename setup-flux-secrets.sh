#!/bin/bash

# Check if sops is installed
if ! command -v sops &> /dev/null; then
    echo "Error: sops is not installed."
    exit 1
fi

# Unset SOPS_AGE_KEY_FILE if the file doesn't exist to avoid sops errors
if [ -n "$SOPS_AGE_KEY_FILE" ] && [ ! -f "$SOPS_AGE_KEY_FILE" ]; then
    unset SOPS_AGE_KEY_FILE
fi

# Try to get key from 1Password if not set
if [ -z "$SOPS_AGE_KEY" ] && [ -z "$SOPS_AGE_KEY_FILE" ]; then
    if command -v op &> /dev/null; then
        echo "Attempting to retrieve key from 1Password..."
        export SOPS_AGE_KEY=$(op read "op://Personal/Talos Age Key/notesPlain")
    fi
fi

# Check if SOPS keys are available
if [ -z "$SOPS_AGE_KEY" ] && [ -z "$SOPS_AGE_KEY_FILE" ]; then
    echo "Error: SOPS_AGE_KEY or SOPS_AGE_KEY_FILE is not set."
    echo "Please set up your keys first (see docs/security.md)."
    exit 1
fi

# Determine the key content
if [ -n "$SOPS_AGE_KEY" ]; then
    KEY_CONTENT="$SOPS_AGE_KEY"
else
    KEY_CONTENT=$(cat "$SOPS_AGE_KEY_FILE")
fi

echo "Creating sops-age secret in flux-system namespace..."

# Ensure namespace exists
kubectl create namespace flux-system --dry-run=client -o yaml | kubectl apply -f -

# Create the secret
kubectl create secret generic sops-age \
    --namespace=flux-system \
    --from-literal=age.agekey="$KEY_CONTENT" \
    --dry-run=client -o yaml | kubectl apply -f -

echo "Secret sops-age created successfully."
