#!/usr/bin/env bash
#
# netguard: is anyone on the network who should not be, and is any way in open?
# Runs on the Proxmox host from cron and pushes to the nethealth ntfy topic, only
# on change: a new unknown device/node, a check going red, or one recovering.
#
#   netguard              run every check, print results, notify on change
#   netguard unknown      list devices/nodes not on the approved list
#   netguard approve      approve everything currently unknown (review first!)
#   netguard approve <mac|ts:name|wg:key> [note]
#
# Everything specific to this house (addresses, ports, interfaces, rules to
# expect) lives in /etc/netguard/netguard.conf on the host, as does the approved
# list. This repo is public; neither belongs in it.
#
# Deploy: ./network/deploy-netguard.sh

set -uo pipefail

ETC=/etc/netguard
STATE=/var/lib/netguard
KNOWN=$ETC/known
CONF=$ETC/netguard.conf
TOPIC_FILE=/etc/nethealth/ntfy-topic
mkdir -p "$ETC" "$STATE"
touch "$KNOWN" "$STATE/alerted" "$STATE/status"

notify() {
  [ -s "$TOPIC_FILE" ] || return 0
  curl -s -o /dev/null --max-time 15 -H "Title: homelab netguard" -H "Priority: high" -H "Tags: rotating_light" \
    --data-binary "$1" "https://ntfy.sh/$(cat "$TOPIC_FILE")" || echo "ntfy push failed" >&2
}

if [ ! -s "$CONF" ]; then
  echo "netguard: $CONF missing - nothing is being checked" >&2
  notify "netguard: $CONF missing - nothing is being checked"
  exit 2
fi
# shellcheck source=/dev/null
source "$CONF"

# Never read stdin (a piped caller would lose its script), and the firewall's host
# key is pinned: every check trusts what it reports.
SSH="ssh -n -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$ETC/known_hosts \
     -o LogLevel=ERROR -o ConnectTimeout=8"
# The firewall's root shell is csh; every command goes through /bin/sh.
opn() { $SSH -i /root/.ssh/id_ed25519 "root@$OPN_HOST" "/bin/sh -c $(printf '%q' "$1")" 2>/dev/null; }
tcp() { timeout 3 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }

# -- who is here ------------------------------------------------------------------
# Hostnames are chosen by the devices themselves. Each field is cleaned on its own
# so none can forge a second record, and only MAC, ts:<name> or wg:<key> ids count.
clean() { tr -cd '[:alnum:] ._:/+=()-' | cut -c1-120; }
inventory() {
  inventory_raw | while IFS=$'\t' read -r id detail; do
    id=$(printf '%s' "$id" | clean); detail=$(printf '%s' "$detail" | clean)
    [[ "$id" =~ ^([0-9a-f]{2}:){5}[0-9a-f]{2}$|^ts:[A-Za-z0-9._-]+$|^wg:[A-Za-z0-9+/]{43}=$ ]] || continue
    printf '%s\t%s\n' "$id" "$detail"
  done
}
inventory_raw() {
  opn "arp -an" | awk -v ifs="^($INSIDE_IFS)\$" \
    '$4 ~ /^([0-9a-f][0-9a-f]:){5}[0-9a-f][0-9a-f]$/ && $6 ~ ifs {gsub(/[()]/,"",$2); print $4"\t"$2" on "$6}'
  local now; now=$(date +%s)
  opn "cat /var/db/kea/kea-leases4.csv" | awk -F, -v now="$now" \
    'NR>1 && $5>now && $2 ~ /^([0-9a-f][0-9a-f]:){5}[0-9a-f][0-9a-f]$/ {h=$9; gsub(/[^A-Za-z0-9._-]/,"",h); print $2"\t"$1" lease "(h==""?"(no name)":h)}'
  opn "tailscale status" | awk -v self="$TS_SELF" '$1 ~ /^100\./ && $2 != self {print "ts:"$2"\t"$4" "$1}'
  opn "for i in \$(wg show interfaces); do wg show \$i peers | awk -v i=\$i '{print \"wg:\" \$1 \"\t\" i \" peer\"}'; done"
}
unknown() {
  inventory | sort -u -t$'\t' -k1,1 | while IFS=$'\t' read -r id detail; do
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

# Checks below count bad things on the firewall; over a dead link they would count
# zero and pass. So an unreachable firewall is a failure, and those checks skip.
if [ "$(opn 'echo up')" != up ]; then
  add firewall.reachable fail "cannot ssh to the firewall - its checks are blind"
  OPN=0
else
  add firewall.reachable ok ""
  OPN=1
fi

new=""
if [ $OPN = 1 ]; then
inv=$(inventory | grep -c .)
[ "$inv" -ge "$MIN_INVENTORY" ] && add inventory.readable ok "$inv items" \
  || add inventory.readable fail "only $inv items read - unknown-device detection is blind"
# Before the probes: they briefly add their own MAC to the firewall's ARP table.
new=$(unknown)

# -- ways in from the internet ------------------------------------------------------
n=$(opn "pfctl -sn" | grep -c '^rdr')
[ "$n" -eq 0 ] && add wan.port_forwards ok "" || add wan.port_forwards fail "$n port-forward rule(s)"
n=$(opn "pfctl -sr" | grep -E "^pass in .* on $WAN_IF " | grep -vcE 'bootpc|bootps|dhcpv6')
[ "$n" -eq 0 ] && add wan.pass_rules ok "" || add wan.pass_rules fail "$n non-DHCP pass rule(s) on the WAN"
opn "pgrep -q miniupnpd" && add wan.upnp fail "UPnP is running - devices can open ports" || add wan.upnp ok ""
v6=$(opn "for i in $(tr '|' ' ' <<< "$INSIDE_IFS"); do ifconfig \$i | grep inet6 | grep -v fe80; done" | grep -c inet6)
[ "$v6" -eq 0 ] && add wan.no_global_ipv6 ok "" || add wan.no_global_ipv6 fail "global IPv6 inside - check WAN inet6 rules"

# -- admin logins from outside the trusted LAN (last 20 minutes, reported once) -----
since=$(date -u -d '-20 min' +%Y-%m-%dT%H:%M)
odd=$(opn "grep -hE 'Accepted|successful login' /var/log/audit/latest.log" | awk -v s="$since" 'substr($2,1,16) >= s' \
      | grep -oE "(for [^ ]+|user '[^']+') from:? [0-9a-fA-F:.]+" | grep -vE "from:? $TRUSTED_RE" | sort -u | tr '\n' ';')
[ -z "$odd" ] && add login.outside_lan ok "" || add login.outside_lan fail "firewall login from outside the LAN: $odd"
fi

# -- segment walls, tested with packets ------------------------------------------------
# Each test has a control that must answer; without it a blocked result proves nothing.
if tcp "${LAN_CONTROL%:*}" "${LAN_CONTROL#*:}"; then
  leak=""; for t in "${LAN_MUST_NOT_REACH[@]}"; do tcp "${t%:*}" "${t#*:}" && leak="$leak $t"; done
  [ -z "$leak" ] && add segment.lan_to_iot ok "" || add segment.lan_to_iot fail "LAN reaches:$leak"
else
  add segment.lan_to_iot ok "control unreachable, not tested"
fi

ns=ngchk; ip netns del $ns 2>/dev/null; ip link del ng.probe 2>/dev/null
if ip link add link "$PROBE_PARENT" name ng.probe address "$PROBE_MAC" type vlan id "$PROBE_VLAN" 2>/dev/null; then
  ip netns add $ns; ip link set ng.probe netns $ns
  ip netns exec $ns ip link set lo up; ip netns exec $ns ip link set ng.probe up
  ip netns exec $ns ip addr add "$PROBE_CIDR" dev ng.probe
  ip netns exec $ns ip route add default via "$PROBE_GW"
  sleep 2
  if ip netns exec $ns bash -c "exec 3<>/dev/tcp/${PROBE_CONTROL%:*}/${PROBE_CONTROL#*:}" 2>/dev/null; then
    leak=""
    for t in "${IOT_MUST_NOT_REACH[@]}"; do
      ip netns exec $ns timeout 3 bash -c "exec 3<>/dev/tcp/${t%:*}/${t#*:}" 2>/dev/null && leak="$leak $t"
    done
    [ -z "$leak" ] && add segment.iot_to_inside ok "" || add segment.iot_to_inside fail "IoT reaches:$leak"
  else
    add segment.iot_to_inside fail "probe could not reach its control - test is blind"
  fi
  ip netns del $ns 2>/dev/null; ip link del ng.probe 2>/dev/null
  [ $OPN = 1 ] && opn "arp -d ${PROBE_CIDR%/*}" >/dev/null
else
  add segment.iot_to_inside fail "could not create the probe interface"
fi

# -- rules that must stay loaded, and egress that must not happen ----------------------
if [ $OPN = 1 ]; then
rules=$(opn "pfctl -sr")
miss=""
for want in "${REQUIRED_RULES[@]}"; do grep -qF "$want" <<< "$rules" || miss="$miss [$want]"; done
[ -z "$miss" ] && add rules.loaded ok "" || add rules.loaded fail "missing rule(s):$miss"
n=$(opn "pfctl -ss" | grep -F "$FORBIDDEN_SRC" | grep -cE -- "-> ($FORBIDDEN_DST_RE)")
[ "$n" -eq 0 ] && add egress.blocked_dest ok "" || add egress.blocked_dest fail "$n connection(s) to a blocked destination"
fi

# -- DNS blocks ---------------------------------------------------------------------
bad=""
for s in "${DNS_SERVERS[@]}"; do
  for d in "${DNS_MUST_BLOCK[@]}"; do
    a=$(dig +short +time=3 +tries=1 "$d" "@$s" | tail -1)
    [ "$a" = "0.0.0.0" ] || bad="$bad $d@$s=${a:-none}"
  done
done
[ -z "$bad" ] && add dns.blocks ok "" || add dns.blocks fail "not blocked:$bad"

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

[ -n "$msg" ] && notify "$msg"
[ "$fails" -eq 0 ] && [ -z "$new" ]
