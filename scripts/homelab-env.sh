# shellcheck shell=bash
# Source me (bash or zsh): exports SOPS_AGE_KEY_FILE, KUBECONFIG, TALOSCONFIG,
# and HOMELAB_SSH_AUTH_SOCK - an ssh-agent holding the device SSH keys.
#
# Secrets are decrypted into $XDG_RUNTIME_DIR (tmpfs on Linux): gone on reboot,
# never on disk. macOS has no runtime dir, so there they go to the per-user $TMPDIR. Only the age key comes from 1Password, once per boot; kubeconfig and
# talosconfig are decrypted from provisioning/ with it.
#
# 1Password is read through `opa` (dotfiles: the machine's agent service account,
# token in the login keyring or Keychain), which never asks for approval, so agents
# run this unattended. Without it, plain `op` prompts once for the age key, and the
# device keys stay with the 1Password SSH agent (which prompts per use).

# shellcheck disable=SC2296  # ${(%):-%x} is zsh's BASH_SOURCE
_hl_repo="$(git -C "$(dirname "${BASH_SOURCE[0]:-${(%):-%x}}")" rev-parse --show-toplevel)"
_hl_dir="${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/homelab"
_hl_key_ref="${HOMELAB_AGE_KEY_REF:-op://homelab-ops/sops-age-key/private-key}"

_hl_load() {
  (umask 077 && mkdir -p "$_hl_dir") || return 1

  local opa_ok=""
  command -v opa >/dev/null 2>&1 && opa whoami >/dev/null 2>&1 && opa_ok=1

  if [ ! -s "$_hl_dir/age.key" ]; then
    if [ -n "$opa_ok" ]; then
      opa read "$_hl_key_ref" >"$_hl_dir/age.key.tmp"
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

  # Device SSH keys live only in this agent's memory. ssh-add -l: 0 has keys,
  # 1 running but empty, 2 no agent.
  [ -n "$opa_ok" ] || return 0
  local sock="$_hl_dir/ssh-agent.sock" rc=0
  SSH_AUTH_SOCK="$sock" ssh-add -l >/dev/null 2>&1 || rc=$?
  if [ "$rc" = 2 ]; then
    rm -f "$sock"
    ssh-agent -a "$sock" >/dev/null || return 1
  fi
  if [ "$rc" != 0 ]; then
    opa item list --vault homelab-ops --categories "SSH Key" --format json |
      # On Windows jq and op write CRLF, and ssh-add rejects a key with CRs in it.
      jq -r '.[].id' | tr -d '\r' | while read -r id; do
        opa read "op://homelab-ops/$id/private key?ssh-format=openssh" | tr -d '\r' |
          SSH_AUTH_SOCK="$sock" ssh-add -q - 2>/dev/null
      done
  fi
  export HOMELAB_SSH_AUTH_SOCK="$sock"
}

_hl_load
