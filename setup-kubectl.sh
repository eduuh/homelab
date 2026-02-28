#!/bin/bash
set -e

if ! command -v sops &>/dev/null; then
    echo "Error: sops is not installed."
    exit 1
fi

AGE_KEY_FILE="${SOPS_AGE_KEY_FILE:-$HOME/.config/sops/age/keys.txt}"

# Fetch age key from 1Password if not already present
if [ -z "${SOPS_AGE_KEY:-}" ] && [ ! -f "$AGE_KEY_FILE" ]; then
    if ! command -v op &>/dev/null; then
        echo "Error: age key not found at $AGE_KEY_FILE and 1Password CLI (op) is not installed."
        echo "Either place the key manually or install op: https://developer.1password.com/docs/cli/"
        exit 1
    fi
    echo "Fetching age key from 1Password..."
    mkdir -p "$(dirname "$AGE_KEY_FILE")"
    op read "op://Personal/Talos Age Key/notesPlain" > "$AGE_KEY_FILE"
    chmod 600 "$AGE_KEY_FILE"
    echo "Age key saved to $AGE_KEY_FILE"
fi

PROVISIONING_KUBECONFIG="./provisioning/kubeconfig"
if [ ! -f "$PROVISIONING_KUBECONFIG" ]; then
    echo "Error: $PROVISIONING_KUBECONFIG not found."
    exit 1
fi

TARGET="${KUBECONFIG:-$HOME/.kube/config}"
mkdir -p "$(dirname "$TARGET")"

if [ -f "$TARGET" ]; then
    cp "$TARGET" "${TARGET}.bak.$(date +%Y%m%d%H%M%S)"
fi

SOPS_AGE_KEY_FILE="$AGE_KEY_FILE" sops -d "$PROVISIONING_KUBECONFIG" > "$TARGET"
chmod 600 "$TARGET"
echo "Kubeconfig installed to $TARGET — kubectl is ready."
