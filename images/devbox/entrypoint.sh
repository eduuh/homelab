#!/usr/bin/env bash
# Starts the dev box's two front doors and exits if either dies, so the pod
# restarts instead of running half-broken. Runs as root under tini.
set -euo pipefail

user="${DEVBOX_USER:-eduuh}"
home="/home/${user}"
state=/home/.devbox

install -d -m 0700 "${state}" "${state}/ssh"

# First start on an empty PVC: seed the home folder. Keyed on a marker, not on
# the directory, which a runtime or a stray mkdir may already have made.
if [[ ! -e "${state}/home-seeded" ]]; then
  echo "[devbox] seeding ${home} on the PVC"
  install -d "${home}"
  cp -an /etc/skel/. "${home}/"   # -a copies skel's own 0755 onto $home too
  chown -R 1000:1000 "${home}"
  chmod 0750 "${home}"
  touch "${state}/home-seeded"
fi

# Persistent ssh host key, so `ssh devbox` never warns about a changed key.
if [[ ! -f "${state}/ssh/ssh_host_ed25519_key" ]]; then
  ssh-keygen -q -t ed25519 -N '' -C devbox -f "${state}/ssh/ssh_host_ed25519_key"
fi
install -d -m 0755 /run/sshd

# Who may ssh in: the public keys on the GitHub account, refreshed on every
# start and cached on the PVC so a GitHub outage cannot lock you out. Add a key
# at github.com/settings/keys, then restart the pod. ~/.ssh/authorized_keys
# works as well, for keys that should not be on GitHub.
keys_user="${DEVBOX_GITHUB_KEYS_USER:-${user}}"
if curl -fsS --max-time 15 "https://github.com/${keys_user}.keys" -o "${state}/github.keys.new" \
    && grep -q '^ssh-' "${state}/github.keys.new"; then
  mv "${state}/github.keys.new" "${state}/github.keys"
else
  echo "[devbox] could not fetch github.com/${keys_user}.keys; using the cached copy" >&2
fi
install -d -m 0755 /etc/ssh/authorized_keys.d
if [[ -s "${state}/github.keys" ]]; then
  install -m 0644 "${state}/github.keys" "/etc/ssh/authorized_keys.d/${user}"
else
  echo "[devbox] no ssh keys yet: only the browser terminal will let you in" >&2
fi

/usr/sbin/sshd -D -e &

# Browser terminal, loopback only (published by the Tailscale sidecar). Every
# tab joins the same tmux session as ssh, so a browser and a laptop share it.
/usr/local/bin/ttyd \
  --interface 127.0.0.1 --port 7681 --writable \
  --client-option titleFixed=devbox \
  --client-option fontSize=15 \
  runuser --login "${user}" --command 'tmux new-session -A -s main' &

wait -n
echo "[devbox] a service exited; restarting the pod" >&2
exit 1
