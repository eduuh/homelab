# Source me (bash or zsh): exports SOPS_AGE_KEY_FILE, KUBECONFIG, TALOSCONFIG.
#
# Secrets are decrypted into $XDG_RUNTIME_DIR (tmpfs): gone on reboot, never on
# disk. Only the age key comes from 1Password, once per boot; kubeconfig and
# talosconfig are decrypted from provisioning/ with it.
#
# With the homelab-agent service-account token (read-only on the homelab-ops
# vault) in the login keyring, `op` never asks for approval, so agents can run
# this unattended. Without it, `op` falls back to the desktop app and prompts once.

_hl_repo="$(git -C "$(dirname "${BASH_SOURCE[0]:-${(%):-%x}}")" rev-parse --show-toplevel)"
_hl_dir="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/homelab"
_hl_key_ref="${HOMELAB_AGE_KEY_REF:-op://homelab-ops/sops-age-key/private-key}"

_hl_load() {
  (umask 077 && mkdir -p "$_hl_dir") || return 1

  if [ ! -s "$_hl_dir/age.key" ]; then
    local token
    token="$(secret-tool lookup service op-homelab-agent 2>/dev/null)"
    if [ -n "$token" ]; then
      OP_SERVICE_ACCOUNT_TOKEN="$token" op read "$_hl_key_ref" >"$_hl_dir/age.key.tmp"
    else
      op read "$_hl_key_ref" >"$_hl_dir/age.key.tmp"
    fi || { rm -f "$_hl_dir/age.key.tmp"; echo "homelab-env: could not read $_hl_key_ref" >&2; return 1; }
    chmod 600 "$_hl_dir/age.key.tmp" && mv "$_hl_dir/age.key.tmp" "$_hl_dir/age.key"
  fi
  export SOPS_AGE_KEY_FILE="$_hl_dir/age.key"

  local f
  for f in kubeconfig talosconfig; do
    if [ ! -s "$_hl_dir/$f" ] || [ "$_hl_repo/provisioning/$f" -nt "$_hl_dir/$f" ]; then
      (umask 077 && sops -d "$_hl_repo/provisioning/$f" >"$_hl_dir/$f") || { rm -f "$_hl_dir/$f"; return 1; }
    fi
  done
  export KUBECONFIG="$_hl_dir/kubeconfig" TALOSCONFIG="$_hl_dir/talosconfig"
}

_hl_load
