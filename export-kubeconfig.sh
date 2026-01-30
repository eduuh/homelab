#!/bin/zsh

# Cache directory for persistent credentials
KUBE_CACHE_DIR="${HOME}/.cache/kube-homelab"
SOPS_KEY_CACHE="${KUBE_CACHE_DIR}/sops-age-key"
KUBECONFIG_CACHE="${KUBE_CACHE_DIR}/kubeconfig"
CACHE_MAX_AGE=3600  # 1 hour in seconds

# Create cache directory with secure permissions
mkdir -p "$KUBE_CACHE_DIR"
chmod 700 "$KUBE_CACHE_DIR"

# Check if sops is installed
if ! command -v sops &> /dev/null; then
    echo "Error: sops is not installed."
    return 1
fi

# Unset SOPS_AGE_KEY_FILE if the file doesn't exist to avoid sops errors
if [ -n "$SOPS_AGE_KEY_FILE" ] && [ ! -f "$SOPS_AGE_KEY_FILE" ]; then
    unset SOPS_AGE_KEY_FILE
fi

# Function to check if cache file is valid (exists and not too old)
cache_valid() {
    local file="$1"
    local max_age="$2"
    if [ ! -f "$file" ]; then
        return 1
    fi
    # Get file modification time (try macOS syntax first, then Linux)
    local file_mtime
    file_mtime=$(stat -f %m "$file" 2>/dev/null) || file_mtime=$(stat -c %Y "$file" 2>/dev/null)
    if [ -z "$file_mtime" ]; then
        return 1
    fi
    local current_time=$(date +%s)
    local file_age=$((current_time - file_mtime))
    [ "$file_age" -lt "$max_age" ]
}

# Try to get SOPS key from cache, then 1Password
if [ -z "$SOPS_AGE_KEY" ] && [ -z "$SOPS_AGE_KEY_FILE" ]; then
    if cache_valid "$SOPS_KEY_CACHE" "$CACHE_MAX_AGE"; then
        export SOPS_AGE_KEY=$(cat "$SOPS_KEY_CACHE")
        echo "Using cached SOPS credentials"
    elif command -v op &> /dev/null; then
        echo "Retrieving SOPS_AGE_KEY from 1Password..."
        SOPS_AGE_KEY=$(op read "op://Personal/Talos Age Key/notesPlain")
        if [ -n "$SOPS_AGE_KEY" ]; then
            echo "$SOPS_AGE_KEY" > "$SOPS_KEY_CACHE"
            chmod 600 "$SOPS_KEY_CACHE"
            export SOPS_AGE_KEY
        fi
    fi
else
    echo "Using cached SOPS credentials"
fi

# Check if SOPS keys are available
if [ -z "$SOPS_AGE_KEY" ] && [ -z "$SOPS_AGE_KEY_FILE" ]; then
    echo "Error: SOPS_AGE_KEY or SOPS_AGE_KEY_FILE is not set."
    echo "Please set up your keys first (see docs/security.md)."
    return 1
fi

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
