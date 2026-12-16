#!/usr/bin/env bash
#
# Where did the internet go? A snapshot straight from the firewall.
#
#   ./network/usage.sh          # totals since boot + per-segment last 24h
#   ./network/usage.sh history  # also print the daily RRD archive
#
# Reads live interface counters and OPNsense's own RRD archives. Costs no
# bandwidth — it transfers a few hundred bytes of counters, nothing else.
#
# This is the "right now" view. For day-by-day history that survives reboots,
# use netreport.sh, which sums stored deltas instead of raw counters.

set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=10)
# nc proxy is a macOS workaround (as in backup.sh); Linux hosts may not have nc.
[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")

WANT_HISTORY="${1:-}"

# OPNsense's root shell is csh and fails on POSIX redirection with "Ambiguous
# output redirect", so the whole script goes through /bin/sh via base64. Quoting
# a multi-line script inline through csh is not worth the pain.
SCRIPT=$(cat <<'REMOTE'
GB=1073741824

# kern.boottime looks like: { sec = 1786640919, usec = 239646 } Thu Aug 13 ...
# Splitting on both = and , is what survives that; a sed capture of the digits
# silently produced an empty string and reported a 56-year uptime.
BOOT=$(sysctl -n kern.boottime | awk -F'[=,]' '{gsub(/ /,"",$2); print $2}')
NOW=$(date +%s)
HRS=$(( (NOW - BOOT) / 3600 ))
[ "$HRS" -lt 1 ] && HRS=1

printf '\n  \033[1mSince the firewall booted\033[0m  %sh ago, %s\n\n' \
  "$HRS" "$(date -r "$BOOT" '+%a %d %b %H:%M')"

netstat -ib -I igc0 | awk -v h="$HRS" -v gb="$GB" 'NR==2{
  d=$8/gb; u=$11/gb; t=d+u
  printf "    down   %8.2f GB\n", d
  printf "    up     %8.2f GB\n", u
  printf "    TOTAL  %8.2f GB\n", t
  printf "    pace   %8.2f GB/day  ->  %.0f GB per 30 days\n", t/h*24, t/h*24*30
}'

printf '\n  \033[1mWhere it went\033[0m  last 24h, per segment\n\n'
seg_total() {
  rrdtool fetch "/var/db/rrd/$1-traffic.rrd" AVERAGE -r 3600 -s -24h 2>/dev/null \
    | awk 'NR>2 { i=$2+0; o=$3+0; s+=(i+o)*3600 } END { printf "%.2f", s/1073741824 }'
}
printf '    %-14s %8s GB   %s\n' "TRUSTED"    "$(seg_total lan)"  "laptops, phones, Proxmox, Pi-holes"
printf '    %-14s %8s GB   %s\n' "IOT"        "$(seg_total opt1)" "isolated devices"

if [ "$1" = "history" ]; then
  printf '\n  \033[1mDaily archive\033[0m  from OPNsense RRD\n\n'
  rrdtool fetch /var/db/rrd/wan-traffic.rrd AVERAGE -r 86400 -s -30d 2>/dev/null \
    | awk 'NR>2 { split($1,a,":"); ts=a[1]+0; i=$2+0; o=$3+0
        if (ts>0 && (i>0||o>0)) printf "    %s  %8.2f GB\n", strftime("%a %d %b", ts), (i+o)*86400/1073741824 }'
  echo
  echo "    (thin history is normal after a reboot — counters and RRAs reset."
  echo "     netreport.sh keeps day-by-day totals that survive restarts.)"
fi
echo
REMOTE
)

B64=$(printf '%s' "$SCRIPT" | base64 | tr -d '\n')
ssh "${SSH_OPTS[@]}" "$OPN_USER@$OPN_HOST" \
  "echo $B64 | b64decode -r | /bin/sh -s $WANT_HISTORY" < /dev/null
