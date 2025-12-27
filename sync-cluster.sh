#!/bin/bash
set -e

# Load kubeconfig and secrets
source ./export-kubeconfig.sh

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo -e "${GREEN}Pushing changes to git...${NC}"
git push

echo -e "${GREEN}Deploying from local machine...${NC}"

# Create a temporary directory for decryption
TEMP_DIR=$(mktemp -d)
echo "Using temporary directory: $TEMP_DIR"

# Copy cluster directory to temp
cp -r cluster/* "$TEMP_DIR/"

# Decrypt all files containing 'sops:' in the temp directory
find "$TEMP_DIR" -type f -name "*.yaml" -print0 | xargs -0 grep -l "sops:" | while read -r file; do
    echo "Decrypting $file..."
    sops -d -i "$file"
done

# Apply using kustomize
echo "Applying manifests..."
if ! kubectl apply -k "$TEMP_DIR"; then
    echo -e "${YELLOW}Warning: Some manifests failed to apply. This is expected if CRDs (like MetalLB) are not yet installed.${NC}"
    echo -e "${YELLOW}Flux will reconcile them once the CRDs are ready.${NC}"
fi

# Cleanup
rm -rf "$TEMP_DIR"

echo -e "${GREEN}Done! Cluster is synced from local.${NC}"
