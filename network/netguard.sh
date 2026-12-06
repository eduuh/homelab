#!/usr/bin/env bash
#
# netguard: is anyone on the network who should not be, and is any way in open?
# Runs ON the Proxmox host from cron every 15 minutes (nethealth is daily, too
# slow to notice someone showing up). Pushes to the same ntfy topic as nethealth,
# but only on CHANGE: a new unknown device/node, a check going red, or one
# recovering. A guard that pages every 15 minutes about the same thing gets muted.
#
#   netguard              run every check, print results, notify on change
#   netguard unknown      list devices/nodes not on the approved list
#   netguard approve      approve everything currently unknown (review first!)
#   netguard approve <mac|ts:name|wg:key> [note]
#
# Approved list: /etc/netguard/known (one item per line, "<id> <note>"). Kept on
# the host, not in git: this repo is public and it is an inventory of the house.
#
# Deploy: ./network/deploy-netguard.sh

set -uo pipefail

ETC=/etc/netguard
STATE=/var/lib/netguard
KNOWN=$ETC/known
mkdir -p "$ETC" "$STATE"
touch "$KNOWN" "$STATE/alerted" "$STATE/status"

# -n: never read stdin. Without it the first ssh swallows the rest of any script
# piped into a shell that calls netguard.
# OPNsense's host key is pinned (deploy-netguard.sh writes it once). Every check
# trusts what OPNsense reports, so a box impersonating it must fail, not pass.
SSH="ssh -n -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$ETC/known_hosts \
     -o LogLevel=ERROR -o ConnectTimeout=8"
# OPNsense's root shell is csh; every command goes through /bin/sh (see nethealth).
opn() { $SSH -i /root/.ssh/id_ed25519 root@10.10.0.1 "/bin/sh -c $(printf '%q' "$1")" 2>/dev/null; }
tcp() { timeout 3 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }

# The IOT probe uses a static address outside Kea's pool. Its MAC is NOT
# exempted from the unknown-device check (this repo is public, so an intruder
# could borrow it): the inventory is read before the probe runs, and the probe's
# ARP entry is deleted afterwards.
PROBE_MAC=02:6e:67:00:00:30
PROBE_IP=10.30.0.250

# -- who is here ----------------------------------------------------------------
# id<TAB>detail. MACs from ARP on every inside interface plus unexpired Kea leases
# (a device asleep right now still holds a lease), Tailscale nodes, WireGuard peers.
# Hostnames come from the devices themselves (DHCP option 12), so an intruder
# chooses them. Each field is cleaned on its own (no tab or newline survives, so
# a hostname cannot forge a second record), and a record whose id is not a MAC,
# ts:<name> or wg:<key> is dropped - otherwise `approve` could pre-approve a
# forged id.
clean() { tr -cd '[:alnum:] ._:/+=()-' | cut -c1-120; }
inventory() {
  inventory_raw | while IFS=$'\t' read -r id detail; do
    id=$(printf '%s' "$id" | clean); detail=$(printf '%s' "$detail" | clean)
    [[ "$id" =~ ^([0-9a-f]{2}:){5}[0-9a-f]{2}$|^ts:[A-Za-z0-9._-]+$|^wg:[A-Za-z0-9+/]{43}=$ ]] || continue
    printf '%s\t%s\n' "$id" "$detail"
  done
}
inventory_raw() {
  opn "arp -an" | awk '$4 ~ /^([0-9a-f][0-9a-f]:){5}[0-9a-f][0-9a-f]$/ && $6 ~ /^(vtnet0|vlan01|vtnet1)$/ {gsub(/[()]/,"",$2); print $4"\t"$2" on "$6}'
  local now; now=$(date +%s)
  opn "cat /var/db/kea/kea-leases4.csv" | awk -F, -v now="$now" \
    'NR>1 && $5>now && $2 ~ /^([0-9a-f][0-9a-f]:){5}[0-9a-f][0-9a-f]$/ {h=$9; gsub(/[^A-Za-z0-9._-]/,"",h); print $2"\t"$1" lease "(h==""?"(no name)":h)}'
  opn "tailscale status" | awk '$1 ~ /^100\./ && $2 != "opnsense" {print "ts:"$2"\t"$4" "$1}'
  opn "for i in \$(wg show interfaces); do wg show \$i peers | awk -v i=\$i '{print \"wg:\" \$1 \"\t\" i \" peer\"}'; done"
}
unknown() {
  inventory | sort -u -t$'\t' -k1,1 | while IFS=$'\t' read -r id detail; do
    # First field only, exactly: a substring match let one entry's note
    # approve a different device.
    awk -v id="${id,,}" 'tolower($1)==id {f=1} END {exit !f}' "$KNOWN" || printf '%s\t%s\n' "$id" "$detail"
  done
}

case "${1:-}" in
  unknown) unknown; exit 0 ;;
  approve)
    if [ -n "${2:-}" ]; then echo "$2 ${3:-approved $(date +%F)}" | clean >> "$KNOWN"; echo "approved $2"
    else unknown | while IFS=$'\t' read -r id detail; do echo "$id $detail (approved $(date +%F))" >> "$KNOWN"; echo "approved $id  $detail"; done
    fi
    exit 0 ;;
esac

results=()
add() { results+=("$1|$2|$3"); }   # add <check> <ok|fail> <detail>

# Most checks below count bad things on OPNsense. If ssh fails they count zero and
# pass, so without this guard a dead link would read as "all secure".
if [ "$(opn 'echo up')" != up ]; then
  add opnsense.reachable fail "cannot ssh to OPNsense - every firewall check is blind"
  OPN=0
else
  add opnsense.reachable ok ""
  OPN=1
fi

if [ $OPN = 1 ]; then
# An empty inventory makes every device look approved. The house always has the
# firewall, Proxmox, Pi-holes and Home Assistant, so fewer than 5 is a broken read.
inv=$(inventory | grep -c .)
[ "$inv" -ge 5 ] && add inventory.readable ok "$inv items" \
  || add inventory.readable fail "only $inv items read - unknown-device detection is blind"

# -- ways in from the internet ----------------------------------------------------
n=$(opn "pfctl -sn" | grep -c '^rdr')
[ "$n" -eq 0 ] && add wan.port_forwards ok "" || add wan.port_forwards fail "$n port-forward (rdr) rule(s) on OPNsense"
n=$(opn "pfctl -sr" | grep -E '^pass in .* on igc0 ' | grep -vcE 'bootpc|bootps|dhcpv6')
[ "$n" -eq 0 ] && add wan.pass_rules ok "" || add wan.pass_rules fail "$n non-DHCP pass rule(s) on the WAN"
opn "pgrep -q miniupnpd" && add wan.upnp fail "miniupnpd (UPnP) is running - devices can open ports" || add wan.upnp ok ""
# No global IPv6 inside means no device is directly addressable from the internet.
v6=$(opn "for i in vtnet0 vlan01 vtnet1; do ifconfig \$i | grep inet6 | grep -v fe80; done" | grep -c inet6)
[ "$v6" -eq 0 ] && add wan.no_global_ipv6 ok "" || add wan.no_global_ipv6 fail "global IPv6 on an inside interface - check WAN rules for inet6"

# -- admin logins from outside the LAN ---------------------------------------------
# Logins from IOT, OFFICE, Tailscale or the WAN were never expected. Only the last
# 20 minutes, so each login is reported once.
since=$(date -u -d '-20 min' +%Y-%m-%dT%H:%M)
# sshd logs "Accepted publickey for root from 1.2.3.4"; the web GUI logs
# "successful login for user 'root' from: 1.2.3.4".
odd=$(opn "grep -hE 'Accepted|successful login' /var/log/audit/latest.log" | awk -v s="$since" 'substr($2,1,16) >= s' \
      | grep -oE "(for [^ ]+|user '[^']+') from:? [0-9a-fA-F:.]+" | grep -vE 'from:? 10\.10\.0\.' | sort -u | tr '\n' ';')
[ -z "$odd" ] && add login.outside_lan ok "" || add login.outside_lan fail "OPNsense login from outside the LAN: $odd"
fi

# -- the IoT walls, tested with packets, not config ---------------------------------
# LAN -> IoT: only Home Assistant gets in; the rest of the LAN gets the TV's cast
# ports. Proxmox is on the LAN and routes to IOT via the firewall, so it is a fair
# tester. Cast :8009 is the control: if the TV is off, nothing here proves anything.
if tcp 10.30.0.36 8009; then
  leak=""; tcp 10.30.0.36 5555 && leak="$leak TV-ADB:5555"
  tcp 10.30.0.36 22 && leak="$leak TV:22"
  for h in 10.30.0.30 10.30.0.31 10.30.0.32 10.30.0.33 10.30.0.102; do tcp $h 6668 && leak="$leak $h:6668"; done
  [ -z "$leak" ] && add iot.lan_cannot_reach ok "" || add iot.lan_cannot_reach fail "LAN reaches IoT:$leak"
else
  add iot.lan_cannot_reach ok "TV off, not tested"
fi

# IoT -> anything inside: from a namespace on VLAN 30, so the probe has no other
# path out. 10.30.0.1:53 must answer (control); the inside must not.
# Inventory first: the probe below briefly adds its own MAC to OPNsense's ARP.
new=$(unknown)

ns=ngchk; ip netns del $ns 2>/dev/null; ip link del ng.30 2>/dev/null
if ip link add link vmbr0 name ng.30 address $PROBE_MAC type vlan id 30 2>/dev/null; then
  ip netns add $ns; ip link set ng.30 netns $ns
  ip netns exec $ns ip link set lo up; ip netns exec $ns ip link set ng.30 up
  ip netns exec $ns ip addr add $PROBE_IP/24 dev ng.30
  ip netns exec $ns ip route add default via 10.30.0.1
  sleep 2
  if ip netns exec $ns bash -c "exec 3<>/dev/tcp/10.30.0.1/53" 2>/dev/null; then
    leak=""
    for t in 10.10.0.1:443 10.10.0.1:22 10.10.0.2:22 10.10.0.2:8006 10.10.0.52:80 10.10.0.100:22 10.20.0.1:443 192.168.100.1:80; do
      ip netns exec $ns timeout 3 bash -c "exec 3<>/dev/tcp/${t%:*}/${t#*:}" 2>/dev/null && leak="$leak $t"
    done
    [ -z "$leak" ] && add iot.cannot_reach_inside ok "" || add iot.cannot_reach_inside fail "IoT reaches:$leak"
  else
    add iot.cannot_reach_inside fail "probe could not reach the IOT gateway - test is blind"
  fi
  ip netns del $ns 2>/dev/null; ip link del ng.30 2>/dev/null
  [ $OPN = 1 ] && opn "arp -d $PROBE_IP" >/dev/null
else
  add iot.cannot_reach_inside fail "could not create the VLAN 30 probe interface"
fi

# -- rules that must stay loaded ----------------------------------------------------
if [ $OPN = 1 ]; then
rules=$(opn "pfctl -sr")
miss=""
for want in "on vtnet0 inet from any to 10.30.0.0/24" "on tailscale0 inet from any to 10.30.0.0/24" \
            "on vtnet1 inet from any to 10.30.0.0/24" "from 10.30.0.36 to <tcl_cloud>"; do
  grep -qF "$want" <<< "$rules" || miss="$miss [$want]"
done
[ -z "$miss" ] && add rules.loaded ok "" || add rules.loaded fail "missing block rule(s):$miss"
n=$(opn "pfctl -ss" | grep -F '(10.30.0.36:' | grep -cE -- '-> (8\.219|8\.222|47\.2(3[6-9]|4[0-3]))\.')
[ "$n" -eq 0 ] && add tcl.no_connections ok "" || add tcl.no_connections fail "TV has $n connection(s) to TCL's cloud"
fi

# -- Pi-hole telemetry blocks --------------------------------------------------------
bad=""
for s in 10.10.0.105 10.10.0.106; do
  for d in on-hwmsg-ds-o.api.leiniao.com ire-dsu.shalltry.com; do
    a=$(dig +short +time=3 +tries=1 "$d" "@$s" | tail -1)
    [ "$a" = "0.0.0.0" ] || bad="$bad $d@$s=${a:-none}"
  done
done
[ -z "$bad" ] && add dns.telemetry_blocked ok "" || add dns.telemetry_blocked fail "not blocked:$bad"

# -- report, and notify only on change -------------------------------------------------
msg=""
while IFS=$'\t' read -r id detail; do
  [ -z "$id" ] && continue
  echo "NEW    $id  $detail"
  grep -qxF "$id" "$STATE/alerted" || { msg+="NEW: $id ($detail)"$'\n'; echo "$id" >> "$STATE/alerted"; }
done <<< "$new"

fails=0
: > "$STATE/status.new"
for r in "${results[@]}"; do
  IFS='|' read -r check status detail <<< "$r"
  printf '%-4s   %-26s %s\n' "$status" "$check" "$detail"
  echo "$check $status" >> "$STATE/status.new"
  [ "$status" = fail ] && fails=$((fails+1))
  was=$(awk -v c="$check" '$1==c {print $2}' "$STATE/status")
  if [ "$status" = fail ] && [ "$was" != fail ]; then msg+="FAIL $check: $detail"$'\n'
  elif [ "$status" = ok ] && [ "$was" = fail ]; then msg+="fixed: $check"$'\n'; fi
done
mv "$STATE/status.new" "$STATE/status"
echo "$(date -Is) fails=$fails unknown=$(grep -c . <<< "$new")" >> /var/log/netguard.log

TOPIC_FILE=/etc/nethealth/ntfy-topic
if [ -n "$msg" ] && [ -s "$TOPIC_FILE" ]; then
  curl -s -o /dev/null --max-time 15 -H "Title: homelab netguard" -H "Priority: high" -H "Tags: rotating_light" \
    --data-binary "$msg" "https://ntfy.sh/$(cat "$TOPIC_FILE")" || echo "ntfy push failed" >&2
fi
[ "$fails" -eq 0 ] && [ -z "$new" ]
