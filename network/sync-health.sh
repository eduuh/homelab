#!/usr/bin/env bash
#
# Pull daily network health results from Proxmox and file failures into bn.
#
#   ./network/sync-health.sh          # sync, file new failures as bn daily items
#   ./network/sync-health.sh --show   # print recent history, change nothing
#
# The check itself runs on Proxmox (always on, sees the 3am outage). This is the
# laptop half: it collects those results when the lid is next open and puts
# anything broken in front of you, in the place you already look.
#
# Only failures become bn items, and each one is filed once. A monitor that adds
# a todo every morning saying "everything is fine" gets muted within a week.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

# History lives outside the repo: it is machine output that changes daily and
# would bury real config diffs in noise.
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/nethealth"
SEEN="$STATE/filed.txt"
mkdir -p "$STATE"; touch "$SEEN"

SSH_OPTS=(-o "ProxyCommand=nc %h %p" -o BatchMode=yes -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8)

if ! nc -z -w 3 "$PVE_HOST" 22 >/dev/null 2>&1; then
  echo "Proxmox $PVE_HOST unreachable — cannot sync." >&2
  echo "If it is genuinely down, that is itself the finding." >&2
  exit 1
fi

echo "==> pulling results from $PVE_HOST"
rsync -aq -e "ssh ${SSH_OPTS[*]}" "$PVE_USER@$PVE_HOST:/var/log/nethealth/*.json" "$STATE/" 2>/dev/null \
  || scp -q "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST:/var/log/nethealth/*.json" "$STATE/"

if [[ "${1:-}" == "--show" ]]; then
  python3 - "$STATE" <<'PY'
import json, pathlib, sys
files = sorted(pathlib.Path(sys.argv[1]).glob('*.json'))[-14:]
if not files:
    print("no results yet"); raise SystemExit
print(f"{'date':12} {'fails':>5}  detail")
for f in files:
    d = json.loads(f.read_text())
    bad = [c for c in d['checks'] if c['status'] == 'fail']
    detail = ', '.join(c['check'] for c in bad) or 'all clear'
    print(f"{d['date']:12} {d['failures']:>5}  {detail}")
PY
  exit 0
fi

# Newest result only — older failures were either fixed or already filed.
latest=$(ls -1 "$STATE"/*.json 2>/dev/null | sort | tail -1)
[ -z "$latest" ] && { echo "no results to sync"; exit 0; }

mapfile -t failures < <(python3 - "$latest" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
for c in d['checks']:
    if c['status'] == 'fail':
        print(f"{d['date']}|{c['check']}|{c['detail']}")
PY
)

date_of=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['date'])" "$latest")

if [ "${#failures[@]}" -eq 0 ]; then
  echo "==> $date_of: all checks passed, nothing to file"
  exit 0
fi

command -v bn >/dev/null || { printf '%s\n' "${failures[@]}"; echo "(bn not on PATH — printed instead)"; exit 0; }

filed=0
for line in "${failures[@]}"; do
  day="${line%%|*}"; rest="${line#*|}"
  check="${rest%%|*}"; detail="${rest#*|}"
  key="$day/$check"
  grep -qxF "$key" "$SEEN" && continue          # already filed, do not nag twice
  bn daily add "network: $check failed${detail:+ — $detail}" >/dev/null 2>&1 \
    && { echo "$key" >> "$SEEN"; filed=$((filed+1)); echo "  filed: $check ${detail}"; }
done

echo "==> $date_of: ${#failures[@]} failure(s), $filed newly filed to bn daily"
