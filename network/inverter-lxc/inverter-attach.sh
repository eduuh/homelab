#!/usr/bin/env bash
#
# On Proxmox, as /usr/local/bin/inverter-attach. Gives the inverter's USB cable to
# its container. udev runs it whenever the cable appears, at boot or plugged in.
#
# The container restarts each time: its /dev/inverter is a copy of the device
# number, which can change on replugging. It takes a few seconds.

set -euo pipefail
ctid=$1

[ -c /dev/inverter ] || { echo "no inverter cable plugged in" >&2; exit 1; }

# Home Assistant's Zigbee stick has the cable's USB ID (10c4:ea60). A VM that asks
# for that ID, not for a port, can take the cable instead.
if grep -lE '^usb[0-9]+:.*host=10c4:ea60' /etc/pve/qemu-server/*.conf; then
  echo "that VM claims USB devices by ID and could take the inverter; pin it to a port first" >&2
  exit 1
fi

if [ "$(pct status "$ctid")" = "status: running" ]; then pct shutdown "$ctid" --forceStop 1 --timeout 20; fi
pct set "$ctid" --dev0 /dev/inverter,gid=20 # dialout
pct start "$ctid"
echo "inverter cable attached to container $ctid"
