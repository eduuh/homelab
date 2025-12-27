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

PROVISIONING_KUBECONFIG="./provisioning/kubeconfig"

if [ ! -f "$PROVISIONING_KUBECONFIG" ]; then
    echo "Error: $PROVISIONING_KUBECONFIG not found."
    exit 1
fi

TARGET_DIR="$HOME/.kube"
TARGET_FILE="$TARGET_DIR/config"

# Create .kube directory if it doesn't exist
mkdir -p "$TARGET_DIR"

# Backup existing config if it exists
if [ -f "$TARGET_FILE" ]; then
    BACKUP_FILE="${TARGET_FILE}.bak.$(date +%Y%m%d%H%M%S)"
    echo "Backing up existing kubeconfig to $BACKUP_FILE"
    cp "$TARGET_FILE" "$BACKUP_FILE"
fi

echo "Decrypting kubeconfig to $TARGET_FILE..."
if sops -d "$PROVISIONING_KUBECONFIG" > "$TARGET_FILE"; then
    chmod 600 "$TARGET_FILE"
    echo "Success! Kubeconfig has been installed to $TARGET_FILE"
    echo "You can now run kubectl commands without sourcing the export script."
else
    echo "Error: Failed to decrypt kubeconfig."
    exit 1
fi
