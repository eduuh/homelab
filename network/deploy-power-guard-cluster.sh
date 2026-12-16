#!/usr/bin/env bash
#
# Give power-guard on Proxmox what it needs to shut the Kubernetes nodes down
# cleanly before the battery runs out. Idempotent.
#   - talosctl on Proxmox, the cluster's own version, checksum-verified
#   - /etc/power-guard/talosconfig: an os:operator client credential (can shut
#     nodes down; cannot change their config or read secrets), made from the
#     admin talosconfig that scripts/homelab-env.sh provides, never written
#     outside tmpfs on this machine
#   - the current power-guard.sh
# Run after `source scripts/homelab-env.sh`.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"
: "${TALOSCONFIG:?source scripts/homelab-env.sh first}"
KH="$REPO_ROOT/network/keys/known_hosts"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$KH"
          -o LogLevel=ERROR -o ConnectTimeout=8)
pve() { ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "$@"; }
CP=10.10.0.200; WORKER=10.10.0.201

ver=$(talosctl -e "$CP" -n "$CP" version 2>/dev/null | awk '/^Server:/{s=1} s && /Tag:/{print $2; exit}')
[[ "$ver" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "could not read the cluster's Talos version" >&2; exit 1; }

echo "==> talosctl $ver on $PVE_HOST (checksum-verified)"
pve "VER=$ver bash -s" <<'REMOTE'
set -euo pipefail
have=$(talosctl version --client --short 2>/dev/null | awk '/Client/{print $2}' || true)
if [ "$have" != "$VER" ]; then
  d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
  base="https://github.com/siderolabs/talos/releases/download/$VER"
  curl -fsSL -o "$d/talosctl-linux-amd64" "$base/talosctl-linux-amd64"
  curl -fsSL -o "$d/sha256sum.txt" "$base/sha256sum.txt"
  (cd "$d" && grep ' talosctl-linux-amd64$' sha256sum.txt | sha256sum -c -)
  install -m 755 "$d/talosctl-linux-amd64" /usr/local/bin/talosctl
fi
talosctl version --client --short | grep Client
REMOTE

echo "==> os:operator credential for power-guard"
tmp=$(mktemp -d -p "${XDG_RUNTIME_DIR:-/dev/shm}"); trap 'rm -rf "$tmp"' EXIT
talosctl -e "$CP" -n "$CP" config new "$tmp/op" --roles os:operator --crt-ttl 87600h >/dev/null
talosctl --talosconfig "$tmp/op" config endpoint "$CP" "$WORKER"
talosctl --talosconfig "$tmp/op" config node "$CP"
roles=$(talosctl --talosconfig "$tmp/op" config info 2>/dev/null | awk -F': *' '/^Roles/{print $2}')
[ "$roles" = "os:operator" ] || { echo "generated credential has roles '$roles', expected os:operator - not installing" >&2; exit 1; }
echo "  roles: $roles"
pve 'install -d -m 700 /etc/power-guard && umask 077 && cat > /etc/power-guard/talosconfig' < "$tmp/op"

echo "==> power-guard script"
pve 'cat > /usr/local/bin/power-guard && chmod +x /usr/local/bin/power-guard' < "$REPO_ROOT/network/power-guard.sh"

echo "==> credential check from Proxmox (read-only calls)"
for ip in "$WORKER" "$CP"; do
  pve "talosctl --talosconfig /etc/power-guard/talosconfig -e $ip -n $ip version --short 2>&1 | grep -E 'Tag|Server' | tail -1 | sed 's/^/  $ip: /'"
done
echo "==> done. power-guard shuts the cluster down first when it fires."
