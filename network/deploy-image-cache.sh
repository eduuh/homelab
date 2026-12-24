#!/usr/bin/env bash
#
# Create (once) and update the LAN image cache: zot in Proxmox LXC 103 at
# 10.10.0.203. Idempotent - re-run after editing network/image-cache/ or
# rotating the GHCR token. What it is for: docs/reboot-resilience.md.
#
# Upstream logins come from 1Password (the same items the cluster's pull secret
# uses) and land in a file only zot can read, inside the container.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$REPO_ROOT/network/image-cache"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"
# shellcheck source=/dev/null
source "$SRC/zot.env"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes
          -o "UserKnownHostsFile=$REPO_ROOT/network/keys/known_hosts" -o ConnectTimeout=8)
# nc proxy is a macOS workaround (as in backup.sh); Linux hosts may not have nc.
[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")
# Signs with the agent homelab-env.sh loads, if there is one.
[ -z "${HOMELAB_SSH_AUTH_SOCK:-}" ] || export SSH_AUTH_SOCK="$HOMELAB_SSH_AUTH_SOCK"
pve() { ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "$@"; }

echo "==> reading upstream logins from 1Password"
OP=op
command -v opa >/dev/null 2>&1 && OP=opa
ghcr_token=$($OP read "op://homelab/forge.forge-registry-secret/token")
registry_user=$($OP read "op://homelab/registry.registry-credentials/username")
registry_pass=$($OP read "op://homelab/registry.registry-credentials/password")
[ -n "$ghcr_token" ] && [ -n "$registry_user" ] && [ -n "$registry_pass" ] ||
  { echo "a login is empty in 1Password" >&2; exit 1; }

echo "==> container $IMAGE_CACHE_CTID"
pve bash -s -- "$IMAGE_CACHE_CTID" "$IMAGE_CACHE_HOST" <<'REMOTE'
set -euo pipefail
ctid=$1 ip=$2
if pct config "$ctid" >/dev/null 2>&1; then
  pct config "$ctid" | grep -qx 'hostname: image-cache' ||
    { echo "guest $ctid exists and is not the image cache" >&2; exit 1; }
  pct status "$ctid" | grep -q running || pct start "$ctid"
else
  if ping -c2 -W1 "$ip" >/dev/null 2>&1 || ip neigh show "$ip" | grep -q lladdr; then
    echo "$ip is already in use" >&2; exit 1
  fi
  template=$(pveam list local | awk '/debian-12-standard/ {print $1}' | sort -V | tail -1)
  [ -n "$template" ] || { echo "no debian-12-standard template in local" >&2; exit 1; }
  # Not in the vzdump jobs: everything in it can be downloaded again.
  # nesting: without it systemd cannot sandbox nftables.service, which then fails.
  pct create "$ctid" "$template" --hostname image-cache --unprivileged 1 \
    --features nesting=1 \
    --cores 1 --memory 512 --swap 512 --rootfs local-lvm:100 \
    --net0 "name=eth0,bridge=vmbr0,ip=$ip/24,gw=10.10.0.1" --nameserver 10.10.0.106 \
    --onboot 1 --startup order=3 --start 1
fi
for _ in $(seq 30); do
  pct exec "$ctid" -- getent hosts github.com >/dev/null 2>&1 && exit 0
  sleep 1
done
echo "the container has no DNS" >&2; exit 1
REMOTE

put() { # put <local file> <path in the container>
  pve "pct exec $IMAGE_CACHE_CTID -- sh -c 'cat > $2'" <"$1"
}

echo "==> packages, user, zot $ZOT_VERSION"
pve "pct exec $IMAGE_CACHE_CTID -- bash -s -- $ZOT_VERSION $ZOT_SHA256" <<'REMOTE'
set -euo pipefail
version=$1 sum=$2
export DEBIAN_FRONTEND=noninteractive
if ! { command -v curl && command -v nft; } >/dev/null; then
  apt-get update -q
  apt-get install -yq --no-install-recommends ca-certificates curl nftables
fi
id zot >/dev/null 2>&1 || useradd --system --home-dir /var/lib/zot --shell /usr/sbin/nologin zot
install -d -o zot -g zot -m 750 /var/lib/zot
install -d -o root -g zot -m 750 /etc/zot
if ! echo "$sum  /usr/local/bin/zot" | sha256sum -c --status 2>/dev/null; then
  curl -fsSLo /usr/local/bin/zot.new \
    "https://github.com/project-zot/zot/releases/download/$version/zot-linux-amd64"
  echo "$sum  /usr/local/bin/zot.new" | sha256sum -c
  chmod 755 /usr/local/bin/zot.new
  mv /usr/local/bin/zot.new /usr/local/bin/zot
fi
REMOTE

echo "==> config"
put "$SRC/nftables.conf" /etc/nftables.conf
put "$SRC/zot.service" /etc/systemd/system/zot.service
put "$SRC/config.json" /etc/zot/config.json.new
# On stdin, never in an argument: arguments show up in the process list.
printf '{"ghcr.io":{"username":"eduuh","password":"%s"},"registry.eduuh.com":{"username":"%s","password":"%s"}}\n' \
  "$ghcr_token" "$registry_user" "$registry_pass" |
  pve "pct exec $IMAGE_CACHE_CTID -- sh -c 'umask 027; cat > /etc/zot/credentials.json; chown root:zot /etc/zot/credentials.json; chmod 640 /etc/zot/credentials.json'"

echo "==> (re)starting"
pve "pct exec $IMAGE_CACHE_CTID -- bash -s" <<'REMOTE'
set -euo pipefail
# Full path: pct exec's PATH has no /usr/local/bin.
/usr/local/bin/zot verify /etc/zot/config.json.new
mv /etc/zot/config.json.new /etc/zot/config.json
chown root:zot /etc/zot/config.json
chmod 640 /etc/zot/config.json
systemctl daemon-reload
systemctl enable -q nftables zot
systemctl restart nftables zot
for _ in $(seq 30); do
  curl -sf -o /dev/null http://127.0.0.1:5000/readyz && exit 0
  sleep 1
done
journalctl -u zot -n 20 --no-pager >&2
exit 1
REMOTE

# From Proxmox, which the container's firewall lets in. One public image, and
# each private source, which prove the logins.
echo "==> pulling through it"
private=$(grep -rhoE 'ghcr\.io/eduuh/[^" ]+' "$REPO_ROOT/cluster/apps/blog.yaml" | head -1)
own=$(grep -rhoE 'registry\.eduuh\.com/eduuh/[^" ]+' "$REPO_ROOT/cluster/apps/wira360-web.yaml" | head -1)
pve "python3 - --cache http://$IMAGE_CACHE_HOST:5000 busybox:1.37 $private $own" \
  <"$REPO_ROOT/cluster/apps/image-cache/prewarm.py"

echo "==> done. Next: apply the node patches, see docs/reboot-resilience.md"
