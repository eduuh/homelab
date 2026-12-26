#!/bin/sh
# The image's own entrypoint maps IDs from 100000 up; this pod has only 65536.
# Every ID but 0 and rootless's own 1000: containers need up to 65534, nobody,
# or apt-get fails in image builds.
set -eu
printf 'rootless:1:999\nrootless:1001:64535\n' | tee /etc/subuid >/etc/subgid
mkdir -p /run/user/1000
chown rootless:rootless /run/user/1000 /home/rootless/.local/share/docker /docker
# The node's disks as they were when the pod started, a mount each. Longhorn's
# come and go, and Docker starts no privileged container, so no image builder,
# once one here is stale.
for disk in /dev/bsg/* /dev/longhorn/* /dev/sd* /dev/sg*; do
  [ -e "$disk" ] || continue
  # umount also takes a mounted filesystem's device, which would detach /data.
  if grep -q "^$disk " /proc/mounts; then continue; fi
  if umount "$disk"; then rm "$disk"; fi
done
exec su -s /bin/sh rootless -c "
  export HOME=/home/rootless XDG_RUNTIME_DIR=/run/user/1000 PATH=$PATH
  exec rootlesskit --net=slirp4netns --mtu=1500 --disable-host-loopback \
    --port-driver=builtin --copy-up=/etc --copy-up=/run \
    dockerd --rootless --host=$DOCKER_HOST"
