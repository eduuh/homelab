#!/usr/bin/env bash
#
# On Proxmox, as /usr/local/bin/inverter-attach. Gives the inverter's and the
# battery's USB cables to their container. udev runs it whenever one of them
# appears, at boot or plugged in.
#
#   inverter-attach <ctid>                attach the cables that are plugged in
#   inverter-attach <ctid> drop-missing   at boot, before the guests start
#
# The container restarts when a cable is new to it: its /dev/inverter is a copy of
# the device number, which can change on replugging. It takes a few seconds, and the
# MQTT broker is in there, so a cable that came back under its old number is left be.
#
# Proxmox refuses to start a container with a device that is missing. So one that is
# not plugged in is always taken out of the config before a start.

set -euo pipefail
ctid=$1 mode=${2:-attach}
conf=/etc/pve/lxc/$ctid.conf

claimed() { # a VM that asks for this USB ID, not for a port, can take the cable
  grep -lE "^usb[0-9]+:.*host=$1" /etc/pve/qemu-server/*.conf
}
number() { # of a cable on this host, empty when it is not plugged in
  if [ -c "/dev/$1" ]; then stat -Lc '%t:%T' "/dev/$1"; fi
}
drop() { # <dev0|dev1>
  if grep -q "^$1:" "$conf"; then pct set "$ctid" --delete "$1"; fi
}
up_to_date() { # the container already has every cable that is plugged in
  [ "$(pct status "$ctid")" = "status: running" ] || return 1
  local slot name want
  for slot in 0 1; do
    name=${cables[$slot]} want=$(number "${cables[$slot]}")
    [ -z "$want" ] && continue
    grep -q "^dev$slot:" "$conf" || return 1
    [ "$(pct exec "$ctid" -- stat -c '%t:%T' "/dev/$name" 2>/dev/null)" = "$want" ] || return 1
  done
}

cables=(inverter battery)

if [ "$mode" = drop-missing ]; then
  for slot in 0 1; do
    if [ -z "$(number "${cables[$slot]}")" ]; then drop "dev$slot"; fi
  done
  exit 0
fi

# Home Assistant's Zigbee stick has the inverter cable's USB ID.
if claimed 10c4:ea60; then
  echo "that VM claims USB devices by ID and could take the inverter; pin it to a port first" >&2
  exit 1
fi
if claimed 1a86:7523; then
  echo "that VM claims USB devices by ID and could take the battery; pin it to a port first" >&2
  exit 1
fi

# Again if the other cable appeared meanwhile: udev does not start this twice at once.
for _ in 1 2 3; do
  if up_to_date; then echo "container $ctid has its cables"; exit 0; fi
  if [ "$(pct status "$ctid")" = "status: running" ]; then pct shutdown "$ctid" --forceStop 1 --timeout 20; fi
  for slot in 0 1; do
    name=${cables[$slot]}
    if [ -n "$(number "$name")" ]; then
      pct set "$ctid" "--dev$slot" "/dev/$name,gid=20" # dialout
    else
      drop "dev$slot"
    fi
  done
  pct start "$ctid"
  # stat needs the container's own /dev, which is there once it runs.
  for _ in 1 2 3 4 5; do pct exec "$ctid" -- true 2>/dev/null && break; sleep 1; done
done
up_to_date || { echo "container $ctid did not get its cables" >&2; exit 1; }
echo "container $ctid has its cables"
