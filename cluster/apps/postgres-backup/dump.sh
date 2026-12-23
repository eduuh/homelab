#!/usr/bin/env bash
# Dump every database on one Postgres server into /backup/<timestamp>/<db>.dump.
# Run by the CronJobs in cluster/apps/postgres-backups.yaml, which set the
# server and credentials through libpq's PG* variables.
#
# Every database, not just the app's: Temporal keeps its own on postiz-postgres,
# and immich-postgres has been shared before.
set -euo pipefail
umask 077

# Fixed name, so a run killed halfway is cleaned up by the next one.
partial=/backup/.partial
dest=/backup/$(date -u +%Y%m%d-%H%M%S)

# A new pod's first packets can be dropped until the NetworkPolicy agent has
# seen it. psql below reports the real error if this never succeeds.
for _ in $(seq 30); do
  pg_isready -q -t 2 && break
  sleep 2
done

rm -rf "$partial"
mkdir "$partial"

dbs=$(psql -XAtc "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY 1")
for db in $dbs; do
  echo "dumping $db"
  pg_dump --format=custom --dbname="$db" --file="$partial/$db.dump"
  pg_restore --list "$partial/$db.dump" >/dev/null
done

# An app database without a single table is a failed backup, not a small one.
# (grep -c, not -q: -q closes the pipe early and pipefail would report that.)
if ! pg_restore --list "$partial/$PGDATABASE.dump" | grep -c 'TABLE DATA' >/dev/null; then
  echo "ERROR: the dump of $PGDATABASE is missing or contains no tables" >&2
  exit 1
fi

mv "$partial" "$dest"
ls -lh "$dest"

# Only reached when the new dump is complete.
find /backup -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +6 -exec rm -rf {} +
