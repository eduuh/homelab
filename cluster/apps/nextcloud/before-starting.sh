#!/bin/sh
# Applies Nextcloud's settings before Apache starts, on every start. Run by the
# image's entrypoint as www-data (cluster/apps/nextcloud.yaml). Every command is
# idempotent, so git wins over a change made in the admin pages.
set -eu

occ() { php /var/www/html/occ "$@"; }

# Index 0 is localhost, set by the installer and used by the probes. The Service
# name is how the document server and Glance reach Nextcloud.
occ config:system:set trusted_domains 1 --value=nextcloud.eduuh.com
occ config:system:set trusted_domains 2 --value=nextcloud.nextcloud.svc.cluster.local

# auth.eduuh.com resolves to the ingress, a private address, which Nextcloud
# refuses to call by default. Newer user_oidc releases have a narrower switch
# (httpclient.allowlocal), but 8.13.0 does not.
occ config:system:set allow_local_remote_servers --value=true --type=boolean

# The cron sidecar runs background jobs. Heavy daily ones start at 09:00 UTC,
# noon in Nairobi: on solar, and after the backups.
occ background:cron
occ config:system:set maintenance_window_start --value=9 --type=integer

# Apps come from the Nextcloud app store. With the internet down a missing app
# must not keep the files offline, so carry on; the next start tries again.
if occ app:enable eurooffice; then
  # The browser uses the public name; the two servers talk over their Services.
  occ config:app:set eurooffice DocumentServerUrl --value=https://office.eduuh.com/
  occ config:app:set eurooffice DocumentServerInternalUrl --value=http://nextcloud-office.nextcloud.svc.cluster.local/
  occ config:app:set eurooffice StorageUrl --value=http://nextcloud.nextcloud.svc.cluster.local/
  # Prints the value it sets.
  occ config:app:set eurooffice jwt_secret --value="$OFFICE_JWT_SECRET" >/dev/null
else
  echo "WARNING: could not enable eurooffice; documents will not open" >&2
fi

if [ -z "${OIDC_CLIENT_SECRET:-}" ]; then
  echo "No OIDC_CLIENT_SECRET: skipping Authentik sign-in"
elif occ app:enable user_oidc; then
  # Sign out of Nextcloud only, not of every app behind Authentik.
  occ config:system:set user_oidc single_logout --value=false --type=boolean
  # unique-uid=0 keeps the Authentik username as the account name, not a hash.
  occ user_oidc:provider Authentik \
    --clientid=nextcloud \
    --clientsecret-env=OIDC_CLIENT_SECRET \
    --discoveryuri=https://auth.eduuh.com/application/o/nextcloud/.well-known/openid-configuration \
    --unique-uid=0 \
    --mapping-uid=preferred_username
else
  echo "WARNING: could not enable user_oidc; use the local admin login" >&2
fi
