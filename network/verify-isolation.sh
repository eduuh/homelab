#!/usr/bin/env bash
#
# Prove a segment is isolated, rather than assuming it.
#
#   ./network/verify-isolation.sh iot
#
# Runs on the Proxmox host: builds a VLAN sub-interface, moves it into its own
# network namespace so the segment is the *only* path out, takes a DHCP lease,
# and then tries to reach everything it should not.
#
# The namespace matters. A first attempt tested from the Proxmox host directly
# and reported four leaks that were not real — the host is dual-homed, so that
# traffic never traversed the firewall at all. A test that cannot fail honestly
# is worse than no test.
#
# So does checking exit codes. `dig +short` writes "communications error … no
# servers could be reached" to *stdout*, so grepping for non-empty output
# reports a timeout as a successful answer. Every check here uses exit status.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(
  -o "ProxyCommand=nc %h %p"
  -o BatchMode=yes
  -o StrictHostKeyChecking=no
  -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR
  -o ConnectTimeout=8
)

SEGMENT="${1:-iot}"
case "$SEGMENT" in
  iot) VLAN=30; GW=10.30.0.1 ;;
  *)   echo "unknown segment: $SEGMENT (iot)" >&2; exit 1 ;;
esac

ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "VLAN=$VLAN GW=$GW bash -s" <<'REMOTE'
set -uo pipefail
NS=isolationtest
DEV="vmbr0.$VLAN"

cleanup() {
  # kill by exact process name — a cmdline grep matches this script's own
  # shell and takes the ssh session down with it.
  pkill -x dhclient 2>/dev/null
  sleep 1
  ip netns del $NS   2>/dev/null
  ip link  del "$DEV" 2>/dev/null
}
trap cleanup EXIT
cleanup; sleep 1

ip link add link vmbr0 name "$DEV" type vlan id "$VLAN"
ip netns add $NS
ip link set "$DEV" netns $NS
ip netns exec $NS ip link set lo up
ip netns exec $NS ip link set "$DEV" up
ip netns exec $NS timeout 20 dhclient -1 "$DEV" >/dev/null 2>&1

IP=$(ip netns exec $NS ip -4 -br addr show "$DEV" | awk '{print $3}' | cut -d/ -f1)
if [ -z "$IP" ]; then
  echo "FAIL: no DHCP lease on VLAN $VLAN — the segment is not serving addresses"
  exit 1
fi
echo "namespace holds one interface, leased $IP, default via $GW"
echo

R() { ip netns exec $NS "$@"; }
fails=0

want() {  # want <label> <expect: ok|blocked> <command...>
  local label=$1 expect=$2; shift 2
  local got
  if R "$@" >/dev/null 2>&1; then got=ok; else got=blocked; fi
  if [ "$got" = "$expect" ]; then
    printf '  %-34s %-8s ✓\n' "$label" "$got"
  else
    printf '  %-34s %-8s ✗ expected %s\n' "$label" "$got" "$expect"
    fails=$((fails+1))
  fi
}

echo "=== the segment must work ==="
want "DNS via gateway $GW"        ok      dig +short +time=3 +tries=1 example.com "@$GW"
want "ping 1.1.1.1"               ok      ping -c2 -W3 1.1.1.1
want "https 1.1.1.1:443"          ok      timeout 6 bash -c 'echo > /dev/tcp/1.1.1.1/443'

echo
echo "=== the segment must reach nothing else ==="
want "ping TRUSTED gw 10.10.0.1"  blocked ping -c2 -W2 10.10.0.1
want "ping Proxmox 10.10.0.2"     blocked ping -c2 -W2 10.10.0.2
want "ping Pi-hole 1 10.10.0.105" blocked ping -c2 -W2 10.10.0.105
want "ping Pi-hole 2 10.10.0.106" blocked ping -c2 -W2 10.10.0.106
want "ping ISP rtr 192.168.100.1" blocked ping -c2 -W2 192.168.100.1
want "Proxmox GUI 10.10.0.2:8006" blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.2/8006'
want "OPNsense GUI $GW:443"       blocked timeout 4 bash -c "echo > /dev/tcp/$GW/443"
want "OPNsense SSH $GW:22"        blocked timeout 4 bash -c "echo > /dev/tcp/$GW/22"
want "OPNsense GUI 10.10.0.1:443" blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.1/443'
want "DNS to Pi-hole 10.10.0.105" blocked dig +short +time=2 +tries=1 example.com @10.10.0.105
want "DNS to Pi-hole 10.10.0.106" blocked dig +short +time=2 +tries=1 example.com @10.10.0.106
want "DNS to TRUSTED gw 10.10.0.1" blocked dig +short +time=2 +tries=1 example.com @10.10.0.1
want "DNS to public 8.8.8.8"      blocked dig +short +time=2 +tries=1 example.com @8.8.8.8
want "DNS to public 1.1.1.1"      blocked dig +short +time=2 +tries=1 example.com @1.1.1.1

echo
if [ "$fails" -eq 0 ]; then
  echo "PASS — segment is a black box: internet and gateway DNS only."
else
  echo "FAIL — $fails check(s) did not match expectation."
fi
exit "$fails"
REMOTE
