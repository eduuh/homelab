#!/usr/bin/env bash
#
# Snapshot every network device's configuration into this repo.
#
#   ./network/backup.sh            # collect everything reachable
#   ./network/backup.sh opnsense   # collect one device
#
# Two kinds of output:
#
#   secrets/  raw configs, SOPS-encrypted. These contain password hashes,
#             TLS private keys and API tokens, so they are encrypted before
#             they ever touch the working tree.
#   plain/    derived, human-readable views with secrets stripped - also
#             SOPS-encrypted, because together they are a full map of the
#             network (firewall rules, every MAC, VPN layout) and the repo is
#             public. `git diff` still shows them as text once
#             ./network/install-hooks.sh has registered the sops textconv.
#
# Authentication is SSH public key only — no passwords live in this repo.
# See README.md for the one-time key setup.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NET_DIR="$REPO_ROOT/network"
VIEWS="$NET_DIR/plain"
SECRETS="$NET_DIR/secrets"
# The collectors write readable views into $PLAIN; that is a private scratch
# directory, and each view is sealed into $VIEWS after the run. The plaintext
# never lands in the working tree.
PLAIN=$(mktemp -d)
trap 'rm -rf "$PLAIN"' EXIT

# shellcheck source=/dev/null
source "$NET_DIR/hosts.env"

# Unattended runs sign with the device keys loaded by homelab-env.sh (service
# account, no prompt); without it the 1Password agent signs, prompting.
# shellcheck source=../scripts/homelab-env.sh
source "$REPO_ROOT/scripts/homelab-env.sh" 2>/dev/null || true
[[ -n "${HOMELAB_SSH_AUTH_SOCK:-}" ]] && export SSH_AUTH_SOCK="$HOMELAB_SSH_AUTH_SOCK"

# macOS clients can hit a spurious "no route to host" from ssh(1) while the
# host is plainly reachable; routing the connection through nc(1) sidesteps it
# and is harmless everywhere else.
SSH_OPTS=(
  -o BatchMode=yes
  -o StrictHostKeyChecking=no
  -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR
  -o ConnectTimeout=8
)

[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")
# An IdentityAgent in ~/.ssh/config (1Password) beats SSH_AUTH_SOCK, so name it.
[[ -n "${HOMELAB_SSH_AUTH_SOCK:-}" ]] && SSH_OPTS+=(-o "IdentityAgent=$HOMELAB_SSH_AUTH_SOCK")

# Keys are PUBLIC halves (network/keys/); the agent above signs. IdentitiesOnly
# stops ssh offering every agent key in turn and hitting the server's auth limit.
OPN_SSH=("${SSH_OPTS[@]}" -o IdentitiesOnly=yes -i "$REPO_ROOT/$OPN_KEY")
PVE_SSH=("${SSH_OPTS[@]}" -o IdentitiesOnly=yes -i "$REPO_ROOT/$PVE_KEY")
PI1_SSH=("${SSH_OPTS[@]}" -o IdentitiesOnly=yes -i "$REPO_ROOT/$PIHOLE1_KEY")

mkdir -p "$VIEWS" "$SECRETS"

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[skip]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[fail]\033[0m %s\n' "$*" >&2; exit 1; }

command -v sops >/dev/null || die "sops not installed (brew install sops)"

reachable() {
  local host=$1
  [[ -n "$host" ]] || return 1
  timeout 4 bash -c "</dev/tcp/$host/22" >/dev/null 2>&1
}

# Encrypt stdin straight into secrets/ — the plaintext never lands on disk.
# --filename-override is what lets .sops.yaml match: sops otherwise sees the
# input path as /dev/stdin and finds no creation rule.
# sops re-encrypts with a fresh nonce on every run, so a sealed file ALWAYS
# differs byte-for-byte even when the plaintext is identical. Left alone that
# puts a diff in every commit and makes `git log` useless for answering "did this
# secret actually change?".
#
# So: hash the plaintext, keep the hash beside the sealed file, and re-encrypt
# only when it moves.
#
# The recipient is part of the key, and that is not paranoia. This repo has
# already been re-keyed once, and the previous age identity is lost. Hashing the
# plaintext alone would have happily "skipped" every file as unchanged and left
# the whole secrets/ tree encrypted to a key nobody holds — a backup that reports
# success and cannot be restored.
#
# Usage: seal NAME [DIR]   - DIR defaults to secrets/; plain/ views pass $VIEWS.
seal() {
  # NOT `local name="$1" out="$SECRETS/$name"` on one line: bash expands every
  # argument to `local` before performing any of the assignments, so $name is
  # still unset at expansion time and `set -u` kills the run.
  local name="$1"
  local dir="${2:-$SECRETS}"
  local out="$dir/$name"
  local sums="$dir/.plaintext-sha256"
  local tmp new old policy
  tmp=$(mktemp)
  cat > "$tmp"
  # Refuse to seal nothing. Under `pipefail` a failed `ssh ... | seal x` still
  # runs seal on an empty stream, which encrypts zero bytes and logs "sealed" -
  # a backup that reports success and restores nothing. Leave the previous sealed
  # copy and the ledger untouched so the next good run replaces it properly.
  if [[ ! -s "$tmp" ]]; then
    warn "refusing to seal $name — source produced no data (keeping previous copy)"
    rm -f "$tmp"
    return 1
  fi

  new=$(shasum -a 256 < "$tmp" | awk '{print $1}')
  policy=$(shasum -a 256 < "$REPO_ROOT/.sops.yaml" | awk '{print $1}' | cut -c1-12)
  # `|| true` is load-bearing: this runs under `set -euo pipefail` and on a first
  # run the ledger does not exist, so awk would exit non-zero and kill the backup.
  old=$(awk -v n="$name" '$3 == n {print $1 ":" $2}' "$sums" 2>/dev/null || true)

  if [[ -s "$out" && "$old" == "$new:$policy" ]]; then
    log "unchanged $name (kept sealed copy, no re-encrypt)"
    rm -f "$tmp"
    return
  fi

  # Encrypt beside the target, not into it: `> "$out"` truncates before sops
  # runs, so a sops that fails to start left a 0-byte sealed copy behind.
  if ! sops --encrypt --input-type binary --output-type binary \
    --filename-override "${out#"$REPO_ROOT"/}" "$tmp" > "$out.new"; then
    warn "sops failed to seal $name (keeping previous copy)"
    rm -f "$tmp" "$out.new"
    return 1
  fi
  mv "$out.new" "$out"
  { awk -v n="$name" '$3 != n' "$sums" 2>/dev/null || true
    printf '%s  %s  %s\n' "$new" "$policy" "$name"; } \
    | sort -k3 > "$sums.tmp" && mv "$sums.tmp" "$sums"
  rm -f "$tmp"
  log "sealed $name"
}

# ---------------------------------------------------------------- OPNsense --

backup_opnsense() {
  reachable "$OPN_HOST" || { warn "OPNsense $OPN_HOST unreachable"; return; }
  log "OPNsense $OPN_HOST"

  ssh "${OPN_SSH[@]}" "$OPN_USER@$OPN_HOST" 'cat /conf/config.xml' \
    | seal opnsense-config.xml

  ssh "${OPN_SSH[@]}" "$OPN_USER@$OPN_HOST" 'sh -s' > "$PLAIN/opnsense.txt" <<'REMOTE'
echo "### version"
opnsense-version

echo
echo "### interfaces"
python3 - <<'PY'
import xml.etree.ElementTree as ET
root = ET.parse('/conf/config.xml').getroot()
for iface in root.find('interfaces'):
    d = {c.tag: c.text for c in iface}
    state = 'up' if 'enable' in d else 'DISABLED'
    addr = d.get('ipaddr') or '-'
    if d.get('subnet'):
        addr += '/' + d['subnet']
    print(f"{iface.tag:8} {d.get('if',''):10} {d.get('descr') or '-':10} {addr:18} {state}")
PY

echo
echo "### vlans"
python3 - <<'PY'
import xml.etree.ElementTree as ET
root = ET.parse('/conf/config.xml').getroot()
v = root.find('.//vlans')
if v is None:
    print('none')
else:
    for vlan in v:
        d = {c.tag: c.text for c in vlan}
        print(f"{d.get('vlanif',''):10} parent={d.get('if',''):8} tag={d.get('tag',''):5} {d.get('descr') or ''}")
PY

echo
echo "### firewall rules (in evaluation order)"
python3 - <<'PY'
import xml.etree.ElementTree as ET
root = ET.parse('/conf/config.xml').getroot()
f = root.find('filter')
for rule in (f or []):
    def g(tag, default='-'):
        e = rule.find(tag)
        return e.text if e is not None and e.text else default
    def endpoint(tag):
        e = rule.find(tag)
        if e is None:
            return 'any'
        bits = []
        for c in e:
            bits.append(c.text if c.text else c.tag.replace('any', 'any'))
        return ' '.join(bits) or 'any'
    flag = ' [DISABLED]' if rule.find('disabled') is not None else ''
    print(f"{g('interface'):6} {g('type'):5} {g('protocol','any'):8} "
          f"{endpoint('source'):20} -> {endpoint('destination'):24} {g('descr','')}{flag}")
PY

echo
echo "### NAT mode"
python3 -c "import xml.etree.ElementTree as ET; r=ET.parse('/conf/config.xml').getroot(); n=r.find('.//nat/outbound/mode'); print(n.text if n is not None else 'automatic')"

echo
echo "### Kea DHCPv4 subnets"
python3 - <<'PY'
import json
try:
    cfg = json.load(open('/usr/local/etc/kea/kea-dhcp4.conf'))
except Exception as exc:
    print('unavailable:', exc)
    raise SystemExit
d4 = cfg.get('Dhcp4', {})
print('listening on:', ', '.join(d4.get('interfaces-config', {}).get('interfaces', [])))
for s in d4.get('subnet4', []):
    opts = {o['name']: o['data'] for o in s.get('option-data', [])}
    pools = ', '.join(p['pool'] for p in s.get('pools', []))
    print(f"  {s['subnet']:16} pool={pools:26} gw={opts.get('routers','-'):12} dns={opts.get('domain-name-servers','-')}")
    for r in s.get('reservations', []):
        print(f"      reserve {r['ip-address']:12} {r['hw-address']:18} {r.get('hostname','')}")
PY

echo
echo "### services"
for svc in kea-dhcp4 unbound suricata openvpn tailscaled; do
  if pgrep -qf "$svc"; then echo "  $svc: running"; else echo "  $svc: stopped"; fi
done
# WireGuard runs in-kernel here (if_wg), so there is no daemon to pgrep for and
# the old `wireguard` entry reported "stopped" while the tunnel was plainly up
# and carrying an address. A line that is always wrong is worse than no line:
# report the interface, which is the thing that is actually either up or down.
for wgif in $(ifconfig -l | tr " " "\n" | grep "^wg"); do
  if ifconfig "$wgif" | grep -q "UP"; then
    echo "  wireguard $wgif: up"
  else
    echo "  wireguard $wgif: down"
  fi
done

echo
echo "### active pf rules"
pfctl -sr
REMOTE

  log "wrote plain/opnsense.txt"
}

# ----------------------------------------------------------------- Proxmox --

backup_proxmox() {
  reachable "$PVE_HOST" || { warn "Proxmox $PVE_HOST unreachable"; return; }
  log "Proxmox $PVE_HOST"

  ssh "${PVE_SSH[@]}" "$PVE_USER@$PVE_HOST" 'bash -s' > "$PLAIN/proxmox.txt" <<'REMOTE'
echo "### version"
pveversion

echo
echo "### /etc/network/interfaces"
cat /etc/network/interfaces

echo
echo "### link state"
ip -br link

echo
echo "### addresses"
ip -br addr

echo
echo "### PCI passthrough bindings"
lspci -nnk | grep -A3 -i ethernet || true

echo
echo "### guests"
qm list || true
pct list || true

echo
for id in $(qm list 2>/dev/null | awk 'NR>1 {print $1}'); do
  echo "### VM $id config"
  qm config "$id"
  echo
done

for id in $(pct list 2>/dev/null | awk 'NR>1 {print $1}'); do
  echo "### CT $id config"
  pct config "$id"
  echo
done

echo "### storage"
pvesm status || true

# Backup jobs are config too, and they are the config you least want to
# discover is missing. Capturing the schedule here means a rebuilt host can
# have its retention policy restored rather than reinvented.
echo
echo "### backup jobs"
cat /etc/pve/jobs.cfg 2>/dev/null || echo "(no jobs.cfg — nothing is being backed up)"

echo
echo "### backups on disk"
ls -lh /var/lib/vz/dump/ 2>/dev/null | tail -n +2 || echo "(dump dir empty)"
REMOTE

  log "wrote plain/proxmox.txt"
}

# ---------------------------------------------------------------- MikroTik --

backup_mikrotik() {
  if [[ -z "${HEX_HOST:-}" ]]; then
    warn "MikroTik hEX not in inventory (set HEX_HOST in hosts.env)"
    return
  fi
  reachable "$HEX_HOST" || { warn "MikroTik hEX $HEX_HOST unreachable"; return; }
  log "MikroTik hEX $HEX_HOST"

  local mtk_opts=("${SSH_OPTS[@]}" -o IdentitiesOnly=yes -i "$REPO_ROOT/$HEX_KEY")

  # RouterOS 7: a bare `/export` HIDES sensitive values (the reverse of v6,
  # where hide-sensitive was opt-in), so the readable view is the plain export
  # and the sealed full copy needs `show-sensitive`.
  # RouterOS stamps the export with the current time. That is provenance the git
  # commit already records, and leaving it in means every run produces a diff -
  # and, now that seal() hashes the plaintext, a pointless re-encrypt every time.
  # Drop just that line (v6 and v7 formats); `# model =` / `# software id` stay.
  local strip_stamp='/^# ([a-z]{3}\/[0-9]{1,2}\/[0-9]{4}|[0-9]{4}-[0-9]{2}-[0-9]{2}) [0-9:]+ by RouterOS/d'

  ssh "${mtk_opts[@]}" "$HEX_USER@$HEX_HOST" '/export' \
    | tr -d '\r' | sed -E "$strip_stamp" > "$PLAIN/mikrotik.rsc"
  ssh "${mtk_opts[@]}" "$HEX_USER@$HEX_HOST" '/export show-sensitive' \
    | tr -d '\r' | sed -E "$strip_stamp" | seal mikrotik-full.rsc

  log "wrote plain/mikrotik.rsc"
}

# --------------------------------------------------------- Home Assistant --

backup_homeassistant() {
  if [[ -z "${HA_HOST:-}" ]]; then warn "Home Assistant not in inventory"; return; fi
  if ! timeout 4 bash -c "</dev/tcp/$HA_HOST/80" >/dev/null 2>&1; then
    warn "Home Assistant $HA_HOST unreachable"; return
  fi
  log "Home Assistant $HA_HOST"
  {
    echo "### reachability"
    curl -s -o /dev/null -w "  http://$HA_HOST/  HTTP %{http_code}\n" --max-time 10 "http://$HA_HOST/"
    echo
    echo "### onboarding progress"
    curl -s --max-time 10 "http://$HA_HOST/api/onboarding" 2>/dev/null \
      | python3 -c "import json,sys
try:
    for s in json.load(sys.stdin): print(f\"  {s['step']:14} {'done' if s['done'] else 'PENDING'}\")
except Exception: print('  (not readable — already onboarded, which is fine)')" 2>/dev/null
    echo
    echo "### VM definition (this is what you rebuild from)"
    ssh "${PVE_SSH[@]}" "$PVE_USER@$PVE_HOST" "qm config ${HA_CTID:-102}" 2>/dev/null | sed "s/^/  /"

    # Read the inside of the VM through the qemu guest agent. Not a substitute
    # for HA's own backup — it captures no database and no secrets — but it puts
    # the things that only exist inside the appliance into a diff. The point is
    # drift: an automation edited in the UI, or an entity newly exposed to a
    # language model, should show up here rather than only in HA's private
    # storage where nobody looks until a rebuild.
    # Base64 in both directions. Inbound so quoting survives two shells; and
    # outbound because Proxmox's guest-exec JSON mangles non-ASCII — em dashes
    # in the automation names came back as "â" and made every snapshot diff
    # dirty against itself. Keeping the wire pure ASCII removes the question.
    ha_read() {
      local b64; b64=$(printf '%s' "$1" | base64 | tr -d '\n')
      ssh "${PVE_SSH[@]}" "$PVE_USER@$PVE_HOST" \
        "qm guest exec ${HA_CTID:-102} -- /bin/sh -c 'echo $b64 | base64 -d | /bin/sh | base64 -w0'" 2>/dev/null \
        | python3 -c "import sys,json,base64
try:
    raw = json.load(sys.stdin).get('out-data','').strip()
    sys.stdout.write(base64.b64decode(raw).decode('utf-8','replace').rstrip()+'\n')
except Exception: print('  (guest agent unavailable)')" 2>/dev/null
    }

    HACFG=/mnt/data/supervisor/homeassistant

    echo
    echo "### versions"
    ha_read "ha core info --raw-json 2>/dev/null" \
      | python3 -c "import sys,json
try:
    d=json.load(sys.stdin)['data']
    print(f\"  core {d.get('version')} (latest {d.get('version_latest')})\")
except Exception: print('  (unreadable)')" 2>/dev/null

    echo
    echo "### automations (alias per id — drift shows here)"
    ha_read "grep -E '^- id:|^  alias:' $HACFG/automations.yaml 2>/dev/null" \
      | paste - - 2>/dev/null | sed 's/^/  /'

    echo
    echo "### scripts"
    ha_read "grep -E '^[a-z_]+:' $HACFG/scripts.yaml 2>/dev/null" | sed 's/^/  /'

    echo
    echo "### configuration.yaml includes"
    ha_read "grep -E '!include' $HACFG/configuration.yaml 2>/dev/null" | sed 's/^/  /'

    echo
    echo "### entities exposed to Assist / MCP"
    echo "    (what a language model can see in this house — review changes here)"
    ha_read "cat $HACFG/.storage/homeassistant.exposed_entities 2>/dev/null" \
      | python3 -c "import sys,json
try:
    e=json.load(sys.stdin)['data']['exposed_entities']
    on=sorted(k for k,v in e.items()
              if v.get('assistants',{}).get('conversation',{}).get('should_expose'))
    for k in on: print('  ', k)
    print(f'  ({len(on)} exposed, {len(e)} overrides recorded)')
except Exception: print('  (unreadable)')" 2>/dev/null

    echo
    echo "### configured integrations"
    ha_read "tr ',' '\n' < $HACFG/.storage/core.config_entries 2>/dev/null | grep -o 'domain[^,]*' | cut -d'\"' -f3 | sort | uniq -c | sort -rn" \
      | sed 's/^/  /'
  } > "$PLAIN/homeassistant.txt"
  log "wrote plain/homeassistant.txt"
}

# This still captures no database, no secrets and no add-on state — HA's own
# Settings > System > Backups remains the thing that can actually restore it,
# and that now runs nightly at 05:15. What lands here is the shape: the VM
# definition to rebuild the host, and the configuration surface where an
# unnoticed change would otherwise be invisible until it mattered.

# ----------------------------------------------------------------- Pi-holes --

backup_piholes() {
  # Pi-hole v6 keeps its settings in TOML and its binaries in /usr/local/bin,
  # which is not on the PATH a non-login `pct exec` gets.
  local probe='
export PATH=$PATH:/usr/local/bin
# gravity.db is root-owned. Pi-hole 2 is entered as root via `pct exec`, but
# Pi-hole 1 is reached as an unprivileged user, where every gravity query failed
# and 2>/dev/null turned that into a blank "-- blocklists --" heading rather than
# an error. An empty section reads as "no blocklists configured", which is the
# opposite of the truth. Escalate where we can, and say so plainly where we cannot.
SUDO=
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
  SUDO="sudo -n"
fi
pihole -v 2>/dev/null || echo "  (pihole not installed)"
echo
# A TOML array comes in two shapes: inline-empty (`hosts = []`) or spread over
# several lines. A plain sed range opened at `hosts = [` never closes on the
# inline form - sed only starts looking for the `]` on the NEXT line - so it ran
# on until the next unrelated `]` and buried 30 lines of default settings in
# every snapshot. Match the two shapes separately, and stop at the first array
# so a key that appears in more than one section reports once.
toml_array() {
  sed -n "/^ *$1 *= *\[ *\]/p; /^ *$1 *= *\[[^]]*\$/,/\]/p" /etc/pihole/pihole.toml 2>/dev/null \
    | awk "{ print } /\]/ { exit }"
}
echo "-- upstream + listening mode --"
toml_array upstreams
grep -E "^ *(listeningMode|interface|dnssec) *=" /etc/pihole/pihole.toml 2>/dev/null
echo
echo "-- custom dnsmasq lines (wildcard/split-horizon DNS - NOT in GitOps) --"
toml_array dnsmasq_lines
echo
echo "-- local A/CNAME records --"
toml_array hosts
echo
echo "-- blocklists --"
adlists=$($SUDO pihole-FTL sqlite3 /etc/pihole/gravity.db "select address from adlist where enabled=1;" 2>&1)
case "$adlists" in
  "" | *"unable to open"* | *"denied"*)
    echo "  (gravity.db unreadable as $(id -un) - blocklist state NOT captured)" ;;
  *)
    echo "$adlists" | sed "s/^/  adlist: /"
    $SUDO pihole-FTL sqlite3 /etc/pihole/gravity.db "select count(*) from gravity;" 2>/dev/null | sed "s/^/  gravity domains: /" ;;
esac
'

  {
    echo "### Pi-hole 1 — $PIHOLE1_HOST"
    if reachable "$PIHOLE1_HOST"; then
      ssh "${PI1_SSH[@]}" "$PIHOLE1_USER@$PIHOLE1_HOST" "$probe" \
        2>/dev/null || echo "  (ssh key not authorised for $PIHOLE1_USER@$PIHOLE1_HOST)"
    else
      echo "  (offline)"
    fi

    echo
    echo "### Pi-hole 2 — Proxmox CT $PIHOLE2_CTID"
    if reachable "$PVE_HOST"; then
      ssh "${PVE_SSH[@]}" "$PVE_USER@$PVE_HOST" \
        "pct exec $PIHOLE2_CTID -- bash -c $(printf '%q' "$probe")" \
        2>/dev/null || echo "  (ct not running)"
    else
      echo "  (proxmox offline)"
    fi

    echo
    echo "### resolver liveness (each must answer, or DHCP is handing out a dead DNS)"
    for ip in "$PIHOLE1_HOST" 10.10.0.106; do
      printf '  %-14s ' "$ip"
      dig +short +time=3 +tries=1 example.com "@$ip" 2>/dev/null | paste -sd' ' - \
        | grep -q . && echo "OK" || echo "NO ANSWER"
    done
  } > "$PLAIN/pihole.txt"
  log "wrote plain/pihole.txt"

  # Seal the full pihole.toml from each reachable Pi-hole. This is the file that
  # holds the wildcard/split-horizon dnsmasq_lines and the API password hash -
  # none of it is in GitOps, so it is the part a rebuild would actually lose.
  if reachable "$PIHOLE1_HOST"; then
    ssh "${PI1_SSH[@]}" "$PIHOLE1_USER@$PIHOLE1_HOST" 'cat /etc/pihole/pihole.toml' 2>/dev/null \
      | seal pihole-1.toml || warn "could not seal pihole-1.toml"
  fi
  if reachable "$PVE_HOST"; then
    ssh "${PVE_SSH[@]}" "$PVE_USER@$PVE_HOST" \
      "pct exec $PIHOLE2_CTID -- cat /etc/pihole/pihole.toml" 2>/dev/null \
      | seal pihole-2.toml || warn "could not seal pihole-2.toml"
  fi
}

# ---------------------------------------------------------------------------

targets=("${@:-all}")
for t in "${targets[@]}"; do
  case "$t" in
    all)      backup_opnsense; backup_proxmox; backup_mikrotik; backup_piholes; backup_homeassistant ;;
    opnsense) backup_opnsense ;;
    proxmox)  backup_proxmox ;;
    mikrotik) backup_mikrotik ;;
    pihole)   backup_piholes ;;
    ha|homeassistant) backup_homeassistant ;;
    *)        die "unknown target: $t (all|opnsense|proxmox|mikrotik|pihole)" ;;
  esac
done

# Seal the readable views. Only views produced this run are touched, so a
# device that was unreachable keeps its previous sealed copy.
for view in "$PLAIN"/*; do
  [[ -e "$view" ]] || continue
  seal "${view##*/}" "$VIEWS" < "$view" || warn "could not seal plain/${view##*/}"
done

log "done — review with: git -C '$REPO_ROOT' diff network/"
