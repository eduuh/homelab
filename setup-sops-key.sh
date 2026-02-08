#!/bin/bash

# One-time setup: pull the SOPS age key from 1Password and store it
# in the standard location that sops checks automatically.

set -euo pipefail

SOPS_AGE_KEY_DIR="${HOME}/.config/sops/age"
SOPS_AGE_KEY_FILE="${SOPS_AGE_KEY_DIR}/keys.txt"

if [ -f "$SOPS_AGE_KEY_FILE" ]; then
    echo "Age key already exists at $SOPS_AGE_KEY_FILE"
    echo "Delete it first if you want to re-fetch from 1Password."
    exit 0
fi

if ! command -v op &> /dev/null; then
    echo "Error: 1Password CLI (op) is not installed."
    echo "Install it from https://developer.1password.com/docs/cli/"
    echo ""
    echo "Alternatively, manually place your age key at:"
    echo "  $SOPS_AGE_KEY_FILE"
    exit 1
fi

echo "Retrieving age key from 1Password..."
AGE_KEY=$(op read "op://Personal/Talos Age Key/notesPlain")

if [ -z "$AGE_KEY" ]; then
    echo "Error: Failed to retrieve key from 1Password."
    exit 1
fi

mkdir -p "$SOPS_AGE_KEY_DIR"
echo "$AGE_KEY" > "$SOPS_AGE_KEY_FILE"
chmod 600 "$SOPS_AGE_KEY_FILE"

echo "Age key saved to $SOPS_AGE_KEY_FILE"
echo "You can now run: source ./export-kubeconfig.sh"
