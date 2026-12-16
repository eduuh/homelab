#!/usr/bin/env bash
#
# A health-check SSH key that works when 1Password is locked, and can do
# nothing but read status. Idempotent.
#   - ~/.ssh/homelab-health on this machine (NOT in 1Password; public half in
#     network/keys/homelab-health.pub)
#   - network/health/homelab-health installed root-owned on OPNsense, Proxmox
#     and the Solar Pi
#   - on each, the key is authorized only as
#       from="LAN,tailnet",command="<that report>",restrict
#     so sshd runs the report whatever the client asks: no shell, no
#     forwarding, no pty. On the Pi the login user is not root, so the forced
#     command is `sudo -n` of the same fixed script.
# Use:  network/health-report.sh

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"
KH="$REPO_ROOT/network/keys/known_hosts"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$KH"
          -o LogLevel=ERROR -o ConnectTimeout=8)
KEY="$HOME/.ssh/homelab-health"
FROM='from="10.10.0.0/24,100.64.0.0/10"'
SCRIPT="$REPO_ROOT/network/health/homelab-health"

[ -s "$KEY" ] || ssh-keygen -q -t ed25519 -N "" -C homelab-health -f "$KEY"
cp "$KEY.pub" "$REPO_ROOT/network/keys/homelab-health.pub"
pub=$(cat "$KEY.pub"); body=$(awk '{print $2}' <<< "$pub")
[[ "$pub" =~ ^ssh-ed25519\ [A-Za-z0-9+/]+=*\ homelab-health$ ]] || { echo "unexpected key format" >&2; exit 1; }

echo "==> Proxmox"
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" 'install -m 755 /dev/stdin /usr/local/bin/homelab-health' < "$SCRIPT"
printf '%s,command="/usr/local/bin/homelab-health",restrict %s\n' "$FROM" "$pub" \
  | ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "f=/root/.ssh/authorized_keys; grep -qF '$body' \$f || cat >> \$f"

echo "==> Solar Pi"
ssh "${SSH_OPTS[@]}" "$SOLARPI_USER@$SOLARPI_HOST" 'sudo install -m 755 -o root -g root /dev/stdin /usr/local/bin/homelab-health' < "$SCRIPT"
printf '%s,command="sudo -n /usr/local/bin/homelab-health",restrict %s\n' "$FROM" "$pub" \
  | ssh "${SSH_OPTS[@]}" "$SOLARPI_USER@$SOLARPI_HOST" "f=\$HOME/.ssh/authorized_keys; grep -qF '$body' \$f || cat >> \$f"

echo "==> OPNsense (root's keys live in its config; OPNsense rewrites authorized_keys from it)"
ssh "${SSH_OPTS[@]}" root@10.10.0.1 'cat > /usr/local/bin/homelab-health && chmod 755 /usr/local/bin/homelab-health' < "$SCRIPT"
ssh "${SSH_OPTS[@]}" root@10.10.0.1 'cat > /root/opnsense-add-key.php' < "$REPO_ROOT/network/health/opnsense-add-key.php"
printf '%s,command="/usr/local/bin/homelab-health",restrict %s\n' "$FROM" "$pub" \
  | ssh "${SSH_OPTS[@]}" root@10.10.0.1 'php /root/opnsense-add-key.php; rm -f /root/opnsense-add-key.php'
# Re-apply root's keys from a fresh process, so it reads the saved config.
ssh "${SSH_OPTS[@]}" root@10.10.0.1 "php -r 'require_once \"config.inc\"; require_once \"auth.inc\"; foreach (config_read_array(\"system\", \"user\") as \$u) if (\$u[\"name\"] === \"root\") local_user_set(\$u);'"
ssh "${SSH_OPTS[@]}" root@10.10.0.1 "grep -c 'homelab-health' /root/.ssh/authorized_keys | sed 's/^/  in authorized_keys: /'; grep -c '^[^#]' /root/.ssh/authorized_keys | sed 's/^/  root keys total: /'"

echo "==> done. Try: network/health-report.sh"
