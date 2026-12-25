#!/usr/bin/env bash
# Create the intel-w-desktop Talos worker on the Omarchy desktop (Arch).
# Idempotent; run as root: sudo ./provisioning/desktop-vm.sh
# Then apply provisioning/nodes/intel-w-desktop.yaml as that file describes.
set -euo pipefail

NIC=eno1
STATION_IP=10.10.0.204/24
GATEWAY=10.10.0.1
DNS=10.10.0.106,10.10.0.1
MAC=52:54:00:10:20:50
# Station's second NVMe, given whole to the VM. By partuuid: nvme0/nvme1 swap.
DISK=/dev/disk/by-partuuid/9463697d-72ca-402c-bb46-d7bcbf29fa2c
NAME=intel-w-desktop
# CPU: enough to hold every pod's CPU request on its own, so the cluster
# survives losing amd-w-minipc and KubeCPUOvercommit stays quiet (8.2 cores
# requested on 2026-12-16). Station has 12 threads; 10 leaves it two.
VCPUS=10
# Memory: the apps, plus the CI runner (cluster/apps/ci-runner.yaml), which peaked at
# 7 GiB with Docker on a mid-sized change. Leaves station 30 GiB.
MEM_MIB=32768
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

# Move the desktop's wired link onto br0 so the VM sits on the desktop's segment (the LAN).
# br0 clones eno1's MAC, so the Kea reservation for it still matches.
# The address is static: the nodes and Proxmox mount NFS from it by IP, and on
# 2026-12-22 the ISP router's DHCP leaked onto the LAN and handed station
# 192.168.100.22, which took NFS, the media stack and the Longhorn backups down.
br0_ip4=(ipv4.method manual ipv4.addresses "$STATION_IP" ipv4.gateway "$GATEWAY" ipv4.dns "$DNS")
cons=$(nmcli -t -f NAME con show)
if ! grep -qx br0 <<<"$cons"; then
  nic_mac=$(cat /sys/class/net/$NIC/address)
  nmcli con add type bridge ifname br0 con-name br0 \
    bridge.stp no ethernet.cloned-mac-address "$nic_mac" "${br0_ip4[@]}"
  nmcli con add type bridge-slave ifname $NIC con-name br0-$NIC master br0
  old=$(nmcli -t -f NAME,DEVICE con show --active | awk -F: -v d=$NIC '$2==d{print $1}')
  [ -n "$old" ] && nmcli con mod "$old" connection.autoconnect no && nmcli con down "$old"
  nmcli con up br0
else
  # An existing br0 may still be on DHCP. reapply changes the address in place;
  # `con up` would re-create the bridge and drop the VM's vnet0 out of it.
  nmcli con mod br0 "${br0_ip4[@]}"
  nmcli device reapply br0
fi

[ -f "$ISO" ] || curl -fL -o "$ISO" \
  "https://factory.talos.dev/image/$SCHEMATIC/$TALOS/metal-amd64.iso"

# The VM was called intel-w-laptopvm until the rename. Creating $NAME beside it
# would put two VMs on one MAC and node address, so rename the old one first.
if virsh dominfo intel-w-laptopvm >/dev/null 2>&1; then
  echo "intel-w-laptopvm still exists: shut it down, then virsh domrename intel-w-laptopvm $NAME" >&2
  exit 1
fi

if ! virsh dominfo $NAME >/dev/null 2>&1; then
  virt-install --name $NAME --osinfo linux2024 \
    --vcpus $VCPUS --memory $MEM_MIB --cpu host-passthrough \
    --disk path=$DISK,bus=virtio,format=raw,driver.discard=unmap \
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
