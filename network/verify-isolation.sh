#!/usr/bin/env bash
#
# Prove a segment is isolated, rather than assuming it.
#
#   ./network/verify-isolation.sh iot
#
# Two parts, because the segment is enforced in two places:
#
#   1. Layer 3 — runs on the Proxmox host: builds a VLAN sub-interface, moves it
#      into its own network namespace so the segment is the *only* path out,
#      takes a DHCP lease, then tries to reach everything it should not.
#
#   2. Layer 2 — audits the MikroTik's port policy. Device-to-device isolation
#      and VLAN-hop prevention happen in the switch, on frames that never reach
#      a router. Part 1 traverses the Proxmox bridge and never touches the
#      MikroTik, so it is structurally incapable of catching a fault there.
#      That blind spot is why a VLAN-hopping hole (RouterOS 6 ships bridge
#      ports with ingress-filtering=no) survived a passing 18/18 run.
#
# The namespace in part 1 matters. A first attempt tested from the Proxmox host
# directly and reported four leaks that were not real — the host is dual-homed,
# so that traffic never traversed the firewall at all.
#
# So does checking exit codes. `dig +short` writes "communications error … no
# servers could be reached" to *stdout*, so grepping for non-empty output
# reports a timeout as a successful answer. Every check here uses exit status.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(
  -o BatchMode=yes
  -o StrictHostKeyChecking=no
  -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR
  -o ConnectTimeout=8
)
# nc proxy is a macOS workaround (as in backup.sh); Linux hosts may not have nc.
[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")

SEGMENT="${1:-iot}"
case "$SEGMENT" in
  iot) VLAN=30; GW=10.30.0.1 ;;
  *)   echo "unknown segment: $SEGMENT (iot)" >&2; exit 1 ;;
esac

total_fails=0

# ---------------------------------------------------- part 1: layer 3 (pf) --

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
echo "== layer 3 =="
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

echo "-- the segment must work --"
# Reachability targets must not be public resolvers. 1.1.1.1 and 8.8.8.8 are
# now blocked outright by the doh_resolvers alias, so using one here would
# fail the "internet works" check for the right reason and the wrong test.
want "DNS via gateway $GW"        ok      dig +short +time=3 +tries=1 example.com "@$GW"
want "ping cloudflare.com"        ok      ping -c2 -W3 104.16.132.229
want "https example.com"          ok      timeout 6 bash -c 'echo > /dev/tcp/23.192.228.80/443'
want "https github.com"           ok      timeout 6 bash -c 'echo > /dev/tcp/140.82.121.4/443'

echo
echo "-- the segment must reach nothing else --"
want "ping TRUSTED gw 10.10.0.1"  blocked ping -c2 -W2 10.10.0.1
want "ping Proxmox 10.10.0.2"     blocked ping -c2 -W2 10.10.0.2
want "ping hEX 10.10.0.100"       blocked ping -c2 -W2 10.10.0.100
want "ping Solar Pi 10.10.0.105"  blocked ping -c2 -W2 10.10.0.105
want "ping Pi-hole 2 10.10.0.106" blocked ping -c2 -W2 10.10.0.106
want "ping ISP rtr 192.168.100.1" blocked ping -c2 -W2 192.168.100.1
want "Proxmox GUI 10.10.0.2:8006" blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.2/8006'
want "hEX SSH 10.10.0.100:22"     blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.100/22'
want "hEX winbox :8291"           blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.100/8291'
want "OPNsense GUI $GW:443"       blocked timeout 4 bash -c "echo > /dev/tcp/$GW/443"
want "OPNsense SSH $GW:22"        blocked timeout 4 bash -c "echo > /dev/tcp/$GW/22"
want "OPNsense GUI 10.10.0.1:443" blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.1/443'

echo
echo "-- DNS only from the Pi-hole DHCP hands out (10.10.0.106) --"
want "DNS to Pi-hole 10.10.0.106" ok      dig +short +time=2 +tries=1 example.com @10.10.0.106
want "DNS to public 8.8.8.8"      blocked dig +short +time=2 +tries=1 example.com @8.8.8.8
want "DNS to public 1.1.1.1"      blocked dig +short +time=2 +tries=1 example.com @1.1.1.1
want "DoH Cloudflare 1.1.1.1:443" blocked timeout 5 bash -c 'echo > /dev/tcp/1.1.1.1/443'
want "DoH cloudflare-dns.com:443" blocked timeout 5 bash -c 'echo > /dev/tcp/104.16.249.249/443'
want "DoH Google 8.8.8.8:443"     blocked timeout 5 bash -c 'echo > /dev/tcp/8.8.8.8/443'
want "DoH Quad9 9.9.9.9:443"      blocked timeout 5 bash -c 'echo > /dev/tcp/9.9.9.9/443'
want "DoT AdGuard 94.140.14.14"   blocked timeout 5 bash -c 'echo > /dev/tcp/94.140.14.14/443'

exit "$fails"
REMOTE
total_fails=$((total_fails + $?))

# ------------------------------------------- part 2: layer 2 (switch policy) --

echo
echo "== layer 2 — MikroTik port policy =="

if [[ -z "${HEX_HOST:-}" ]] || ! timeout 3 bash -c "echo > /dev/tcp/$HEX_HOST/22" 2>/dev/null; then
  echo "  MikroTik unreachable — layer 2 NOT verified"
  total_fails=$((total_fails + 1))
else
  mtk() {
    ssh -i "$(case "$HEX_KEY" in /*|~*) echo "${HEX_KEY/#\~/$HOME}";; *) echo "$REPO_ROOT/$HEX_KEY";; esac)" -o BatchMode=yes \
      -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
      -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedKeyTypes=+ssh-rsa \
      -o ConnectTimeout=10 "$HEX_USER@$HEX_HOST" "$1" < /dev/null
  }

  # hEX RB750Gr3 (replaced the RB2011 2026-12): bridge bridgeLocal, no wireless.
  # ether1/ether3 carry VLAN 30 tagged up to Proxmox/the AP; ether2 is plain LAN;
  # ether4/ether5 are IoT access ports. Same policy nethealth's switch.* checks hold.
  ports=$(mtk ':foreach p in=[/interface bridge port find] do={:put ([/interface bridge port get $p interface] . " " . [/interface bridge port get $p pvid] . " " . [:tostr [/interface bridge port get $p horizon]] . " " . [:tostr [/interface bridge port get $p ingress-filtering]] . " " . [:tostr [/interface bridge port get $p frame-types]])}' | tr -d '\r')
  filtering=$(mtk ':put [/interface bridge get [find name=bridgeLocal] vlan-filtering]' | tr -d '\r')
  tagged=$(mtk ':put [/interface bridge vlan get [find vlan-ids=30 and !dynamic] tagged]' | tr -d '\r\n ' | tr ';' ',')
  # every interface that exists, so a port added later cannot go unnoticed
  all_ifaces=$(mtk ':foreach i in=[/interface find where type="ether"] do={:put [/interface get $i name]}' | tr -d '\r' | sort)
  bridged=$(echo "$ports" | awk '{print $1}' | sort)

  chk() { # chk <label> <condition-result 0/1>
    if [ "$2" -eq 0 ]; then printf '  %-44s ✓\n' "$1"
    else printf '  %-44s ✗\n' "$1"; total_fails=$((total_fails+1)); fi
  }

  is_tagged() { case ",$tagged," in *",$1,"*) return 0 ;; *) return 1 ;; esac; }

  [ "$filtering" = "true" ] && rc=0 || rc=1
  chk "bridgeLocal vlan-filtering enabled" "$rc"
  is_tagged ether1; chk "VLAN 30 tagged on uplink ether1" $?
  is_tagged ether3; chk "VLAN 30 tagged on uplink ether3" $?

  missing=$(comm -23 <(echo "$all_ifaces") <(echo "$bridged"))
  [ -z "$missing" ]; chk "every interface is a bridge port" $?
  [ -n "$missing" ] && echo "      unassigned: $(echo "$missing" | tr '\n' ' ')"

  while read -r name pvid horizon ingress frames; do
    [ -z "$name" ] && continue
    case "$name" in
      ether1|ether2|ether3)
        [ "$pvid" = "1" ] && [ "$ingress" = "true" ]
        chk "LAN $name pvid=1 ingress-filtering" $? ;;
      ether4|ether5)
        # IoT access: no VLAN tag of its own, and (horizon) no talking to the
        # other IoT port's device at layer 2, where the firewall never sees it
        [ "$pvid" = "30" ] && [ "$ingress" = "true" ] && [ "$frames" = "admit-only-untagged-and-priority-tagged" ]
        chk "IoT $name pvid=30, untagged frames only" $?
        [ "$horizon" = "1" ]
        chk "IoT $name peer isolation (horizon=1)" $? ;;
      *) chk "unexpected bridge port $name" 1 ;;
    esac
  done <<< "$ports"
fi

echo
if [ "$total_fails" -eq 0 ]; then
  echo "PASS — $SEGMENT sealed at layer 3, switch policy correct at layer 2."
  echo "NOTE: layer 2 is audited by configuration, not by packets. Proving"
  echo "      horizon and ingress filtering for real needs two devices on"
  echo "      separate physical access ports."
else
  echo "FAIL — $total_fails check(s) did not match expectation."
fi
exit "$total_fails"
