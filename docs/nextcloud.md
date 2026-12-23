# Nextcloud

Files, desktop and phone sync, and document editing in the browser. Manifests:
`cluster/apps/nextcloud.yaml`; settings: `cluster/apps/nextcloud/before-starting.sh`.

| Host | What |
|------|------|
| `https://nextcloud.eduuh.com` | Nextcloud |
| `https://office.eduuh.com` | Euro-Office document server; Nextcloud opens it, nobody visits it directly |

Both work on the LAN and over Tailscale only. Syncthing is separate and still
copies laptop screenshots into Immich.

## Before the First Deploy

Create the 1Password fields **before** merging. The pods wait until
`nextcloud.nextcloud-secret` exists. Values are generated here and not shown:

```bash
op item create --vault homelab --category password --title nextcloud.nextcloud-secret \
  "POSTGRES_PASSWORD[password]=$(openssl rand -hex 24)" \
  "NEXTCLOUD_ADMIN_PASSWORD[password]=$(openssl rand -hex 24)" \
  "OFFICE_JWT_SECRET[password]=$(openssl rand -hex 24)"
op item edit authentik.authentik-config --vault homelab \
  "nextcloud-client-secret[password]=$(openssl rand -hex 24)"
```

If `nextcloud-client-secret` was added late, the sign-in button is missing.
Restart both sides once External Secrets has synced it (within the hour):

```bash
kubectl -n authentik rollout restart deployment authentik-server authentik-worker
kubectl -n nextcloud rollout restart deployment nextcloud
```

## Signing In

- **Authentik**: the "Authentik" button on the login page. The first sign-in
  creates an account named after the Authentik username. Any Authentik user can
  get an account this way.
- **Local admin**: user `admin`, password in `nextcloud.nextcloud-secret`. Use it
  for the admin pages and when Authentik is down.

An Authentik user called `admin` would be signed in to the local admin account.

## Phone and Desktop Sync

Install the official Nextcloud app and give it `https://nextcloud.eduuh.com`; it
opens the browser to sign in. Away from home the device needs Tailscale.

## Checking the Editor

```bash
kubectl -n nextcloud exec deploy/nextcloud -c nextcloud -- \
  su -s /bin/sh www-data -c 'php /var/www/html/occ eurooffice:documentserver --check'
```

The document server keeps no files. If it restarts while a document is open,
edits not yet saved to Nextcloud are lost.

## Backups

- Longhorn backs up the files volume and the database volume daily.
- `postgres-backup` dumps the database at 08:40 UTC (see [storage.md](storage.md)).

Restore the files and the database from the same day: the database lists the
files. The installer creates a database role, `oc_admin`, that owns the tables;
its password is in `config/config.php` on the files volume. On a fresh Postgres
server create that role with that password first, and run `pg_restore` without
`--no-owner`.

## Upgrades

Minor and patch versions of the `nextcloud` image deploy by themselves through
Renovate. Majors wait for review: go one major at a time, and first check that
`eurooffice` and `user_oidc` support the new version. There is no downgrade.

## If the First Install Fails

If the first start is killed partway, the pod restarts in a loop saying
Nextcloud is not installed. The image only installs when `version.php` is
missing. With **no files uploaded yet**, remove it and restart the pod:

```bash
kubectl -n nextcloud exec deploy/nextcloud -c cron -- rm /var/www/html/version.php
kubectl -n nextcloud rollout restart deployment nextcloud
```
