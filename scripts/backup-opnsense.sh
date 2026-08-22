#!/bin/bash

# Pull the live OPNsense configuration over the API, SOPS-encrypt it, and
# store it at provisioning/opnsense/config.xml.
#
# OPNsense has no reconcile loop, so this is a restorable *backup*, not
# GitOps. Restore via the web UI: System > Configuration > Backups > Restore.
#
# Credentials are resolved in this order:
#   1. $OPNSENSE_API_KEY / $OPNSENSE_API_SECRET
#   2. 1Password item $OPNSENSE_OP_ITEM (needs the `op` CLI)
#   3. cluster/monitoring/opnsense-exporter-secret.yaml (SOPS)
#
# The API user needs the "System: Configuration: Backups" privilege. The
# monitoring exporter key normally does NOT have it - if you fall through to
# option 3 and get a permission error, create a dedicated backup API key.

set -euo pipefail

OPNSENSE_HOST="${OPNSENSE_HOST:-10.10.0.1}"
OPNSENSE_OP_ITEM="${OPNSENSE_OP_ITEM:-op://Personal/OPNsense API}"
EXPORTER_SECRET="cluster/monitoring/opnsense-exporter-secret.yaml"
SOPS_AGE_KEY_DEFAULT="${HOME}/.config/sops/age/keys.txt"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_FILE="${REPO_ROOT}/provisioning/opnsense/config.xml"

usage() {
    cat <<EOF
Usage: $(basename "$0") [--host IP] [--force] [--stdout]

  --host IP   OPNsense address (default: ${OPNSENSE_HOST})
  --force     Re-encrypt even when the configuration is unchanged
  --stdout    Print the fetched config to stdout instead of writing a backup
  -h, --help  Show this message
EOF
}

FORCE=0
TO_STDOUT=0
while [ $# -gt 0 ]; do
    case "$1" in
        --host) OPNSENSE_HOST="$2"; shift 2 ;;
        --force) FORCE=1; shift ;;
        --stdout) TO_STDOUT=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Error: unknown argument '$1'"; usage; exit 1 ;;
    esac
done

for cmd in curl sops; do
    if ! command -v "$cmd" &> /dev/null; then
        echo "Error: $cmd is not installed."
        exit 1
    fi
done

# sops needs an age key for both the encrypt and the unchanged-check decrypt
if [ -z "${SOPS_AGE_KEY:-}" ] && [ -z "${SOPS_AGE_KEY_FILE:-}" ]; then
    if [ -f "$SOPS_AGE_KEY_DEFAULT" ]; then
        export SOPS_AGE_KEY_FILE="$SOPS_AGE_KEY_DEFAULT"
    elif [ "$TO_STDOUT" -eq 0 ]; then
        echo "Error: No SOPS age key found."
        echo "Run ./setup-sops-key.sh, or place the key at $SOPS_AGE_KEY_DEFAULT"
        exit 1
    fi
fi

WORK_DIR="$(mktemp -d)"
chmod 700 "$WORK_DIR"

# sops picks a creation rule by the *input path*, so the plaintext has to be
# staged inside provisioning/opnsense/ for the rule to match. It is removed on
# every exit path, including failures.
STAGING="${REPO_ROOT}/provisioning/opnsense/.staging.xml"
trap 'rm -rf "$WORK_DIR"; rm -f "$STAGING"' EXIT

# --- credentials ------------------------------------------------------------

API_KEY="${OPNSENSE_API_KEY:-}"
API_SECRET="${OPNSENSE_API_SECRET:-}"
CRED_SOURCE="environment"

if [ -z "$API_KEY" ] || [ -z "$API_SECRET" ]; then
    if command -v op &> /dev/null && op read "${OPNSENSE_OP_ITEM}/username" &> /dev/null; then
        echo "Reading API credentials from 1Password (${OPNSENSE_OP_ITEM})..."
        API_KEY="$(op read "${OPNSENSE_OP_ITEM}/username")"
        API_SECRET="$(op read "${OPNSENSE_OP_ITEM}/credential")"
        CRED_SOURCE="1Password"
    elif [ -f "${REPO_ROOT}/${EXPORTER_SECRET}" ]; then
        echo "Falling back to ${EXPORTER_SECRET}..."
        DECRYPTED="${WORK_DIR}/exporter-secret.yaml"
        if ! sops -d "${REPO_ROOT}/${EXPORTER_SECRET}" > "$DECRYPTED" 2>"${WORK_DIR}/sops.err"; then
            echo "Error: failed to decrypt ${EXPORTER_SECRET}"
            sed 's/^/  /' "${WORK_DIR}/sops.err"
            exit 1
        fi
        API_KEY="$(sed -n 's/^[[:space:]]*api-key:[[:space:]]*//p' "$DECRYPTED" | tr -d '"'"'"'')"
        API_SECRET="$(sed -n 's/^[[:space:]]*api-secret:[[:space:]]*//p' "$DECRYPTED" | tr -d '"'"'"'')"
        CRED_SOURCE="exporter secret"
    fi
fi

case "${API_KEY}${API_SECRET}" in
    *REPLACE_ME*)
        echo "Error: ${EXPORTER_SECRET} still holds placeholder credentials."
        echo "Fill it in with:  sops ${EXPORTER_SECRET}"
        echo "or export OPNSENSE_API_KEY / OPNSENSE_API_SECRET directly."
        exit 1
        ;;
esac

if [ -z "$API_KEY" ] || [ -z "$API_SECRET" ]; then
    echo "Error: no OPNsense API credentials found."
    echo ""
    echo "Set them directly:"
    echo "  export OPNSENSE_API_KEY=... OPNSENSE_API_SECRET=..."
    echo ""
    echo "Create a key in the web UI under System > Access > Users, on a user"
    echo "holding the 'System: Configuration: Backups' privilege."
    exit 1
fi

# --- fetch ------------------------------------------------------------------

RAW="${WORK_DIR}/config.xml"
URL="https://${OPNSENSE_HOST}/api/core/backup/download/this"

echo "Fetching configuration from ${OPNSENSE_HOST} (credentials: ${CRED_SOURCE})..."
HTTP_CODE="$(curl -sS --insecure --max-time 60 \
    --user "${API_KEY}:${API_SECRET}" \
    --output "$RAW" \
    --write-out '%{http_code}' \
    "$URL")" || {
        echo "Error: could not reach ${URL}"
        exit 1
    }

if [ "$HTTP_CODE" != "200" ]; then
    echo "Error: OPNsense returned HTTP ${HTTP_CODE}"
    if [ "$HTTP_CODE" = "401" ] || [ "$HTTP_CODE" = "403" ]; then
        echo "The API user lacks the 'System: Configuration: Backups' privilege,"
        echo "or the key/secret pair is wrong."
    fi
    head -c 400 "$RAW" | sed 's/^/  /'
    echo ""
    exit 1
fi

# A wrong privilege can still come back as 200 with a JSON error body
if ! head -c 200 "$RAW" | grep -q '<?xml'; then
    echo "Error: response is not an OPNsense configuration."
    head -c 400 "$RAW" | sed 's/^/  /'
    echo ""
    exit 1
fi

if ! grep -q '</opnsense>' "$RAW"; then
    echo "Error: response looks truncated - no closing </opnsense> tag."
    exit 1
fi

if [ "$TO_STDOUT" -eq 1 ]; then
    cat "$RAW"
    exit 0
fi

SIZE="$(wc -c < "$RAW" | tr -d ' ')"
echo "Fetched valid configuration (${SIZE} bytes)."

# --- skip unchanged ---------------------------------------------------------

# sops re-randomises IVs on every encrypt, so an unconditional write would
# produce a meaningless diff on every run.
if [ "$FORCE" -eq 0 ] && [ -f "$BACKUP_FILE" ]; then
    PREVIOUS="${WORK_DIR}/previous.xml"
    if sops -d --input-type binary --output-type binary "$BACKUP_FILE" > "$PREVIOUS" 2>/dev/null; then
        if cmp -s "$RAW" "$PREVIOUS"; then
            echo "Configuration is unchanged - nothing to commit."
            exit 0
        fi
        echo "Configuration has changed since the last backup."
    else
        echo "Warning: could not decrypt the existing backup; overwriting it."
    fi
fi

# --- encrypt ----------------------------------------------------------------

mkdir -p "$(dirname "$BACKUP_FILE")"
ENCRYPTED="${WORK_DIR}/config.enc"
install -m 600 "$RAW" "$STAGING"
if ! sops --encrypt --input-type binary --output-type binary "$STAGING" > "$ENCRYPTED"; then
    echo "Error: sops encryption failed. Check the rule in .sops.yaml."
    exit 1
fi
rm -f "$STAGING"
mv "$ENCRYPTED" "$BACKUP_FILE"

echo ""
echo "Wrote ${BACKUP_FILE#"${REPO_ROOT}/"}"
echo ""
echo "Review and commit:"
echo "  git add provisioning/opnsense/config.xml"
echo "  git commit -m 'Back up OPNsense configuration'"
echo ""
echo "Read it back with:"
echo "  sops -d --input-type binary --output-type binary provisioning/opnsense/config.xml"
