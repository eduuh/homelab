#!/usr/bin/env bash
# Create the intel-w-laptopvm Talos worker on the Omarchy desktop (Arch).
# Idempotent; run as root: sudo ./provisioning/laptop-vm.sh
# Then apply provisioning/nodes/intel-w-laptopvm.yaml as that file describes.
set -euo pipefail

NIC=eno1
MAC=52:54:00:10:20:50
NAME=intel-w-laptopvm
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

# Move the desktop's wired link onto br0 so the VM sits on the OFFICE segment.
# br0 clones eno1's MAC, so Kea hands the desktop the same address as before.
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
    --vcpus 4 --memory 8192 --cpu host-passthrough \
    --disk size=400,bus=virtio,format=qcow2 \
    --cdrom "$ISO" --boot hd,cdrom \
    --network bridge=br0,model=virtio,mac=$MAC \
    --channel unix,target.type=virtio,target.name=org.qemu.guest_agent.0 \
    --graphics none --noautoconsole --autostart
fi
virsh list --all
