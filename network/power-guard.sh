#!/usr/bin/env bash
#
# Graceful shutdown when the battery is nearly flat during a grid outage.
#
# Runs ON the Proxmox host, every minute, from cron. It deliberately does NOT
# run inside Home Assistant: HA is a guest on the machine being shut down, and a
# guard that dies with the thing it is guarding is not a guard. It reads the
# inverter straight off the MQTT broker instead.
#
#   power-guard              # one poll, act if the conditions hold
#   power-guard --dry-run    # decide and log, never actually shut anything down
#   power-guard --status     # print what it currently sees and exit
#
# Disable without uninstalling:  touch /etc/power-guard.disabled

set -uo pipefail

MQTT_HOST="${MQTT_HOST:-10.10.0.105}"
MQTT_USER="${MQTT_USER:-homeassistant}"
MQTT_PASS_FILE="${MQTT_PASS_FILE:-/etc/power-guard.pass}"

SOC_TRIGGER="${SOC_TRIGGER:-20}"      # percent — inverter's own cutoff is 15
GRID_ABSENT_V="${GRID_ABSENT_V:-50}"  # volts below which utility counts as gone
CONFIRMATIONS="${CONFIRMATIONS:-3}"   # consecutive minutes before acting
WAKE_AFTER_S="${WAKE_AFTER_S:-1800}"  # RTC alarm: power back on this long after shutting down
# Kubernetes nodes, shut down first so Longhorn detaches cleanly (both dying at
# once left every volume faulted on 2026-12-16). Worker before control plane.
# The talosconfig is an os:operator credential (deploy-power-guard-cluster.sh):
# it can shut nodes down but not change them.
TALOSCONFIG_FILE="${TALOSCONFIG_FILE:-/etc/power-guard/talosconfig}"
CLUSTER_NODES="${CLUSTER_NODES:-10.10.0.201 10.10.0.200}"

# This guard deliberately knows nothing about kilowatt-hours. It acts on state
# of charge alone, so the battery's nameplate and depth-of-discharge — which do
# matter for the runtime estimate — live only in
# network/homeassistant/templates.yaml and are not duplicated here.
#
# What IS shared is the meaning of the numbers: 15 is the inverter's own
# shutdown threshold, and this fires at 20 to leave margin above it. It only
# ever fires with the grid absent: on mains it never shuts anything down,
# however low the battery. If the inverter's shutdown_battery_capacity is ever
# changed, revisit both.

STATE=/var/lib/power-guard/consecutive
LOG=/var/log/power-guard.log
DISABLED=/etc/power-guard.disabled

DRY_RUN=0; STATUS_ONLY=0
case "${1:-}" in
  --dry-run) DRY_RUN=1 ;;
  --status)  STATUS_ONLY=1 ;;
esac

mkdir -p "$(dirname "$STATE")"
log() { printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG"; }

# Publish what the guard currently thinks, retained, on every poll — not just
# when it acts. A guard that only speaks as it pulls the plug gives Home
# Assistant nothing to display and no way to show it is alive; the heartbeat is
# what makes "the guard stopped running" a visible state rather than silence.
publish() {
  [ -f "$MQTT_PASS_FILE" ] || return 0
  timeout 10 mosquitto_pub -h "$MQTT_HOST" -u "$MQTT_USER" -P "$(cat "$MQTT_PASS_FILE")" \
    -t homelab/power_guard/state -r -m "$1" 2>/dev/null || true
}

# Discovery documents, republished on every run.
#
# These four entities were originally announced by hand, from a shell, exactly
# once. Discovery documents are retained messages and this broker does not
# persist retained messages across a restart, so when it restarted they were
# gone. Home Assistant kept the entities in its registry but had no config to
# rebuild them from: all four went `unavailable` and stayed there, while this
# script carried on publishing a heartbeat to a topic nothing was subscribed to.
#
# The failure was completely silent. The publisher was healthy, the broker held
# good data, the MQTT integration reported `loaded`, and the only symptom was
# four grey tiles. A heartbeat that exists to prove the guard is alive is worth
# nothing if the entity displaying it can evaporate without a word — so the
# announcement is repeated, not assumed durable.
announce() {
  [ -f "$MQTT_PASS_FILE" ] || return 0
  local dev='"device":{"identifiers":["power_guard"],"name":"Power guard","manufacturer":"homelab","model":"Proxmox critical-battery shutdown"}'
  local pass; pass=$(cat "$MQTT_PASS_FILE")
  _ann() { # component slug payload
    timeout 10 mosquitto_pub -h "$MQTT_HOST" -u "$MQTT_USER" -P "$pass" \
      -t "homeassistant/$1/power_guard/$2/config" -r -m "$3" 2>/dev/null || true
  }
  _ann sensor status \
"{\"name\":\"Status\",\"unique_id\":\"power_guard_status\",\"state_topic\":\"homelab/power_guard/state\",\"value_template\":\"{{ value_json.status }}\",\"icon\":\"mdi:shield-flash\",\"expire_after\":300,$dev}"
  _ann sensor confirmations \
"{\"name\":\"Confirmations\",\"unique_id\":\"power_guard_confirmations\",\"state_topic\":\"homelab/power_guard/state\",\"value_template\":\"{{ value_json.confirmations }}\",\"icon\":\"mdi:counter\",\"expire_after\":300,$dev}"
  _ann binary_sensor armed \
"{\"name\":\"Armed\",\"unique_id\":\"power_guard_armed\",\"state_topic\":\"homelab/power_guard/state\",\"value_template\":\"{{ 'ON' if value_json.armed else 'OFF' }}\",\"icon\":\"mdi:shield-check\",\"expire_after\":300,$dev}"
  _ann binary_sensor on_battery \
"{\"name\":\"On battery\",\"unique_id\":\"power_guard_on_battery\",\"state_topic\":\"homelab/power_guard/state\",\"value_template\":\"{{ 'ON' if value_json.on_battery else 'OFF' }}\",\"icon\":\"mdi:battery-alert\",\"expire_after\":300,$dev}"
}
announce

# Every threshold below is compared with bc. Without it `(( $(... | bc) ))` is an
# empty expression, which is false: the guard would report "ok" on a flat battery
# and never shut anything down. The payload has no "armed", so HA shows it off.
if ! command -v bc >/dev/null; then
  log "ERROR: bc is not installed — cannot compare readings, NOT guarding (apt-get install bc)"
  echo 0 > "$STATE"
  publish '{"status":"blind","reason":"bc is not installed"}'
  exit 1
fi

# ---------------------------------------------------------------- read state --

# One subscription for both topics. -W bounds the wait so a dead broker cannot
# wedge a cron job forever; retained messages mean we get current values
# immediately rather than waiting for the next publish.
read_inverter() {
  timeout 25 mosquitto_sub -h "$MQTT_HOST" -u "$MQTT_USER" -P "$(cat "$MQTT_PASS_FILE")" \
    -t solar_assistant/battery_1/state_of_charge/state \
    -t solar_assistant/inverter_1/grid_voltage/state \
    -v -W 15 2>/dev/null
}

SNAP=$(read_inverter)
SOC=$(echo "$SNAP"  | awk '/state_of_charge/ {v=$2} END {print v}')
GRIDV=$(echo "$SNAP" | awk '/grid_voltage/     {v=$2} END {print v}')

# A missing or nonsensical reading must never be treated as "battery empty".
# Failing open here is correct: the worst case is the pre-existing behaviour
# (a hard cut at 15%), whereas failing closed would power the house's router
# off because a Raspberry Pi rebooted.
valid_num() { [[ "${1:-}" =~ ^[0-9]+(\.[0-9]+)?$ ]]; }

if ! valid_num "$SOC" || ! valid_num "$GRIDV" \
   || (( $(echo "$SOC <= 0"  | bc -l) )) || (( $(echo "$SOC > 100" | bc -l) )); then
  log "no usable reading from $MQTT_HOST (soc='${SOC:-}' grid='${GRIDV:-}') — taking no action"
  echo 0 > "$STATE"
  publish '{"status":"blind","reason":"no inverter reading"}'
  exit 0
fi

on_battery=0
(( $(echo "$GRIDV < $GRID_ABSENT_V" | bc -l) )) && on_battery=1
low=0
(( $(echo "$SOC <= $SOC_TRIGGER" | bc -l) )) && low=1

if [ "$STATUS_ONLY" = 1 ]; then
  printf '  battery      %s%%\n'  "$SOC"
  printf '  grid         %s V %s\n' "$GRIDV" \
    "$([ "$on_battery" = 1 ] && echo '(absent — running on battery)' || echo '(present)')"
  printf '  trigger at   %s%% and grid < %s V, after %s consecutive minutes\n' \
    "$SOC_TRIGGER" "$GRID_ABSENT_V" "$CONFIRMATIONS"
  printf '  consecutive  %s\n' "$(cat "$STATE" 2>/dev/null || echo 0)"
  printf '  armed        %s\n' "$([ -f "$DISABLED" ] && echo 'NO — /etc/power-guard.disabled exists' || echo yes)"
  exit 0
fi

# ------------------------------------------------------------------- decide --

status_json() {
  printf '{"status":"%s","soc":%s,"grid_v":%s,"on_battery":%s,"confirmations":%s,"trigger_soc":%s,"armed":%s}' \
    "$1" "$SOC" "$GRIDV" \
    "$([ "$on_battery" = 1 ] && echo true || echo false)" "$2" "$SOC_TRIGGER" \
    "$([ -f "$DISABLED" ] && echo false || echo true)"
}

if [ "$low" = 0 ] || [ "$on_battery" = 0 ]; then
  prev=$(cat "$STATE" 2>/dev/null || echo 0)
  [ "$prev" != "0" ] && log "cleared (soc ${SOC}%, grid ${GRIDV} V)"
  echo 0 > "$STATE"
  publish "$(status_json "$([ "$on_battery" = 1 ] && echo on_battery || echo ok)" 0)"
  exit 0
fi

n=$(( $(cat "$STATE" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$STATE"
log "battery ${SOC}% with grid at ${GRIDV} V — confirmation $n/$CONFIRMATIONS"
publish "$(status_json counting "$n")"

[ "$n" -lt "$CONFIRMATIONS" ] && exit 0

if [ -f "$DISABLED" ]; then
  log "would shut down, but $DISABLED exists — standing down"
  publish "$(status_json disabled "$n")"
  exit 0
fi

# -------------------------------------------------------------------- act --

log "CRITICAL: battery ${SOC}% on battery power — beginning graceful shutdown"
publish "$(status_json shutting_down "$n")"

if [ "$DRY_RUN" = 1 ]; then
  # Prove the cluster path would work: a read-only call with the same credential.
  for ip in $CLUSTER_NODES; do
    if command -v talosctl >/dev/null && [ -s "$TALOSCONFIG_FILE" ] \
       && timeout 20 talosctl --talosconfig "$TALOSCONFIG_FILE" -e "$ip" -n "$ip" version >/dev/null 2>&1; then
      log "DRY RUN — cluster node $ip reachable with the operator credential"
    else
      log "DRY RUN — WARNING: cannot reach cluster node $ip with $TALOSCONFIG_FILE"
    fi
  done
  log "DRY RUN — would shut down cluster nodes ${CLUSTER_NODES} (worker first), stop 102, 101, 100, set an RTC wake in ${WAKE_AFTER_S}s, then power off the host"
  echo 0 > "$STATE"
  exit 0
fi

# Order matters. Home Assistant first because it holds the most recent
# unbacked-up state. OPNsense last because stopping it takes the house's
# internet and DNS with it, and because everything above may want the network
# on the way down.
stop_guest() {
  local kind=$1 id=$2 name=$3 timeout=$4
  log "  stopping $name ($kind $id)"
  if [ "$kind" = vm ]; then qm shutdown "$id" --timeout "$timeout" >/dev/null 2>&1
  else                      pct shutdown "$id" --timeout "$timeout" >/dev/null 2>&1; fi
  for _ in $(seq 1 "$timeout"); do
    local st
    st=$([ "$kind" = vm ] && qm status "$id" 2>/dev/null || pct status "$id" 2>/dev/null)
    case "$st" in *stopped*) log "  $name stopped"; return 0 ;; esac
    sleep 1
  done
  log "  $name did not stop in ${timeout}s — forcing"
  [ "$kind" = vm ] && qm stop "$id" >/dev/null 2>&1 || pct stop "$id" >/dev/null 2>&1
}

# Cluster nodes first: they hold Longhorn's replicas, and a clean Talos shutdown
# cordons, drains and detaches volumes instead of leaving them faulted.
# NOTE: a cleanly shut-down bare-metal node stays OFF when power returns unless
# its BIOS says "power on after AC loss: always on" - set that on amd-w-minipc.
# The worker is a VM on station and comes back with station (autostart).
stop_cluster() {
  if ! command -v talosctl >/dev/null || [ ! -s "$TALOSCONFIG_FILE" ]; then
    log "  WARNING: no talosctl or $TALOSCONFIG_FILE — cluster nodes will lose power uncleanly"
    return
  fi
  local ip
  for ip in $CLUSTER_NODES; do
    if ! ping -c1 -W2 "$ip" >/dev/null 2>&1; then log "  cluster node $ip already down"; continue; fi
    log "  shutting down cluster node $ip (cordon, drain, power off)"
    timeout 60 talosctl --talosconfig "$TALOSCONFIG_FILE" -e "$ip" -n "$ip" shutdown --wait=false >/dev/null 2>&1 \
      || log "  WARNING: talosctl shutdown $ip failed"
    local down=0
    for _ in $(seq 1 240); do
      ping -c1 -W1 "$ip" >/dev/null 2>&1 || { down=1; break; }
      sleep 1
    done
    [ "$down" = 1 ] && log "  cluster node $ip is down" \
      || log "  WARNING: cluster node $ip still answering after 240s — carrying on"
  done
}

stop_cluster
stop_guest vm  102 "Home Assistant" 120
stop_guest ct  101 "Pi-hole 2"       60
stop_guest vm  100 "OPNsense"       120

# A clean poweroff while the inverter still has charge leaves AC on, so the
# BIOS "power on after AC loss" never fires and the host stays off after the
# grid returns. The RTC alarm brings it back regardless. Woken still on a low
# battery, this guard shuts it down again; woken on mains, it stays up.
rtcwake -m no -s "$WAKE_AFTER_S" >/dev/null 2>&1 \
  && log "RTC wake alarm set for ${WAKE_AFTER_S}s from now" \
  || log "WARNING: could not set RTC wake alarm — host will need its power button"
log "all guests down — powering off the host"
sync
systemctl poweroff
