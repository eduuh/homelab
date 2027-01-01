#!/usr/bin/env bash
#
# Install (or update) the critical-battery shutdown guard on the Proxmox host.
# Idempotent — re-run after editing power_guard.py, or [mqtt], [container] or an
# inverter's number or feeds_servers in solar.toml.
#
#   deploy-power-guard.sh           # install and switch to it
#   deploy-power-guard.sh --stage   # put it beside the live guard as
#                                   # power-guard.new, try it, switch nothing
#
# The MQTT password comes from the environment rather than being baked into the
# script, and lands in a root-only file on the host. --stage does not need it.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/inverter-view.sh"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8)
# nc proxy is a macOS workaround (as in backup.sh); Linux hosts may not have nc.
[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")
pve() { ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "$@"; }

STAGE=0
case "${1:-}" in
  "") : "${MQTT_PASS:?set MQTT_PASS in the environment (the solar-assistant broker password)}" ;;
  --stage) STAGE=1 ;;
  *) echo "usage: $0 [--stage]" >&2; exit 1 ;;
esac

# On its own line, so that a mistake in solar.toml stops it here.
fetch_inverter_view
settings=$(SOLAR_TOML="$REPO_ROOT/network/solar.toml" python3 "$INVERTER_VIEW/proxmox/solar_config.py" guard-env)

echo "==> shipping power-guard to $PVE_HOST as power-guard.new"
printf '%s\n' "$settings" | pve 'cat > /etc/power-guard.env.new'
pve 'cat > /usr/local/bin/power-guard.new && chmod 755 /usr/local/bin/power-guard.new' \
  < "$REPO_ROOT/network/power_guard.py"

if [ "$STAGE" = 1 ]; then
  echo "==> the live guard sees"
  pve '/usr/local/bin/power-guard --status' || true
  echo "==> the new guard sees"
  pve 'export POWER_GUARD_ENV=/etc/power-guard.env.new
    /usr/local/bin/power-guard.new --status && /usr/local/bin/power-guard.new --dry-run'
  echo "==> staged only; the live guard is unchanged. Run without --stage to switch."
  exit 0
fi

echo "==> installing broker credential (root-only)"
printf '%s' "$MQTT_PASS" | pve 'umask 077 && cat > /etc/power-guard.pass && chmod 600 /etc/power-guard.pass'

echo "==> checking the tools it needs"
pve 'bash -s' <<'REMOTE'
apt-get install -y mosquitto-clients >/dev/null 2>&1 || true
for c in python3 mosquitto_pub mosquitto_sub; do
  command -v "$c" >/dev/null || { echo "$c is missing and could not be installed - power-guard cannot work" >&2; exit 1; }
done
mkdir -p /var/lib/power-guard
REMOTE

# --status fails unless it can read every inverter it watches, so a guard that cannot do its
# job never replaces one that can.
echo "==> switching to it, if it can read the inverters"
pve 'bash -s' <<'REMOTE'
set -e
cd /usr/local/bin
POWER_GUARD_ENV=/etc/power-guard.env.new ./power-guard.new --status || { echo "the new guard cannot read every inverter - live guard left as it was" >&2; exit 1; }
[ ! -e power-guard ] || cp -p power-guard power-guard.prev
[ ! -e /etc/power-guard.env ] || cp -p /etc/power-guard.env /etc/power-guard.env.prev
mv /etc/power-guard.env.new /etc/power-guard.env
mv power-guard.new power-guard
REMOTE

echo "==> installing cron entry (every minute)"
pve 'bash -s' <<'REMOTE'
cat > /etc/cron.d/power-guard <<'CRON'
# Graceful shutdown when the battery is nearly flat during a grid outage.
# Every minute: it needs to react inside the last hour of runtime, and a poll
# this cheap (one MQTT read) costs nothing.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
* * * * * root /usr/local/bin/power-guard >/dev/null 2>&1
CRON
chmod 644 /etc/cron.d/power-guard
systemctl restart cron 2>/dev/null || service cron restart 2>/dev/null || true
echo "  cron installed"
REMOTE

cat <<'EOF'

==> installed. It announces itself to Home Assistant on its next run. To know:

  Disable at any time:  ssh root@PVE 'touch /etc/power-guard.disabled'
  Watch it think:       ssh root@PVE 'tail -f /var/log/power-guard.log'
  Go back:              ssh root@PVE 'mv /usr/local/bin/power-guard.prev /usr/local/bin/power-guard
                          [ ! -e /etc/power-guard.env.prev ] || mv /etc/power-guard.env.prev /etc/power-guard.env'

  This only helps if the host powers itself back on when mains returns.
  Check the BIOS "Restore on AC power loss" setting is set to Power On —
  it cannot be read or set from the OS.
EOF
