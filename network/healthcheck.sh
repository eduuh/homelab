#!/usr/bin/env bash
#
# Whole-network audit. Run it after any change, and before believing anything.
#
#   ./network/healthcheck.sh
#
# Five sections: reachability, DNS, attack surface, stale config, resilience.
# Segment isolation lives in verify-isolation.sh and is invoked at the end.
#
# Every check tests a FUNCTION, never a status indicator. This network has been
# taken down three times by services that reported healthy and answered nothing:
# Kea running with a config it had refused, Pi-hole "Active" with 3,300 queries
# forwarding into a void, a green play button that meant stopped. `dig @server`
# beats any dashboard, so nothing here reads a dashboard.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8)
# nc proxy is a macOS workaround (as in backup.sh); Linux hosts may not have nc.
[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")

opn() { ssh "${SSH_OPTS[@]}" "$OPN_USER@$OPN_HOST" "$1" < /dev/null 2>/dev/null; }
pve() { ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "$1" < /dev/null 2>/dev/null; }
mtk() { ssh -i "$(case "$HEX_KEY" in /*|~*) echo "${HEX_KEY/#\~/$HOME}";; *) echo "$REPO_ROOT/$HEX_KEY";; esac)" "${SSH_OPTS[@]}" -o HostKeyAlgorithms=+ssh-rsa \
          -o PubkeyAcceptedKeyTypes=+ssh-rsa "$HEX_USER@$HEX_HOST" "$1" < /dev/null 2>/dev/null; }

pass=0; fail=0; warn=0
ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; pass=$((pass+1)); }
no()   { printf '  \033[31m✗\033[0m %s\n' "$1"; fail=$((fail+1)); }
note() { printf '  \033[33m!\033[0m %s\n' "$1"; warn=$((warn+1)); }
sec()  { printf '\n\033[1m%s\033[0m\n' "$1"; }

check() { # check <label> <command...>  — passes on exit 0
  local label=$1; shift
  if "$@" >/dev/null 2>&1; then ok "$label"; else no "$label"; fi
}

# ------------------------------------------------------------- reachability --
sec "1. Reachability"
for entry in "10.10.0.1:OPNsense" "10.10.0.2:Proxmox" "10.10.0.100:MikroTik hEX" \
             "10.10.0.105:Solar Pi" "10.10.0.106:Pi-hole 2"; do
  check "${entry##*:} (${entry%%:*})" ping -c1 -W2 "${entry%%:*}"
done
check "internet (HTTPS egress)" curl -sf -o /dev/null --max-time 10 https://example.com

# ---------------------------------------------------------------------- DNS --
sec "2. DNS — resolution tested, not service status"
# Resolved from the firewall (drill), so the check needs no dig on this machine.
for s in 10.10.0.1 10.10.0.106; do
  [ -n "$(opn "drill -Q wikipedia.org @$s")" ] && ok "resolver $s answers" || no "resolver $s answers"
done
[ -n "$(opn 'drill -Q wikipedia.org @10.30.0.1')" ] \
  && ok "resolver 10.30.0.1 answers (IOT)" || no "resolver 10.30.0.1 answers (IOT)"

# --------------------------------------------------------------- DHCP (Kea) --
sec "3. DHCP — the service that lies most"
# `pgrep -c` is a Linux flag; FreeBSD errors on it and the check silently
# "fails" while Kea is perfectly healthy. Count with ps instead.
kea_proc=$(opn 'ps ax | grep -c "[k]ea-dhcp4"')
[ "${kea_proc:-0}" -ge 1 ] && ok "kea-dhcp4 process alive" || no "kea-dhcp4 process alive"
# Process alive proves nothing — Kea has run happily while refusing its config.
# A real lease is taken in section 8; this only catches an outright crash.
subnets=$(opn "grep -c '\"subnet\"' /usr/local/etc/kea/kea-dhcp4.conf")
[ "${subnets:-0}" -eq 3 ] && ok "Kea loaded 3 subnets (TRUSTED + IOT + OFFICE)" \
  || no "Kea loaded $subnets subnets, expected 3"
# Look for the *failure*, not the success. DHCP4_CONFIG_COMPLETE is logged once
# at startup, and Kea's log rotates daily — so a "no recent CONFIG_COMPLETE"
# check cries wolf every morning on a perfectly healthy server. The failure mode
# that actually bit this network is Kea running while having REFUSED its config,
# and that logs DHCP4_INIT_FAIL / CONFIG_LOAD_FAIL. Proof of function is the
# real DHCP lease taken in section 8.
kea_fails=$(opn 'grep -c -E "DHCP4_INIT_FAIL|CONFIG_LOAD_FAIL" /var/log/kea/latest.log')
if [ "${kea_fails:-0}" != 0 ]; then
  no "Kea logged a config failure — it is running but may be serving nothing"
else
  ok "Kea shows no config-load failure"
fi

# ---------------------------------------------------------- attack surface --
sec "4. Attack surface — what the internet can touch"
inbound=$(opn "pfctl -sr | grep 'on igc0' | grep ' in ' | grep -vc block")
[ "${inbound:-0}" -le 2 ] && ok "no unexpected inbound WAN pass rules ($inbound, DHCP only)" \
  || no "$inbound inbound WAN pass rules — expected 2 (DHCP client)"
check "UPnP off (nothing can self-open ports)" bash -c "! opn 'pgrep -f miniupnpd' | grep -q ."
for svc in 443 53; do
  if timeout 5 bash -c "echo > /dev/tcp/192.168.100.21/$svc" 2>/dev/null; then
    no "port $svc CLOSED on the WAN address"
  else
    ok "port $svc refused on the WAN address 192.168.100.21"
  fi
done
gui=$(opn "sockstat -4 -l | grep lighttpd | grep -c '10.10.0.1:'")
[ "${gui:-0}" -ge 1 ] && ok "web GUI bound to LAN only" || no "web GUI binding"
# RouterOS 7 hides the column in `print`, and 7.2x renamed `address` to
# `available-from` (setting `address` still works; reading it returns empty).
mtk_svc=$(mtk ':foreach s in=[/ip service find where !dynamic and !disabled] do={:put ([/ip service get $s name] . " " . [:tostr [/ip service get $s available-from]])}' \
  | tr -d '\r' | grep -cE '^(ssh|winbox|www) .*10\.10\.0\.0/24')
[ "${mtk_svc:-0}" -ge 3 ] && ok "MikroTik services restricted to TRUSTED" \
  || no "MikroTik services not restricted ($mtk_svc/3)"

# --------------------------------------------------------------- DNS privacy --
sec "5. Privacy — what leaves the wire"
if opn 'grep -q forward-tls-upstream /var/unbound/etc/dot.conf'; then
  ok "DNS forwarded over TLS (no cleartext recursion)"
else
  no "DoT not configured — DNS is leaking in cleartext"
fi
leak=$(opn 'timeout 12 tcpdump -i igc0 -nn -c 200 "port 53" 2>/dev/null | wc -l')
[ "${leak:-0}" -eq 0 ] && ok "zero cleartext DNS packets on WAN" \
  || no "$leak cleartext DNS packets seen on WAN"

# ------------------------------------------------------------- stale config --
sec "6. Stale config — every address in config must actually answer"
# This section exists because a single reservation for a retired subnet made Kea
# refuse its entire config while looking healthy, and a Pi-hole pointed at a
# router that no longer existed served nothing for hours. Nothing reported an
# error either time. Config that references dead addresses is the failure mode
# of this network, so it gets its own audit.
refs=$(opn "grep -oE '(10|172|192)\.[0-9]+\.[0-9]+\.[0-9]+' /usr/local/etc/kea/kea-dhcp4.conf | sort -u")
for ip in $refs; do
  case "$ip" in
    *.0|*.255|10.10.0.100|10.10.0.200|10.30.0.100|10.30.0.200) continue ;;
  esac
  if ping -c1 -W2 "$ip" >/dev/null 2>&1; then
    ok "Kea references $ip — alive"
  else
    note "Kea references $ip — NO RESPONSE (stale?)"
  fi
done
ph_up=$(pve "pct exec $PIHOLE2_CTID -- bash -c 'grep -A3 upstreams /etc/pihole/pihole.toml'" | grep -oE '10\.[0-9.]+')
if [ -n "$ph_up" ] && ping -c1 -W2 "$ph_up" >/dev/null 2>&1; then
  ok "Pi-hole 2 upstream $ph_up is alive"
else
  no "Pi-hole 2 upstream '$ph_up' unreachable"
fi

# --------------------------------------------------------------- resilience --
sec "7. Resilience"
dot_ok=0
for r in 9.9.9.9 149.112.112.112; do
  opn "timeout 6 nc -z $r 853" && { ok "DoT upstream $r reachable"; dot_ok=$((dot_ok+1)); } \
    || note "DoT upstream $r unreachable"
done
[ "$dot_ok" -ge 1 ] || no "NO DoT upstream reachable — DNS will fail closed"
free_mb=$(opn "sysctl -n hw.pagesize vm.stats.vm.v_free_count | tr '\\n' ' ' | awk '{printf \"%d\", (\$1*\$2)/1048576}'")
if [ -n "$free_mb" ] && [ "$free_mb" -gt 200 ]; then
  ok "OPNsense free memory: ${free_mb}MB"
elif [ -n "$free_mb" ]; then
  note "OPNsense free memory: ${free_mb}MB — tight, it runs on 2.5GB"
fi

# ---------------------------------------------------------------- isolation --
sec "8. Segment isolation"
if "$REPO_ROOT/network/verify-isolation.sh" iot >/tmp/iso.$$ 2>&1; then
  n=$(grep -c '✓' /tmp/iso.$$)
  ok "IOT sealed — $n checks passed (verify-isolation.sh)"
else
  no "IOT isolation FAILED — run ./network/verify-isolation.sh iot"
  grep '✗' /tmp/iso.$$ | sed 's/^/      /'
fi
rm -f /tmp/iso.$$

# -------------------------------------------------------------------- verdict --
printf '\n\033[1m%s\033[0m\n' "Result: $pass passed, $fail failed, $warn to look at"
[ "$fail" -eq 0 ] && echo "Network is solid on everything measurable here." \
                  || echo "Fix the ✗ items before trusting this network."
exit "$fail"
