#!/usr/bin/env bash
#
# Publish network telemetry to MQTT so Home Assistant can graph and alert on it.
#
# Runs ON the Proxmox host every 5 minutes. Bridges three sources that already
# exist but only ever produced text:
#
#   OPNsense gateways  latency / loss / up-down, straight from dpinger
#   Pi-hole 2          queries, blocked, block rate (local API, no auth needed)
#   netstats           GB today (down/up) and this billing cycle, and the last speed test
#
# There is no HACS integration involved. Everything goes over the MQTT broker
# already carrying the solar data, announced with HA discovery, so Home
# Assistant builds the entities without a line of YAML edited inside HAOS.
#
#   net-mqtt              # publish one sample
#   net-mqtt --announce   # (re)publish the discovery documents, then a sample
#   net-mqtt --dry-run    # print what would be published

set -uo pipefail

MQTT_HOST="${MQTT_HOST:-10.10.0.105}"
MQTT_USER="${MQTT_USER:-homeassistant}"
MQTT_PASS_FILE="${MQTT_PASS_FILE:-/etc/power-guard.pass}"
OPN_HOST="${OPN_HOST:-10.10.0.1}"
PIHOLE_CT="${PIHOLE_CT:-101}"
PH_PASS_FILE="${PH_PASS_FILE:-/etc/net-mqtt/pihole.pass}"
NETSTATS_DIR="${NETSTATS_DIR:-/var/log/netstats}"

DRY=0; ANNOUNCE=0
case "${1:-}" in
  --dry-run)  DRY=1 ;;
  --announce) ANNOUNCE=1 ;;
esac

PASS=$(cat "$MQTT_PASS_FILE" 2>/dev/null)
pub() {
  if [ "$DRY" = 1 ]; then printf '  %-52s %s\n' "$1" "$2"; return; fi
  timeout 10 mosquitto_pub -h "$MQTT_HOST" -u "$MQTT_USER" -P "$PASS" -t "$1" -m "$2" -r 2>/dev/null
}

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=6 -o LogLevel=ERROR)

# ------------------------------------------------------------------ gather --

# dpinger's socket emits: "<name> <latency_us> <stddev_us> <loss_pct>". Reading
# it is far cheaper and more honest than scraping the OPNsense API — it is the
# same number the firewall itself acts on when deciding a gateway is down.
#
# Shipped as base64 because OPNsense's root shell is csh, which mangles nested
# quoting and dies on POSIX redirection with "Ambiguous output redirect".
GW_SCRIPT='for s in /var/run/dpinger_*.sock; do timeout 3 nc -U "$s" 2>/dev/null | head -1; done'
GW=$(ssh "${SSH_OPTS[@]}" "root@$OPN_HOST" \
  "echo $(printf '%s' "$GW_SCRIPT" | base64 | tr -d '\n') | b64decode -r | /bin/sh" 2>/dev/null)

gw_field() { echo "$GW" | awk -v n="$1" -v f="$2" '$1==n {print $f}'; }

WAN_MS=$(gw_field WAN_DHCP 2      | awk '{printf "%.1f", $1/1000}')
WAN_LOSS=$(gw_field WAN_DHCP 4)

# Pi-hole v6 answered /api/stats/summary without auth until a web password was
# set on 2026-11-30. After that it returned 401, the parser below turned the
# error into "0 0 0", and Home Assistant showed a busy resolver answering zero
# queries. Now: log in with the password in $PH_PASS_FILE (root, mode 600),
# read, and log out so the runs do not pile up against max_sessions.
# The password travels on stdin, never on a command line. Its source is the
# 1Password item "Pi-hole 2 (10.10.0.106)" in vault homelab-ops: when that
# changes (it did on 2026-12-16), copy it to $PH_PASS_FILE or DNS goes null.
PH=""
if [ -r "$PH_PASS_FILE" ]; then
  PH=$(python3 -c 'import json,sys; print(json.dumps({"password": open(sys.argv[1]).read().strip()}))' "$PH_PASS_FILE" |
    pct exec "$PIHOLE_CT" -- sh -c '
      sid=$(curl -s -m 6 -X POST -H "Content-Type: application/json" --data @- http://localhost/api/auth |
            grep -o "\"sid\":\"[^\"]*\"" | cut -d\" -f4)
      [ -n "$sid" ] || exit 1
      curl -s -m 6 -H "X-FTL-SID: $sid" http://localhost/api/stats/summary
      curl -s -m 6 -X DELETE -H "X-FTL-SID: $sid" http://localhost/api/auth >/dev/null' 2>/dev/null)
fi

# Parsed with a real JSON reader, not sed. The payload nests a "types" object
# that also contains counts, and a greedy regex happily returns one of those
# instead of queries.total — which is how this first reported 19 queries
# against an actual 2648.
read -r PH_TOTAL PH_BLOCKED PH_PCT <<<"$(printf '%s' "$PH" | python3 -c '
import sys, json
try:
    q = json.load(sys.stdin)["queries"]
    print(int(q["total"]), int(q["blocked"]), round(float(q["percent_blocked"]), 1))
except Exception:
    print("null", "null", "null")
' 2>/dev/null)"

# netstats stores per-sample deltas, so summing rows survives the counter
# resets that raw interface totals do not.
#
# Usage is reported per ISP billing cycle, not per calendar month: the plan
# renews every 30 days from its start, so "this month" was never the number
# that runs out. A cycle straddles two monthly CSVs, and so can the last speed
# test, hence reading both. Keep the anchor in step with netreport.sh.
read -r TODAY_DOWN TODAY_UP CYCLE_GB CYCLE_LEFT CYCLE_PROJ SPD_DOWN SPD_UP <<<"$(
  python3 - "$NETSTATS_DIR" "${CYCLE_ANCHOR:-2026-12-17}" "${CYCLE_DAYS:-30}" <<'PY' 2>/dev/null
import sys, csv, time, datetime as dt
d, n = sys.argv[1], int(sys.argv[3])
anchor, today = dt.date.fromisoformat(sys.argv[2]), dt.date.today()
start = anchor + dt.timedelta(days=(today - anchor).days // n * n)
GB = 1073741824
down = up = cyc = 0
sd = su = "null"
for m in sorted({start.strftime("%Y-%m"), today.strftime("%Y-%m")}):
    try:
        f = open(f"{d}/{m}.csv", errors="replace")
    except OSError:
        continue
    # NUL lines are what an unclean shutdown leaves; see netreport.sh.
    for r in csv.DictReader(ln for ln in f if "\0" not in ln):
        try:
            ts, i, o = int(r["ts"]), int(r["d_in"] or 0), int(r["d_out"] or 0)
        except (ValueError, TypeError, KeyError):
            continue
        day = dt.date.fromtimestamp(ts)
        if day >= start: cyc += i + o
        if day == today: down += i; up += o
        if (r.get("down_mbps") or "").strip(): sd, su = r["down_mbps"], r["up_mbps"]
# Pace over the elapsed part of the cycle, floored at a day so the first hours
# do not project a few GB into terabytes.
elapsed = max((time.time() - time.mktime(start.timetuple())) / 86400, 1)
left = n - (today - start).days - 1
print(f"{down/GB:.2f} {up/GB:.2f} {cyc/GB:.2f} {left} {cyc/GB/elapsed*n:.0f} {sd} {su}")
PY
)"

# ---------------------------------------------------------------- announce --

# This runs on EVERY invocation, not just with --announce, and that is the whole
# point. Discovery documents are retained messages, and this broker does not
# persist retained messages across a restart. When it restarted, every config
# published here vanished; Home Assistant kept the entities in its registry but
# had nothing to rebuild them from, so all twelve sat `unavailable` forever
# while the broker was carrying perfectly good state on the topics they name.
#
# Nothing reported this. The publisher was still publishing, the broker still
# had the data, the MQTT integration still said `loaded`, and the dashboard
# showed Unavailable with no error anywhere. Solar Assistant's entities survived
# the same restart purely because it re-announces continuously.
#
# So: re-announce every run. A dozen retained publishes every five minutes costs
# nothing and makes the entities self-healing. --announce now only controls
# whether it says so out loud.
{
  DEV='"device":{"identifiers":["home_network"],"name":"Home network","manufacturer":"homelab","model":"OPNsense + Pi-hole + netstats"}'
  # $7 names the payload field whose nullness decides availability. Only the
  # gateway-derived entities pass it: if the OPNsense read fails, DNS and
  # netstats figures are still perfectly good and should stay visible.
  #
  # $8 is the state_class. Every sensor gets one: without it HA keeps ten days
  # of raw states and no long-term statistics, so there is nothing to draw a
  # weekly latency or a per-day usage bar from. The usage counters are
  # total_increasing, so HA reads their midnight / new-cycle drop to zero as a
  # meter reset and a statistics graph's "change" per day is that day's usage.
  ann() { # slug name field unit icon [device_class] [avail-field] [state_class]
    local extra=",\"state_class\":\"${8:-measurement}\"" av=""
    [ -n "${6:-}" ] && extra="$extra,\"device_class\":\"$6\""
    [ -n "${7:-}" ] && av=",\"availability_topic\":\"homelab/network/state\",\"availability_template\":\"{{ 'online' if value_json.$7 is not none else 'offline' }}\""
    pub "homeassistant/sensor/home_network/$1/config" \
"{\"name\":\"$2\",\"unique_id\":\"home_network_$1\",\"state_topic\":\"homelab/network/state\",\"value_template\":\"{{ value_json.$3 }}\",\"unit_of_measurement\":\"$4\",\"icon\":\"$5\",\"expire_after\":1200,$DEV$extra$av}"
  }
  TI=total_increasing
  ann wan_latency   "WAN latency"      wan_ms      ms     mdi:speedometer    duration  wan_ms
  ann wan_loss      "WAN loss"         wan_loss    "%"    mdi:close-network  ""        wan_loss
  ann dns_queries   "DNS queries"      dns_total   ""     mdi:dns            ""        dns_total
  ann dns_blocked   "DNS blocked"      dns_blocked ""     mdi:shield-check   ""        dns_total
  ann dns_pct       "DNS block rate"   dns_pct     "%"    mdi:shield-percent ""        dns_total
  ann usage_today   "Data used today"  gb_today    GB     mdi:swap-vertical  data_size "" $TI
  ann usage_today_down "Downloaded today" gb_today_down GB mdi:download      data_size "" $TI
  ann usage_today_up   "Uploaded today"   gb_today_up   GB mdi:upload        data_size "" $TI
  ann usage_cycle   "Data used this cycle" gb_cycle GB    mdi:calendar-sync  data_size "" $TI
  ann cycle_projected "Projected cycle total" gb_cycle_proj GB mdi:chart-line data_size
  ann cycle_days_left "Days left in cycle" cycle_days_left d mdi:calendar-clock
  ann speed_down    "Last speed down"  down_mbps   Mbit/s mdi:download-network data_rate down_mbps
  ann speed_up      "Last speed up"    up_mbps     Mbit/s mdi:upload-network   data_rate up_mbps

  # Without the availability_template these two are the most dangerous entities
  # here: `wan_up` is a binary, so a null reading falls to OFF and the house
  # reads a measurement failure as an internet outage.
  pub 'homeassistant/binary_sensor/home_network/wan_up/config' \
"{\"name\":\"WAN up\",\"unique_id\":\"home_network_wan_up\",\"state_topic\":\"homelab/network/state\",\"value_template\":\"{{ 'ON' if value_json.wan_up else 'OFF' }}\",\"availability_topic\":\"homelab/network/state\",\"availability_template\":\"{{ 'online' if value_json.wan_up is not none else 'offline' }}\",\"device_class\":\"connectivity\",\"expire_after\":1200,$DEV}"
  # Surfshark was removed from OPNsense on 2026-12-15; an empty retained
  # config deletes its three entities from Home Assistant.
  # The calendar-month figure was replaced by the billing cycle on 2026-12-17.
  for e in sensor/home_network/vpn_latency sensor/home_network/vpn_loss binary_sensor/home_network/vpn_up \
           sensor/home_network/usage_month; do
    pub "homeassistant/$e/config" ""
  done
  if [ "$ANNOUNCE" = 1 ] && [ "$DRY" != 1 ]; then echo "announced 14 entities"; fi
}

# ----------------------------------------------------------------- publish --

# A gateway with 100% loss still reports a latency figure. Treating "has a
# number" as "is up" would make an outage invisible, so up-ness is decided by
# loss, not by whether dpinger answered.
#
# But "no reading at all" is a third case, and it used to be collapsed into the
# second: the defaults below were `100`, so a failure to reach the firewall was
# published as a confident 100% packet loss. When SSH to OPNsense broke, this
# script spent a day reporting the internet was down while a speed test pulled
# 220 Mbit/s. Nothing was wrong with the link; the measurement was missing and
# the script made an assertion anyway.
#
# So an unread gateway now emits null, and the entities that depend on it go
# `unavailable` through availability_template rather than reading a confident
# false value. Not knowing is a state worth being able to display.
up_from_loss() {
  [ -n "${1:-}" ] || { echo null; return; }
  if [ "${1%.*}" -lt 100 ] 2>/dev/null; then echo true; else echo false; fi
}

pub homelab/network/state "$(printf '{"wan_ms":%s,"wan_loss":%s,"wan_up":%s,"dns_total":%s,"dns_blocked":%s,"dns_pct":%s,"gb_today":%s,"gb_today_down":%s,"gb_today_up":%s,"gb_cycle":%s,"gb_cycle_proj":%s,"cycle_days_left":%s,"down_mbps":%s,"up_mbps":%s}' \
  "${WAN_MS:-null}"   "${WAN_LOSS:-null}" "$(up_from_loss "${WAN_LOSS:-}")" \
  "${PH_TOTAL:-null}" "${PH_BLOCKED:-null}" "${PH_PCT:-null}" \
  "$(awk -v a="${TODAY_DOWN:-0}" -v b="${TODAY_UP:-0}" 'BEGIN{printf "%.2f", a+b}')" \
  "${TODAY_DOWN:-0}" "${TODAY_UP:-0}" "${CYCLE_GB:-0}" "${CYCLE_PROJ:-0}" "${CYCLE_LEFT:-null}" \
  "${SPD_DOWN:-null}" "${SPD_UP:-null}")"
