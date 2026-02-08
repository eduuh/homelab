#!/bin/zsh

# Cache directory for decrypted kubeconfig
KUBE_CACHE_DIR="${HOME}/.cache/kube-homelab"
KUBECONFIG_CACHE="${KUBE_CACHE_DIR}/kubeconfig"
CACHE_MAX_AGE=86400  # 24 hours in seconds

SOPS_AGE_KEY_DEFAULT="${HOME}/.config/sops/age/keys.txt"

# Create cache directory with secure permissions
mkdir -p "$KUBE_CACHE_DIR"
chmod 700 "$KUBE_CACHE_DIR"

# Check if sops is installed
if ! command -v sops &> /dev/null; then
    echo "Error: sops is not installed."
    return 1
fi

# Check that an age key is available (env var or standard file location)
if [ -z "$SOPS_AGE_KEY" ] && [ -z "$SOPS_AGE_KEY_FILE" ]; then
    if [ -f "$SOPS_AGE_KEY_DEFAULT" ]; then
        export SOPS_AGE_KEY_FILE="$SOPS_AGE_KEY_DEFAULT"
    else
        echo "Error: No SOPS age key found."
        echo ""
        echo "Run ./setup-sops-key.sh to pull the key from 1Password, or manually place it at:"
        echo "  $SOPS_AGE_KEY_DEFAULT"
        return 1
    fi
fi

# Function to check if cache file is valid (exists and not too old)
cache_valid() {
    local file="$1"
    local max_age="$2"
    if [ ! -f "$file" ]; then
        return 1
    fi
    local file_mtime
    file_mtime=$(stat -f %m "$file" 2>/dev/null) || file_mtime=$(stat -c %Y "$file" 2>/dev/null)
    if [ -z "$file_mtime" ]; then
        return 1
    fi
    local current_time=$(date +%s)
    local file_age=$((current_time - file_mtime))
    [ "$file_age" -lt "$max_age" ]
}

# Check if encrypted kubeconfig exists
if [ ! -f "$(pwd)/provisioning/kubeconfig" ]; then
    echo "Error: $(pwd)/provisioning/kubeconfig not found."
    return 1
fi

# Use cached kubeconfig if valid, otherwise decrypt
if cache_valid "$KUBECONFIG_CACHE" "$CACHE_MAX_AGE"; then
    export KUBECONFIG="$KUBECONFIG_CACHE"
    echo "Using cached kubeconfig: $KUBECONFIG"
else
    echo "Decrypting kubeconfig..."
    if ! sops -d "$(pwd)/provisioning/kubeconfig" > "$KUBECONFIG_CACHE"; then
        echo "Error: Failed to decrypt kubeconfig."
        rm -f "$KUBECONFIG_CACHE"
        return 1
    fi
    chmod 600 "$KUBECONFIG_CACHE"
    export KUBECONFIG="$KUBECONFIG_CACHE"
    echo "KUBECONFIG set to: $KUBECONFIG"
fi
