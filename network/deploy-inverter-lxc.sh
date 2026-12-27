#!/usr/bin/env bash
#
# Create (once) and update the inverter container: network/pi/inverter_bridge.py in
# Proxmox LXC 104 at 10.10.0.205. Idempotent, and it downloads nothing: Debian's
# template already has Python. Safe before the cable is moved; the container then
# waits for it. Moving the cable and going back: network/README.md, "Inverter
# container".

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$REPO_ROOT/network/inverter-lxc"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o LogLevel=ERROR
          -o "UserKnownHostsFile=$REPO_ROOT/network/keys/known_hosts"
          -o IdentitiesOnly=yes -i "$REPO_ROOT/$PVE_KEY")
pve() { ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "$@"; }
put() { # put <local file> <path in the container>
  pve "pct exec $INVERTER_CTID -- sh -c 'cat > $2'" <"$1"
}

echo "==> container $INVERTER_CTID"
pve bash -s -- "$INVERTER_CTID" "$INVERTER_HOST" <<'REMOTE'
set -euo pipefail
ctid=$1 ip=$2
if pct config "$ctid" >/dev/null 2>&1; then
  pct config "$ctid" | grep -qx 'hostname: inverter' ||
    { echo "guest $ctid exists and is not the inverter container" >&2; exit 1; }
  [ "$(pct status "$ctid")" = "status: running" ] || pct start "$ctid"
else
  if ping -c2 -W1 "$ip" >/dev/null 2>&1 || ip neigh show "$ip" | grep -q lladdr; then
    echo "$ip is already in use" >&2; exit 1
  fi
  template=$(pveam list local | awk '/debian-12-standard/ {print $1}' | sort -V | tail -1)
  [ -n "$template" ] || { echo "no debian-12-standard template in local" >&2; exit 1; }
  # nesting: systemd needs it for DynamicUser and LoadCredential.
  pct create "$ctid" "$template" --hostname inverter --unprivileged 1 --features nesting=1 \
    --cores 1 --memory 128 --swap 128 --rootfs local-lvm:2 \
    --net0 "name=eth0,bridge=vmbr0,ip=$ip/24,gw=10.10.0.1" --nameserver 10.10.0.106 \
    --onboot 1 --startup order=3 --start 1
fi
for _ in $(seq 30); do
  pct exec "$ctid" -- test -d /run/systemd/system && exit 0
  sleep 1
done
echo "the container did not boot" >&2; exit 1
REMOTE

echo "==> bridge"
put "$REPO_ROOT/network/pi/inverter_bridge.py" /opt/inverter_bridge.py
put "$SRC/inverter-bridge.service" /etc/systemd/system/inverter-bridge.service
printf 'BROKER=%s\nMETRICS_PORT=%s\n' "$SOLARPI_HOST" "$INVERTER_METRICS_PORT" |
  put /dev/stdin /etc/inverter-bridge.env
# From Proxmox straight into the container; it never reaches this machine.
pve "pct exec $INVERTER_CTID -- sh -c 'umask 077; cat > /etc/inverter-bridge.pass' < /etc/power-guard.pass"
pve "pct exec $INVERTER_CTID -- sh -c 'systemctl daemon-reload && systemctl enable -q inverter-bridge && systemctl restart inverter-bridge'"

echo "==> USB cable rule on $PVE_HOST"
pve 'install -m 755 /dev/stdin /usr/local/bin/inverter-attach' <"$SRC/inverter-attach.sh"
# By serial number: the Zigbee stick has the same USB ID.
pve 'cat > /etc/udev/rules.d/99-inverter.rules' <<EOF
SUBSYSTEM=="tty", ENV{ID_SERIAL_SHORT}=="$INVERTER_USB_SERIAL", SYMLINK+="inverter", TAG+="systemd", ENV{SYSTEMD_WANTS}+="inverter-attach.service"
EOF
# After pve-guests, so that at boot the container is not started twice at once.
pve 'cat > /etc/systemd/system/inverter-attach.service' <<EOF
[Unit]
Description=Give the inverter's USB cable to container $INVERTER_CTID
After=pve-guests.service
[Service]
Type=oneshot
ExecStart=/usr/local/bin/inverter-attach $INVERTER_CTID
EOF
pve 'systemctl daemon-reload && udevadm control --reload && udevadm trigger -s tty -c add && udevadm settle
  if [ -c /dev/inverter ]; then systemctl start inverter-attach; fi'

echo "==> checking http://$INVERTER_HOST:$INVERTER_METRICS_PORT/metrics"
pve python3 - "http://$INVERTER_HOST:$INVERTER_METRICS_PORT/metrics" <<'REMOTE'
import sys, time, urllib.request
for _ in range(30):
    try:
        text = urllib.request.urlopen(sys.argv[1], timeout=2).read().decode()
        break
    except OSError:
        time.sleep(1)
else:
    sys.exit("the bridge does not answer")
print("    reading the inverter" if "\ninverter_up 1" in text else "    running, waiting for the inverter")
REMOTE

if pve "grep -qE '^usb[0-9]+:.*host=10c4:ea60' /etc/pve/qemu-server/*.conf"; then
  echo "==> BEFORE moving the cable: pin Home Assistant's Zigbee stick to its port,"
  echo "    see \"Inverter container\" in network/README.md"
fi
