#!/usr/bin/env bash
# Build cluster/ the way Flux does, validate it, and fail if a protected object
# present in <base-ref> is gone. Usage: scripts/check-manifests.sh [base-ref]
# ALLOW_DELETION=true reports removals without failing.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

SYNC=cluster/flux-system/gotk-sync.yaml
CRD_SCHEMAS=https://raw.githubusercontent.com/datreeio/CRDs-catalog/949aa8790a8382b195262b7b0655f7c91989fb62
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

build() { # <repo-dir>
  (cd "$1" && flux build kustomization flux-system --path ./cluster \
    --kustomization-file "$SYNC" --dry-run)
}

# Kustomize copies this file as is, so a typo would break /apps and its checks.
jq -e . cluster/apps/activity/apps.json >/dev/null

build . >"$tmp/head.yaml"
kubeconform -strict -summary -ignore-missing-schemas -kubernetes-version 1.37.4 \
  -schema-location default \
  -schema-location "$CRD_SCHEMAS/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json" \
  "$tmp/head.yaml"

if [ -n "${KUBEBUILDER_ASSETS:-}" ]; then
  yq -o=json -I=0 "$tmp/head.yaml" | python3 scripts/check-api-server.py
else
  echo "KUBEBUILDER_ASSETS is not set, so the API server check was skipped" >&2
fi

[ $# -gt 0 ] || exit 0

mkdir "$tmp/base"
git archive "$1" cluster | tar -x -C "$tmp/base"
if ! build "$tmp/base" >"$tmp/base.yaml"; then
  echo "WARNING: $1 does not build, so removals were not checked" >&2
  exit 0
fi

kinds=$(yq 'select(.kind == "Kustomization") | .spec.patches[0].target.kind' "$SYNC")
[ -n "$kinds" ] || { echo "no protected kinds found in $SYNC" >&2; exit 1; }
ids() { yq -N '[.kind, .metadata.namespace // "-", .metadata.name] | join("/")' "$1" | sort -u; }
ids "$tmp/base.yaml" >"$tmp/base.ids"
ids "$tmp/head.yaml" >"$tmp/head.ids"

removed=$(comm -23 "$tmp/base.ids" "$tmp/head.ids")
echo "Removed objects:"
echo "${removed:-none}"
if grep -E "^$kinds/" <<<"$removed" >"$tmp/protected"; then
  echo "Protected objects removed:" >&2
  cat "$tmp/protected" >&2
  [ "${ALLOW_DELETION:-}" = true ] || {
    echo "If intended, add the allow-deletion label to the PR." >&2
    exit 1
  }
fi
