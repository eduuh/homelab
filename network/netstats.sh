#!/usr/bin/env bash
#
# Internet usage + speed collector. Runs ON the Proxmox host from cron.
#
#   netstats sample   — read WAN counters (free, no data cost)   [every 15 min]
#   netstats speed    — run an active speed test (costs data)    [twice a day]
#
# Two modes because they have very different costs. Reading interface counters
# transfers nothing; an active speed test downloads a payload. At 20MB a test,
# four tests a day is 2.4GB/month spent measuring the thing you are trying to
# conserve. So usage comes from counters, and the speed test is deliberately
# infrequent and small.
#
# Appends to /var/log/netstats/YYYY-MM.csv. One file per month, so a year of
# history is twelve small files and "how much did I use in June" is one read.
#
# Deploy:  ./network/deploy-netstats.sh
# Report:  ./network/netreport.sh

set -uo pipefail

LOGDIR=/var/log/netstats
mkdir -p "$LOGDIR"
CSV="$LOGDIR/$(date +%Y-%m).csv"
STATE="$LOGDIR/.last"
MODE="${1:-sample}"

SSH="ssh -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
     -o LogLevel=ERROR -o ConnectTimeout=8 -i /root/.ssh/id_ed25519"
# OPNsense's root shell is csh and chokes on POSIX redirections.
opn() { $SSH root@10.10.0.1 "/bin/sh -c $(printf '%q' "$1")" 2>/dev/null; }

[ -f "$CSV" ] || echo "ts,wan_in,wan_out,wg_in,wg_out,d_in,d_out,d_wg_in,d_wg_out,down_mbps,up_mbps" > "$CSV"

read_counters() {
  opn 'netstat -ib -I igc0 | awk "NR==2{print \$8, \$11}"; netstat -ib -I wg0 | awk "NR==2{print \$8, \$11}"' \
    | tr '\n' ' '
}

now=$(date +%s)
vals=$(read_counters)
set -- $vals
# An unreachable firewall used to become a reading of 0, saved as the baseline,
# so the next good sample counted every byte since boot as fifteen minutes of
# traffic. Skip the sample instead: the next one measures across the gap.
if [ -z "${1:-}" ] || [ -z "${2:-}" ]; then
  echo "$(date '+%F %T') OPNsense counters unreadable; sample skipped"
  exit 1
fi
wan_in=$1; wan_out=$2; wg_in=${3:-0}; wg_out=${4:-0}

# Deltas against the previous sample. Interface counters reset on reboot and on
# ifconfig reconfiguration — this network reconfigures interfaces often — so a
# smaller-than-previous reading means "reset", not "negative traffic". Treat the
# current value as the delta rather than emitting a nonsense negative.
d_in=0; d_out=0; d_wg_in=0; d_wg_out=0
if [ -f "$STATE" ]; then
  read -r p_ts p_wi p_wo p_gi p_go < "$STATE"
  delta() { if [ "$1" -ge "$2" ]; then echo $(( $1 - $2 )); else echo "$1"; fi; }
  d_in=$(delta "$wan_in" "${p_wi:-0}")
  d_out=$(delta "$wan_out" "${p_wo:-0}")
  d_wg_in=$(delta "$wg_in" "${p_gi:-0}")
  d_wg_out=$(delta "$wg_out" "${p_go:-0}")
fi
echo "$now $wan_in $wan_out $wg_in $wg_out" > "$STATE"

down=""; up=""
if [ "$MODE" = "speed" ]; then
  # Small payloads on purpose. 10MB down + 5MB up, twice a day, is ~900MB a
  # month — enough to spot a degrading line without becoming a line item.
  down=$(curl -s -o /dev/null -w '%{speed_download}' --max-time 60 \
         "https://speed.cloudflare.com/__down?bytes=10000000" 2>/dev/null \
         | awk '{printf "%.2f", $1*8/1000000}')
  head -c 5000000 /dev/zero > /tmp/.up.bin 2>/dev/null
  up=$(curl -s -o /dev/null -w '%{speed_upload}' --max-time 60 -X POST \
       --data-binary @/tmp/.up.bin "https://speed.cloudflare.com/__up" 2>/dev/null \
       | awk '{printf "%.2f", $1*8/1000000}')
  rm -f /tmp/.up.bin
fi

echo "$now,$wan_in,$wan_out,$wg_in,$wg_out,$d_in,$d_out,$d_wg_in,$d_wg_out,$down,$up" >> "$CSV"

# Keep a rolling two years; the files are tiny and trends need a long baseline.
find "$LOGDIR" -name '*.csv' -mtime +730 -delete 2>/dev/null

printf 'sampled: WAN %.2f GB in / %.2f GB out since boot' \
  "$(echo "$wan_in" | awk '{print $1/1073741824}')" \
  "$(echo "$wan_out" | awk '{print $1/1073741824}')"
[ -n "$down" ] && printf '  |  speed %s / %s Mbps' "$down" "$up"
echo
