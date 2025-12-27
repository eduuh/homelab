#!/bin/bash
set -e

# Load kubeconfig and secrets
source ./export-kubeconfig.sh

# Colors
GREEN='\033[0;32m'
NC='\033[0m' # No Color

echo -e "${GREEN}Pushing changes to git...${NC}"
git push

echo -e "${GREEN}Done! Changes pushed to git.${NC}"
