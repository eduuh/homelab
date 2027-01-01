#!/usr/bin/env bash
#
#   deploy-inverter-lxc.sh          create or update the container
#   deploy-inverter-lxc.sh --list   the serial cables plugged into Proxmox, and what to
#                                   put in solar.toml for each; changes nothing
#
# The inverter container: the readers of the inverters and batteries in solar.toml, and the
# MQTT broker. This runs proxmox/deploy.sh of eduuh/inverter-view, at the commit in
# inverter-view.sh, for this house. network/README.md, "Inverter container".

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/inverter-view.sh"
fetch_inverter_view

PVE="$PVE_USER@$PVE_HOST" PVE_KEY="$REPO_ROOT/$PVE_KEY" KNOWN_HOSTS="$REPO_ROOT/network/keys/known_hosts" \
  bash "$INVERTER_VIEW/proxmox/deploy.sh" "$@" "$REPO_ROOT/network/solar.toml"
