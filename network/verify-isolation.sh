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
  vpn) VLAN=0;  GW=10.10.0.1 ;;
  *)   echo "unknown segment: $SEGMENT (iot|vpn)" >&2; exit 1 ;;
esac

# ------------------------------------------------------- vpn: egress routing --
# Different question from IOT. IOT asks "is it sealed in?"; VPN asks "does it
# leave by the right door, and does it stop leaving when that door shuts?"
# The kill switch is the part worth re-testing: it was verified once by hand,
# and hand-verification decays the moment someone edits a rule.
if [ "$SEGMENT" = "vpn" ]; then
  ISP_IP=$(curl -s --max-time 10 https://api.ipify.org)
  echo "== VPN segment (10.10.0.208/28) =="
  echo "the house's ISP address is $ISP_IP — a VPN host must never show this"
  echo

  run_probe() { # run_probe <extra-setup-cmds>
    ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'bash -s' <<'REMOTE'
NS=vpnverify
cleanup(){ ip netns del $NS 2>/dev/null; ip link del veth-vv 2>/dev/null; rm -rf /etc/netns/$NS; }
trap cleanup EXIT
cleanup; sleep 1
mkdir -p /etc/netns/$NS && echo "nameserver 10.10.0.1" > /etc/netns/$NS/resolv.conf
ip link add veth-vv type veth peer name veth-vvp 2>/dev/null
ip link set veth-vv master vmbr0; ip link set veth-vv up
ip netns add $NS; ip link set veth-vvp netns $NS
ip netns exec $NS ip link set lo up; ip netns exec $NS ip link set veth-vvp up
ip netns exec $NS ip addr add 10.10.0.210/24 dev veth-vvp
ip netns exec $NS ip route add default via 10.10.0.1
echo "EXIT=$(ip netns exec $NS timeout 25 curl -s --max-time 20 https://api.ipify.org)"
ip netns exec $NS ping -c1 -W2 10.10.0.106 >/dev/null 2>&1 && echo "LOCAL=yes" || echo "LOCAL=no"
ip netns exec $NS dig +short +time=4 +tries=1 wikipedia.org @10.10.0.1 >/dev/null 2>&1 && echo "DNS=yes" || echo "DNS=no"
REMOTE
  }

  res=$(run_probe)
  exit_ip=$(echo "$res" | grep '^EXIT=' | cut -d= -f2)
  local_ok=$(echo "$res" | grep '^LOCAL=' | cut -d= -f2)
  dns_ok=$(echo "$res" | grep '^DNS=' | cut -d= -f2)

  vfail=0
  vchk() { if [ "$2" = "ok" ]; then printf '  \033[32m✓\033[0m %s\n' "$1"; else printf '  \033[31m✗\033[0m %s\n' "$1"; vfail=$((vfail+1)); fi; }

  [ -n "$exit_ip" ] && [ "$exit_ip" != "$ISP_IP" ] && vchk "exits via the tunnel, not the ISP ($exit_ip)" ok \
    || vchk "exits via the tunnel — got '${exit_ip:-nothing}'" bad
  [ "$local_ok" = "yes" ] && vchk "TRUSTED still reachable (permeable by design)" ok || vchk "TRUSTED reachable" bad
  [ "$dns_ok" = "yes" ]   && vchk "DNS still via 10.10.0.1 (Pi-hole filtering kept)" ok || vchk "DNS via 10.10.0.1" bad

  if [ "${2:-}" = "--killswitch" ]; then
    echo
    echo "-- kill switch: dropping the tunnel (brief, only affects the VPN range) --"
    ssh "${SSH_OPTS[@]}" "$OPN_USER@$OPN_HOST" "/bin/sh -c 'ifconfig wg0 down'" >/dev/null 2>&1
    sleep 3
    ks=$(run_probe); ks_ip=$(echo "$ks" | grep '^EXIT=' | cut -d= -f2)
    ssh "${SSH_OPTS[@]}" "$OPN_USER@$OPN_HOST" "/bin/sh -c 'ifconfig wg0 up; configctl wireguard configure'" >/dev/null 2>&1
    sleep 6
    if [ -z "$ks_ip" ]; then
      vchk "tunnel down -> traffic BLOCKED, no ISP fallback" ok
    else
      vchk "tunnel down -> LEAKED to $ks_ip" bad
    fi
    echo "  (tunnel restored)"
  else
    printf '  \033[33m!\033[0m kill switch not exercised — re-run with: %s vpn --killswitch\n' "$0"
  fi

  echo
  [ "$vfail" -eq 0 ] && echo "PASS — VPN range egresses through Surfshark and stays permeable to TRUSTED." \
                     || echo "FAIL — $vfail check(s) wrong."
  exit "$vfail"
fi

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
want "ping MikroTik 10.10.0.3"    blocked ping -c2 -W2 10.10.0.3
want "ping Pi-hole 1 10.10.0.105" blocked ping -c2 -W2 10.10.0.105
want "ping Pi-hole 2 10.10.0.106" blocked ping -c2 -W2 10.10.0.106
want "ping ISP rtr 192.168.100.1" blocked ping -c2 -W2 192.168.100.1
want "Proxmox GUI 10.10.0.2:8006" blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.2/8006'
want "MikroTik SSH 10.10.0.3:22"  blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.3/22'
want "MikroTik winbox :8291"      blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.3/8291'
want "OPNsense GUI $GW:443"       blocked timeout 4 bash -c "echo > /dev/tcp/$GW/443"
want "OPNsense SSH $GW:22"        blocked timeout 4 bash -c "echo > /dev/tcp/$GW/22"
want "OPNsense GUI 10.10.0.1:443" blocked timeout 4 bash -c 'echo > /dev/tcp/10.10.0.1/443'

echo
echo "-- DNS may only come from the gateway --"
want "DNS to Pi-hole 10.10.0.105" blocked dig +short +time=2 +tries=1 example.com @10.10.0.105
want "DNS to Pi-hole 10.10.0.106" blocked dig +short +time=2 +tries=1 example.com @10.10.0.106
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

if [[ -z "${MTK_HOST:-}" ]] || ! nc -z -w 3 "$MTK_HOST" 22 >/dev/null 2>&1; then
  echo "  MikroTik unreachable — layer 2 NOT verified"
  total_fails=$((total_fails + 1))
else
  mtk() {
    ssh -i "${MTK_KEY/#\~/$HOME}" -o "ProxyCommand=nc %h %p" -o BatchMode=yes \
      -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
      -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedKeyTypes=+ssh-rsa \
      -o ConnectTimeout=10 "$MTK_USER@$MTK_HOST" "$1" < /dev/null
  }

  ports=$(mtk ':foreach p in=[/interface bridge port find] do={:put ([/interface bridge port get $p interface] . " " . [/interface bridge port get $p pvid] . " " . [:tostr [/interface bridge port get $p horizon]] . " " . [:tostr [/interface bridge port get $p ingress-filtering]] . " " . [:tostr [/interface bridge port get $p frame-types]])}' | tr -d '\r')

  filtering=$(mtk ':put [/interface bridge get [find name=bridge1] vlan-filtering]' | tr -d '\r')
  fwd=$(mtk ':put [/interface wireless get wlan1 default-forwarding]' | tr -d '\r')
  # every interface that exists, so a port added later cannot go unnoticed
  all_ifaces=$(mtk ':foreach i in=[/interface find where type="ether" || type="wlan"] do={:put [/interface get $i name]}' | tr -d '\r' | sort)
  bridged=$(echo "$ports" | awk '{print $1}' | sort)

  chk() { # chk <label> <condition-result 0/1>
    if [ "$2" -eq 0 ]; then printf '  %-40s ✓\n' "$1"
    else printf '  %-40s ✗\n' "$1"; total_fails=$((total_fails+1)); fi
  }

  [ "$filtering" = "true" ]; chk "bridge vlan-filtering enabled" $?
  [ "$fwd" = "false" ];     chk "wlan1 client isolation (default-forwarding)" $?

  missing=$(comm -23 <(echo "$all_ifaces") <(echo "$bridged"))
  [ -z "$missing" ]; chk "every interface is a bridge port" $?
  [ -n "$missing" ] && echo "      unassigned: $(echo "$missing" | tr '\n' ' ')"

  while read -r name pvid horizon ingress frames; do
    [ -z "$name" ] && continue
    if [ "$name" = "ether5" ]; then
      # the uplink: untagged VLAN 10 for management, tagged VLAN 30 for IoT
      [ "$pvid" = "10" ] && [ "$ingress" = "true" ]
      chk "trunk $name pvid=10 ingress-filtering" $?
    else
      # every other port is an IoT access port: isolated from its peers, and
      # forbidden from asserting a VLAN tag of its own
      [ "$pvid" = "30" ] && [ "$horizon" = "1" ] && [ "$ingress" = "true" ] \
        && [ "$frames" = "admit-only-untagged-and-priority-tagged" ]
      chk "access $name pvid=30 horizon ingress frames" $?
    fi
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
