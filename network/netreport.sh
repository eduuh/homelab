#!/usr/bin/env bash
#
# What did the internet do? Usage in GB and speed over time.
#
#   ./network/netreport.sh            # current billing cycle, by day
#   ./network/netreport.sh cycle      # same
#   ./network/netreport.sh month      # this calendar month, by day
#   ./network/netreport.sh today      # today, by hour
#   ./network/netreport.sh speed      # speed-test history
#   ./network/netreport.sh 2026-07    # a specific month
#
# Reads the CSVs netstats.sh writes on the Proxmox host. Read-only.

set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO_ROOT/network/hosts.env"

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8)
# nc proxy is a macOS workaround (as in backup.sh); Linux hosts may not have nc.
[[ "$(uname)" == Darwin ]] && SSH_OPTS+=(-o "ProxyCommand=nc %h %p")

# The ISP plan renews every 30 days, counted from the day it started. Change the
# anchor when the plan changes.
CYCLE_ANCHOR=2026-12-17
CYCLE_DAYS=30

WHAT="${1:-cycle}"
case "$WHAT" in
  month|today|speed|cycle) MONTH=$(date +%Y-%m) ;;
  *)                       MONTH="$WHAT"; WHAT="month" ;;
esac

# A 30-day cycle straddles at most two monthly files: the one its first day is
# in and this month's. awk keeps only the first header line.
FILES="/var/log/netstats/$MONTH.csv"
if [ "$WHAT" = cycle ]; then
  read -r CYCLE_START CYCLE_END START_MONTH < <(python3 -c '
import sys, datetime as dt
a = dt.date.fromisoformat(sys.argv[1]); n = int(sys.argv[2]); t = dt.date.today()
s = a + dt.timedelta(days=(t - a).days // n * n)
print(s, s + dt.timedelta(days=n - 1), s.strftime("%Y-%m"))' "$CYCLE_ANCHOR" "$CYCLE_DAYS")
  [ "$START_MONTH" != "$MONTH" ] && FILES="/var/log/netstats/$START_MONTH.csv $FILES"
fi

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
ssh "${SSH_OPTS[@]}" "$PVE_USER@$PVE_HOST" "awk 'NR==1 || FNR>1' $FILES 2>/dev/null" > "$TMP"
[ -s "$TMP" ] || { echo "no data for $MONTH — has netstats run yet? (./network/deploy-netstats.sh)"; exit 1; }

# The CSV goes in a file, not down stdin: stdin is already carrying this
# script via the heredoc, and sys.stdin.read() would swallow the script
# itself instead of the data.
python3 - "$WHAT" "$MONTH" "$TMP" "${CYCLE_START:-}" "${CYCLE_END:-}" <<'PY'
import sys, csv, io, time, datetime as dt
what, month = sys.argv[1], sys.argv[2]
cycle_start, cycle_end = sys.argv[4], sys.argv[5]

# An unclean shutdown leaves NUL padding where the last appended samples were:
# ext4 journals the file's new size but not the data blocks, so after the crash
# that tail reads back as zero bytes. The 2026-08 file carries one such line,
# from the run of power cuts between the 17th and the 21st.
#
# csv itself raises on an embedded NUL, and every int(r["ts"]) downstream raises
# too, so a single corrupt line took the entire report down with a ValueError.
# Drop unparseable lines and SAY how many: silently skipping them would report a
# month with a hole in it as though it were complete, which is the failure this
# whole directory exists to avoid.
_raw = open(sys.argv[3], newline="", errors="replace").read()
_lines = _raw.splitlines()
_clean = [ln for ln in _lines if "\x00" not in ln and ln.strip()]
_dropped = len([ln for ln in _lines if ln.strip()]) - len(_clean)
rows = list(csv.DictReader(io.StringIO("\n".join(_clean))))
rows = [r for r in rows if (r.get("ts") or "").strip().isdigit()]
_dropped += len(_clean) - 1 - len(rows) if len(_clean) else 0
if _dropped > 0:
    print(f"  note: skipped {_dropped} unreadable sample(s) — "
          f"almost certainly an unclean shutdown; that window is missing\n")
if not rows:
    print("no samples yet"); raise SystemExit

GB = 1073741824
def g(r, k):
    try: return int(r[k] or 0)
    except (ValueError, TypeError): return 0

if what == "speed":
    tests = [r for r in rows if (r.get("down_mbps") or "").strip()]
    if not tests:
        print("no speed tests recorded yet — they run twice a day"); raise SystemExit
    print(f"  {'when':17} {'down':>9} {'up':>9}")
    for r in tests[-20:]:
        when = dt.datetime.fromtimestamp(int(r["ts"])).strftime("%a %d %b %H:%M")
        print(f"  {when:17} {r['down_mbps']:>7} Mb {r['up_mbps']:>7} Mb")
    d = [float(r["down_mbps"]) for r in tests if r["down_mbps"]]
    u = [float(r["up_mbps"]) for r in tests if r["up_mbps"]]
    if d:
        print(f"\n  download  min {min(d):.0f}  avg {sum(d)/len(d):.0f}  max {max(d):.0f} Mbps")
        print(f"  upload    min {min(u):.0f}  avg {sum(u)/len(u):.0f}  max {max(u):.0f} Mbps")
    raise SystemExit

# Usage. d_in/d_out are per-sample deltas, so summing them is total transferred
# and survives the counter resets that raw totals do not.
key = (lambda r: dt.datetime.fromtimestamp(int(r["ts"])).strftime("%H:00")) if what == "today" \
      else (lambda r: dt.datetime.fromtimestamp(int(r["ts"])).strftime("%Y-%m-%d"))
if what == "today":
    today = dt.date.today().isoformat()
    rows = [r for r in rows if dt.datetime.fromtimestamp(int(r["ts"])).date().isoformat() == today]
    if not rows: print("nothing recorded today yet"); raise SystemExit
if what == "cycle":
    rows = [r for r in rows
            if cycle_start <= dt.datetime.fromtimestamp(int(r["ts"])).date().isoformat() <= cycle_end]
    print(f"  billing cycle {cycle_start} -> {cycle_end}\n")
    if not rows: print("nothing recorded this cycle yet"); raise SystemExit

buckets = {}
for r in rows:
    k = key(r)
    b = buckets.setdefault(k, [0, 0, 0])
    b[0] += g(r, "d_in"); b[1] += g(r, "d_out"); b[2] += g(r, "d_wg_in") + g(r, "d_wg_out")

label = "hour" if what == "today" else "day"
print(f"  {label:12} {'down':>9} {'up':>9} {'total':>9}   {'via VPN':>9}")
print(f"  {'-'*12} {'-'*9} {'-'*9} {'-'*9}   {'-'*9}")
ti = to = tv = 0
for k in sorted(buckets):
    i, o, v = buckets[k]
    ti += i; to += o; tv += v
    bar = "#" * min(28, int((i + o) / GB * 4))
    print(f"  {k:12} {i/GB:8.2f}G {o/GB:8.2f}G {(i+o)/GB:8.2f}G   {v/GB:8.2f}G  {bar}")
print(f"  {'-'*12} {'-'*9} {'-'*9} {'-'*9}   {'-'*9}")
print(f"  {'TOTAL':12} {ti/GB:8.2f}G {to/GB:8.2f}G {(ti+to)/GB:8.2f}G   {tv/GB:8.2f}G")

if what != "today":
    days = len(buckets)
    if days:
        per_day = (ti + to) / GB / days
        print(f"\n  averaging {per_day:.2f} GB/day over {days} day(s)")
        print(f"  at that rate a 30-day month is {per_day*30:.0f} GB")
    if what == "cycle":
        left = (dt.date.fromisoformat(cycle_end) - dt.date.today()).days
        print(f"  {left} day(s) left in this cycle; at that rate it ends near "
              f"{(ti + to) / GB + per_day * left:.0f} GB")
    if tv:
        print(f"  {tv/(ti+to)*100:.0f}% of traffic went through the VPN tunnel")
PY
