#!/bin/sh
# Pulls the travel copy onto the portable worker (cluster/apps/media-portable.yaml).
# Everything is checked against a dry run first; a refused run changes nothing.
set -eu

SRC=${SRC:-rsync://portable-rsyncd.media.svc.cluster.local/media/}
DST=${DST:-/dst}
STATE=${STATE:-/state}
RULES=${RULES:-/rules/portable.rules}
MAX_DELETE=${MAX_DELETE:-50}
# Left free for Jellyfin's config and database, which share the volume.
RESERVE_GIB=${RESERVE_GIB:-20}
NTFY_URL=${NTFY_URL:-http://ntfy.ntfy.svc.cluster.local/travel}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/empty"

gib() { awk -v kib="$1" 'BEGIN { printf "%.1f", kib / 1048576 }'; }

# At most one message a day per outcome, so an hourly job does not nag. Without
# a token it only logs; a failed send never fails the sync.
notify() { # <title> <priority> <message>
  echo "$1: $3"
  [ -n "${NTFY_TOKEN:-}" ] || return 0
  # The sync time and free space change every run, so they are not compared.
  key="$(date +%F) $1 $(printf '%s\n' "$3" | sed 's/, synced .*//; /^Free:/d' | cksum)"
  [ "$key" != "$(cat "$STATE/notified" 2>/dev/null)" ] || return 0
  if wget -q -O /dev/null -T 30 \
    --header "Authorization: Bearer $NTFY_TOKEN" \
    --header "Title: $1" --header "Priority: $2" \
    --post-data "$3" "$NTFY_URL"; then
    echo "$key" >"$STATE/notified"
  else
    echo "ntfy: send failed" >&2
  fi
}

refuse() {
  notify "Travel sync refused" high "$1"
  exit 1
}

sync_media() { # <destination> <extra rsync args>...
  to=$1
  shift
  rsync -a --prune-empty-dirs --delete-before --delete-excluded --partial \
    --filter="merge $RULES" "$@" "$SRC" "$to/"
}

# "+ /*/movies/Name (2020)/**" -> "movies/Name (2020)"
sed -n 's|^[[:space:]]*+ /\*/\(.*[^*/]\)/\*\*[[:space:]]*$|\1|p' "$RULES" >"$tmp/titles"
[ -s "$tmp/titles" ] ||
  refuse "No titles listed in portable-rules, so nothing was synced or deleted."

# What the rules select at home, as "<bytes> <pool>/<path>".
sync_media "$tmp/empty" --dry-run --out-format='%l %n' >"$tmp/selected"

# A title that matches nothing (mistyped, or moved or removed at home) would
# otherwise be deleted from the laptop without a word.
missing=$(awk '
  NR == FNR {
    if ($0 ~ /\/$/) next
    path = $0
    sub(/^[0-9]+ [^\/]+\//, "", path)
    files[path] = 1
    next
  }
  {
    title = $0
    gsub(/\\/, "", title)
    for (path in files) if (index(path, title "/") == 1) next
    print title
  }
' "$tmp/selected" "$tmp/titles")
[ -z "$missing" ] ||
  refuse "Listed but not found at home, so nothing was synced or deleted:
$missing"

need=$(awk '$2 !~ /\/$/ { bytes += $1 } END { printf "%.0f", bytes / 1024 }' "$tmp/selected")
free=$(df -Pk "$DST" | awk 'NR == 2 { print $4 }')
have=$(du -sk "$DST" | awk '{ print $1 }')
room=$((free + have - RESERVE_GIB * 1048576))
[ "$need" -le "$room" ] ||
  refuse "The titles need $(gib "$need") GiB but only $(gib "$room") GiB fits. Remove some."

sync_media "$DST" --dry-run --out-format='%i %n' >"$tmp/plan"
deletions=$(grep -c '^\*deleting .*[^/]$' "$tmp/plan" || true)
[ "$deletions" -le "$MAX_DELETE" ] ||
  refuse "This run would delete $deletions files (limit $MAX_DELETE). If that is intended, raise max-delete in portable-rules."

sync_media "$DST" --out-format='%i %n'

count=$(wc -l <"$tmp/titles")
free=$(df -Pk "$DST" | awk 'NR == 2 { print $4 }')
notify "Ready to travel" default "$((count)) titles, $(gib "$need") GiB, synced $(date '+%F %H:%M') UTC.
$(cat "$tmp/titles")
Free: $(gib "$free") GiB"
