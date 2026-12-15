#!/usr/bin/env bash
# Create the local Talos worker on station or homenode (Arch).
# Idempotent; run as root: sudo ./provisioning/laptop-vm.sh
# Then apply the matching provisioning/nodes/<VM name>.yaml patch.
set -euo pipefail

case "$(hostname -s)" in
  station)
    NIC=eno1
    MAC=52:54:00:10:20:50
    NAME=intel-w-laptopvm
    VCPUS=8
    MEM_MIB=16384
    DISK_GIB=400
    ;;
  homenode)
    NIC=enp0s31f6
    MAC=52:54:00:10:20:51
    NAME=intel-w-homenode
    VCPUS=4
    MEM_MIB=12288
    DISK_GIB=160
    # Wi-Fi is .202. Check the wired reservation before moving it to br0.
    wired=$NIC
    if [ -d /sys/class/net/br0 ]; then
      wired=br0
    fi
    if [ "$(cat /sys/class/net/$NIC/carrier)" != 1 ] ||
       ! ip -4 -o addr show dev "$wired" | grep -q ' inet 10\.10\.0\.203/24 '; then
      echo "Expected a wired link on $NIC with 10.10.0.203/24 on $wired" >&2
      exit 1
    fi
    ;;
  *)
    echo "Run on station or homenode" >&2
    exit 1
    ;;
esac
TALOS=v1.14.8
SCHEMATIC=53513e54bb39202f35694412577a6bc53d484744d35a126e5d42ef34785c0d83
ISO=/var/lib/libvirt/images/talos-$TALOS-$SCHEMATIC.iso

pacman -S --needed --noconfirm qemu-base libvirt virt-install
systemctl enable --now libvirtd

# Docker loads br_netfilter and sets FORWARD to DROP, which silently drops
# bridged VM traffic. Load the module at boot so these sysctls stick.
echo br_netfilter > /etc/modules-load.d/br_netfilter.conf
modprobe br_netfilter
cat > /etc/sysctl.d/99-bridge-nf.conf <<'EOF'
net.bridge.bridge-nf-call-iptables = 0
net.bridge.bridge-nf-call-ip6tables = 0
net.bridge.bridge-nf-call-arptables = 0
EOF
sysctl --system >/dev/null

# Keep the host's wired Kea reservation when moving the link to br0.
if ! nmcli -t -f NAME con show | grep -qx br0; then
  nic_mac=$(cat /sys/class/net/$NIC/address)
  nmcli con add type bridge ifname br0 con-name br0 \
    bridge.stp no ethernet.cloned-mac-address "$nic_mac" ipv4.method auto
  nmcli con add type bridge-slave ifname $NIC con-name br0-$NIC master br0
  old=$(nmcli -t -f NAME,DEVICE con show --active | awk -F: -v d=$NIC '$2==d{print $1}')
  [ -n "$old" ] && nmcli con mod "$old" connection.autoconnect no && nmcli con down "$old"
  nmcli con up br0
fi

[ -f "$ISO" ] || curl -fL -o "$ISO" \
  "https://factory.talos.dev/image/$SCHEMATIC/$TALOS/metal-amd64.iso"

if ! virsh dominfo $NAME >/dev/null 2>&1; then
  virt-install --name $NAME --osinfo linux2024 \
    --vcpus $VCPUS --memory $MEM_MIB --cpu host-passthrough \
    --disk size=$DISK_GIB,bus=virtio,format=qcow2 \
    --cdrom "$ISO" --boot hd,cdrom \
    --network bridge=br0,model=virtio,mac=$MAC \
    --channel unix,target.type=virtio,target.name=org.qemu.guest_agent.0 \
    --graphics none --noautoconsole --autostart
else
  # Resize an existing VM. --config only: it takes effect on the next cold boot.
  virsh setvcpus $NAME $VCPUS --maximum --config
  virsh setvcpus $NAME $VCPUS --config
  virsh setmaxmem $NAME ${MEM_MIB}M --config
  virsh setmem $NAME ${MEM_MIB}M --config
fi
virsh list --all
