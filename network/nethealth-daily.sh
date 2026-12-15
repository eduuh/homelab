#!/usr/bin/env bash
#
# Daily network health check. Runs ON the Proxmox host, from cron.
#
# Deliberately lives here rather than on the laptop: a check that only runs when
# a laptop lid is open cannot see the 3am outage, which is the one you actually
# want to know about. Proxmox is the only thing in this house that is always on
# and can reach every other device.
#
# Emits one JSON file per day to /var/log/nethealth/, and when any check fails
# pushes the failures to a phone via ntfy.sh. The laptop-side collector it used
# to rely on (a bn job) is gone, and for months failures sat in JSON that nobody
# read - Pi-hole 1 was down and the cluster dead without a single alert.
#
# The ntfy topic is the only secret: anyone who knows it can read the alerts.
# It lives in /etc/nethealth/ntfy-topic (mode 600) and in 1Password, never here.
#
# Deploy:  ./network/deploy-nethealth.sh
# Manual:  ssh root@10.10.0.2 /usr/local/bin/nethealth

set -uo pipefail

LOGDIR=/var/log/nethealth
mkdir -p "$LOGDIR"
DAY=$(date +%Y-%m-%d)
STAMP=$(date -Is)
OUT="$LOGDIR/$DAY.json"

SSH="ssh -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
     -o LogLevel=ERROR -o ConnectTimeout=8"
# OPNsense's root shell is csh, which does not understand `2>/dev/null` or `|&`
# and fails with "Ambiguous output redirect". Every remote command must be
# handed to /bin/sh explicitly. Skipping this makes checks fail silently and
# look like the network is broken when it is the shell that is wrong.
opn() { $SSH -i /root/.ssh/id_ed25519 root@10.10.0.1 "/bin/sh -c $(printf '%q' "$1")" 2>/dev/null; }
# The hEX (RB750Gr3) replaced the RB2011. nethealth logs in as a READ-ONLY
# `nethealth` user with Proxmox's own key: an unattended cron job has no
# 1Password agent to sign with.
mtk() { $SSH -i /root/.ssh/id_ed25519_hex nethealth@10.10.0.100 "$1" 2>/dev/null; }

results=()
add() { # add <id> <ok|fail> <detail>
  results+=("{\"check\":\"$1\",\"status\":\"$2\",\"detail\":\"${3//\"/\'}\"}")
}
probe() { # probe <id> <detail-on-fail> <command...>
  local id=$1 detail=$2; shift 2
  if "$@" >/dev/null 2>&1; then add "$id" ok ""; else add "$id" fail "$detail"; fi
}

# -- reachability -------------------------------------------------------------
for e in "10.10.0.1:opnsense" "10.10.0.100:mikrotik" "10.10.0.105:pihole1" "10.10.0.106:pihole2"; do
  probe "reach.${e##*:}" "${e%%:*} not responding" ping -c2 -W2 "${e%%:*}"
done
probe "reach.internet" "no HTTPS egress" curl -sf -o /dev/null --max-time 12 https://example.com

# -- DNS: every resolver must actually answer, not merely be running ----------
for s in 10.10.0.1 10.10.0.105 10.10.0.106; do
  probe "dns.$s" "$s did not resolve" dig +short +time=4 +tries=1 wikipedia.org "@$s"
done
[ -n "$(opn 'drill -Q wikipedia.org @10.30.0.1')" ] \
  && add dns.iot ok "" || add dns.iot fail "IOT resolver silent"

# -- Split-horizon: resolvers must answer LOCALLY for eduuh.com --------------
# The check above proves a resolver REPLIES. It does not prove the reply is
# right, and that distinction cost an afternoon.
#
# On 23 Aug homepage.eduuh.com resolved to Cloudflare on both Pi-holes for
# hours. dnsmasq had cached an upstream CNAME from before the
# `address=/eduuh.com/10.10.0.54` rule existed, and serve-stale
# (`[dns.cache] optimizer`) kept handing that expired answer back in preference
# to the config. Every resolver was up, fast, and answering wikipedia.org
# correctly the entire time, so every check here stayed green while the
# dashboard was simply unreachable. `pihole restartdns` does not fix it either -
# it reloads lists without restarting FTL, so the cache survives. Only
# `systemctl restart pihole-FTL` clears it.
#
# So: assert the ANSWER, not the reply.
VIP=10.10.0.54
for s in 10.10.0.105 10.10.0.106; do
  bad=""
  for h in homepage.eduuh.com longhorn.eduuh.com images.eduuh.com; do
    a=$(dig +short +time=4 +tries=1 "$h" "@$s" 2>/dev/null | grep -E '^[0-9]+\.' | head -1)
    [ "$a" = "$VIP" ] || bad="$bad $h=${a:-none}"
  done
  [ -z "$bad" ] \
    && add "dns.split_horizon.$s" ok "" \
    || add "dns.split_horizon.$s" fail "$s answers non-locally for:$bad"
done

# -- DHCP: take a real lease on the IOT VLAN ---------------------------------
# The only honest DHCP test. Kea has run happily while refusing its config.
lease=""
if ip link add link vmbr0 name nh.30 type vlan id 30 2>/dev/null; then
  ip netns add nhchk 2>/dev/null
  ip link set nh.30 netns nhchk 2>/dev/null
  ip netns exec nhchk ip link set lo up 2>/dev/null
  ip netns exec nhchk ip link set nh.30 up 2>/dev/null
  ip netns exec nhchk timeout 20 dhclient -1 nh.30 >/dev/null 2>&1
  lease=$(ip netns exec nhchk ip -4 -br addr show nh.30 2>/dev/null | awk '{print $3}')
  pkill -x dhclient 2>/dev/null; sleep 1
  ip netns del nhchk 2>/dev/null; ip link del nh.30 2>/dev/null
fi
[ -n "$lease" ] && add dhcp.iot ok "$lease" || add dhcp.iot fail "no lease on VLAN 30"

# -- privacy: DNS must never leave in the clear -------------------------------
# grep -c "IP", not wc -l: with zero packets the pipeline still emits one empty
# line, so wc reports 1 and the check cries leak every single day. A monitor
# that false-alarms daily is a monitor you stop reading.
leaked=$(opn 'timeout 12 tcpdump -i igc0 -nn -c 50 "port 53" 2>/dev/null | grep -c "IP "' | tr -dc '0-9')
[ "${leaked:-1}" -eq 0 ] && add privacy.dns_cleartext ok "" \
  || add privacy.dns_cleartext fail "$leaked cleartext DNS packets on WAN"
opn 'grep -q forward-tls-upstream /var/unbound/etc/dot.conf' \
  && add privacy.dot ok "" || add privacy.dot fail "DoT not configured"

# -- VPN tunnel ----------------------------------------------------------------
# The kill switch blocks the vpn_clients range when this gateway is down, so a
# dead tunnel means those hosts have no internet at all. Worth knowing before
# someone reports "the TV is broken".
gw=$(opn "configctl interface gateways status" | grep -o '\"name\":\"SURFSHARK_GW\"[^}]*' | grep -o '\"status_translated\":\"[A-Za-z]*\"' | cut -d'"' -f4)
[ "$gw" = "Online" ] && add vpn.tunnel ok "SURFSHARK_GW online" \
  || add vpn.tunnel fail "Surfshark tunnel is ${gw:-unknown} — vpn_clients have no internet (kill switch)"
hs=$(opn '/usr/bin/wg show wg0 latest-handshakes' | awk '{print $2}')
now=$(date +%s)
if [ -n "$hs" ] && [ "$hs" -gt 0 ] && [ $((now - hs)) -lt 300 ]; then
  add vpn.handshake ok "$((now - hs))s ago"
else
  add vpn.handshake fail "no WireGuard handshake in the last 5 minutes"
fi

# -- VPN clients: is anything in the range, and is it really tunnelled? -------
# A host can sit in vpn_clients and still leave via the ISP — that is exactly
# what happened when the gateway monitor was broken: the alias looked right, the
# TV looked configured, and every packet went out the ISP. So check the actual
# NAT source of live states, not the config.
members=$(opn "pfctl -t vpn_clients -T show" | tr -d ' \r' | grep -c . )
tun_states=$(opn "pfctl -ss" | grep -c '10\.14\.0\.2')
# Only count hosts that are CURRENTLY live in ARP. States linger for addresses
# nobody uses any more — a device that moved leaves dozens behind — and counting
# those reported "50 leaking" when the real answer was one straggler.
live_vpn=$(opn "arp -an | grep vtnet0" | grep -oE '10\.10\.0\.(2(0[89]|1[0-9]|2[0-3]))' | sort -u)
isp_leak=0
for h in $live_vpn; do
  n=$(opn "pfctl -ss | grep '($h'" | grep -c '192.168.100.21')
  isp_leak=$((isp_leak + n))
done
if [ "${members:-0}" -eq 0 ]; then
  add vpn.clients ok "no hosts in the tunnel range"
elif [ "${tun_states:-0}" -gt 0 ]; then
  add vpn.clients ok "$tun_states states via the tunnel"
else
  add vpn.clients fail "hosts are in vpn_clients but NOTHING is using the tunnel — check SURFSHARK_GW"
fi
# A couple of stragglers is normal (long-lived TCP that pf will not tear down);
# a large number means policy routing is not taking effect.
[ "${isp_leak:-0}" -lt 5 ] && add vpn.no_leak ok "${isp_leak:-0} straggler state(s) on the ISP path" \
  || add vpn.no_leak fail "$isp_leak VPN-range states are leaving via the ISP, not the tunnel"

# The monitor target needs its own route or dpinger measures the wrong path and
# reports a healthy tunnel as Offline — which silently disables policy routing.
opn "netstat -rn -f inet | grep -q '^1\.1\.1\.1'" \
  && add vpn.monitor_route ok "" \
  || add vpn.monitor_route fail "no host route for the gateway monitor — SURFSHARK_GW will read Offline"

# -- Home Assistant ------------------------------------------------------------
# On port 80, not 8123 — :8123 redirects there, so probing 8123 for a 200 reads
# as "down" on a perfectly healthy install.
probe "ha.reachable" "Home Assistant not answering on 10.10.0.52" \
  curl -sf -o /dev/null --max-time 12 "http://10.10.0.52/"
# The Zigbee stick is passed through by USB id. If it is ever unplugged, or the
# host claims it after a reboot, every Zigbee device silently stops responding
# and HA gives no obvious clue why.
zig=$(ssh -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=8 \
      -i /root/.ssh/id_ed25519 root@127.0.0.1 true 2>/dev/null; \
      qm monitor 102 2>/dev/null <<< 'info usb' | grep -ci 'skyconnect')
[ "${zig:-0}" -ge 1 ] && add ha.zigbee ok "SkyConnect attached" \
  || add ha.zigbee fail "Zigbee stick not attached to VM 102 — Zigbee devices will be dead"

# -- attack surface -----------------------------------------------------------
for p in 443 53; do
  if opn "timeout 4 nc -z 192.168.100.21 $p"; then
    add "surface.wan_$p" fail "port $p open on the WAN address"
  else
    add "surface.wan_$p" ok ""
  fi
done

# -- switch policy: config drift on the hEX ------------------------------------
# One trunk from OPNsense (via an unmanaged switch) carries LAN untagged + IoT
# VLAN 30; the hEX splits it. A port left in the wrong role fails quietly - an
# uplink in a LAN-only port kept every IoT device offline without any error.
# Parsed in shell rather than as a RouterOS loop: multi-line :foreach over ssh
# returns mangled output, which once reported "161126152142152 ports drifted".
declare -A want_pvid=([ether1]=1 [ether2]=1 [ether3]=1 [ether4]=30 [ether5]=30)
ports=$(mtk ':foreach p in=[/interface bridge port find] do={:put ([/interface bridge port get $p interface] . " " . [/interface bridge port get $p pvid] . " " . [:tostr [/interface bridge port get $p ingress-filtering]])}' | tr -d '\r')
drifted=""
while read -r pname ppvid pingf; do
  [ -z "$pname" ] && continue
  [ -n "${want_pvid[$pname]:-}" ] || continue
  if [ "$ppvid" != "${want_pvid[$pname]}" ] || [ "$pingf" != "true" ]; then
    drifted="${drifted} $pname(pvid=$ppvid,ingress=$pingf)"
  fi
done <<< "$ports"
# RouterOS prints lists semicolon-separated: "ether1;ether3".
tagged=$(mtk ':put [/interface bridge vlan get [find vlan-ids=30] tagged]' | tr -d '\r\n ' | tr ';' ',')
case ",$tagged," in *,ether1,*) ;; *) drifted="$drifted ether1-not-tagged-vlan30";; esac
case ",$tagged," in *,ether3,*) ;; *) drifted="$drifted ether3-not-tagged-vlan30";; esac
if [ -z "$ports" ]; then add switch.port_policy fail "no response from the hEX"
elif [ -z "$drifted" ]; then add switch.port_policy ok ""
else add switch.port_policy fail "drifted:$drifted"; fi
vf=$(mtk ':put [/interface bridge get [find name=bridgeLocal] vlan-filtering]' | tr -d '\r\n ')
[ "$vf" = "true" ] && add switch.vlan_filtering ok "" \
  || add switch.vlan_filtering fail "vlan-filtering is ${vf:-unknown}"

# -- stale config: every address referenced must answer -----------------------
# The failure mode of this network. A reservation for a retired subnet once made
# Kea refuse its whole config while looking healthy.
# Pool boundaries are ranges, not hosts; read them from Kea itself rather than
# hardcoding them (the LAN pool ends at .199 and the list here once said .200).
pools=" $(opn "grep -E '\"pool\"' /usr/local/etc/kea/kea-dhcp4.conf | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+'" | tr '\n' ' ') "
stale=0
for ip in $(opn "grep -oE '(10|172|192)\.[0-9]+\.[0-9]+\.[0-9]+' /usr/local/etc/kea/kea-dhcp4.conf | sort -u"); do
  case "$ip" in *.0|*.255) continue ;; esac
  case "$pools" in *" $ip "*) continue ;; esac
  ping -c1 -W2 "$ip" >/dev/null 2>&1 || { stale=$((stale+1)); staleips="${staleips:-} $ip"; }
done
[ "$stale" -eq 0 ] && add config.no_stale_refs ok "" \
  || add config.no_stale_refs fail "dead addresses in Kea config:${staleips:-}"

# -- capacity -----------------------------------------------------------------
freemb=$(opn "sysctl -n hw.pagesize vm.stats.vm.v_free_count | tr '\n' ' ' | awk '{printf \"%d\", (\$1*\$2)/1048576}'")
[ "${freemb:-0}" -gt 150 ] && add capacity.opnsense_mem ok "${freemb}MB free" \
  || add capacity.opnsense_mem fail "OPNsense low memory: ${freemb}MB"
diskpct=$(df --output=pcent / | tail -1 | tr -dc '0-9')
[ "${diskpct:-100}" -lt 85 ] && add capacity.pve_disk ok "${diskpct}%" \
  || add capacity.pve_disk fail "Proxmox root disk ${diskpct}% full"

# -- Longhorn backups land here, so judge them here -----------------------------
# Checked from Proxmox, not from the cluster, on purpose: the cluster sat dead for
# 80 days (2026-09-10 to 2026-11-30) and its own alerting died with it. The
# daily-backup job runs at 02:00 UTC; anything older than 26h means it stopped.
# The store is on station's HDD; Proxmox mounts it as storage pve-dump-alt.
# A hard NFS mount hangs while station is off, hence the timeouts.
BACKUPSTORE=/mnt/pve/pve-dump-alt/backupstore
fresh=$(timeout 120 find "$BACKUPSTORE" -name 'backup_*.cfg' -mmin -1560 2>/dev/null | wc -l)
newest=$(timeout 120 find "$BACKUPSTORE" -name 'backup_*.cfg' -printf '%TY-%Tm-%Td %TH:%TM\n' 2>/dev/null | sort | tail -1)
[ "$fresh" -gt 0 ] && add backup.longhorn_fresh ok "$fresh backups in 26h" \
  || add backup.longhorn_fresh fail "no Longhorn backup in 26h (newest: ${newest:-none})"

# -- emit ---------------------------------------------------------------------
fails=$(printf '%s\n' "${results[@]}" | grep -c '"status":"fail"')
{
  printf '{"date":"%s","stamp":"%s","failures":%s,"checks":[' "$DAY" "$STAMP" "$fails"
  printf '%s' "$(IFS=,; echo "${results[*]}")"
  printf ']}\n'
} > "$OUT"

# keep a rolling quarter of history; enough to see drift, small enough to ignore
find "$LOGDIR" -name '*.json' -mtime +90 -delete 2>/dev/null

# -- notify: only failures, so a push always means "look at this" --------------
TOPIC_FILE=/etc/nethealth/ntfy-topic
if [ "$fails" -gt 0 ] && [ -s "$TOPIC_FILE" ]; then
  msg=$(printf '%s\n' "${results[@]}" | grep '"status":"fail"' \
        | sed -E 's/.*"check":"([^"]*)".*"detail":"([^"]*)".*/- \1: \2/')
  curl -s -o /dev/null --max-time 15 \
    -H "Title: homelab: $fails check(s) failing" -H "Priority: high" -H "Tags: warning" \
    -d "$msg" "https://ntfy.sh/$(cat "$TOPIC_FILE")" \
    || echo "ntfy push failed" >&2
fi

echo "$OUT ($fails failures)"
[ "$fails" -eq 0 ]
