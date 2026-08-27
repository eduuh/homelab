# Vault recovery

Vaultwarden is the primary store for every credential. It runs on the cluster it
holds the credentials for. That circle is fine right up until the moment it is
not, and this file is how you get out of it.

## The trap, stated plainly

To fix the cluster you need `talosconfig` and `kubeconfig`. Those are
sops-encrypted in this repo. They decrypt with the age key. If the age key lives
only in Vaultwarden, and Vaultwarden is down because the cluster is down, there
is no way in. Nothing about that is recoverable by being clever at the time.

This is not hypothetical. On 23 Aug 2026 the age key in 1Password turned out to
be the superseded December key, and the current one existed in exactly one place:
the `sops-age` Secret inside the cluster. It was recovered only because Flux
could still be driven from git. Had the cluster been down, it would have meant a
rebuild.

## What makes it safe

**An encrypted vault export, kept off the cluster.** Bitwarden clients can export
the whole vault to a password-encrypted JSON file that any Bitwarden or
Vaultwarden instance can read back - it does not need *this* server.

Web vault -> Tools -> Export vault -> file format `.json (Encrypted)`, set a
strong password you can remember without the vault.

Or with the CLI:

```bash
bw config server https://bitwarden.eduuh.com
bw login
bw export --format encrypted_json --password '<export password>' --output ~/vault-export.json
```

Keep copies in two places that do not depend on the cluster:

- the Proxmox host, `/srv/longhorn-backup/vault-exports/` - separate machine,
  916 GB, already the Longhorn backup target
- something offline: a USB stick in a drawer, or a printed emergency sheet for
  the six or seven credentials that actually matter

**Refresh it whenever you add a credential you would miss.** An export from six
months ago will not contain the thing you need.

## The credentials that must survive without the vault

If you can only keep a handful offline, keep these. Everything else can wait for
the vault to come back.

| Credential | Why |
|---|---|
| age key (`age1sv5n5vn...`) | decrypts talosconfig, kubeconfig, every device backup |
| Proxmox root | the hypervisor; also the Longhorn backup target and the NFS export |
| OPNsense root | the firewall; without it the network does not come back |
| Talos / cluster | recoverable from the age key, but only from the age key |
| Pi (`solar-assistant@10.10.0.105`) | Pi-hole and Solar Assistant; DNS for all three segments |
| Vaultwarden master password | obviously, and it is not stored anywhere by design |

## If the cluster is up but Vaultwarden is not

The volume is backed up nightly at 02:00 to Proxmox, roughly 283 MB per backup.
Restore through the Longhorn UI (`longhorn.eduuh.com` -> Backup -> the
`vaultwarden-data` volume -> Restore), then point the PVC at the restored volume.

## If the cluster is down

1. Read the encrypted export with any Bitwarden client - phone, another machine,
   the desktop app. It does not need this server.
2. Take the age key out of it.
3. `sops -d provisioning/talosconfig` and `provisioning/kubeconfig`, and you are
   back to being able to work on the cluster.

Note for macOS: sops looks in `~/Library/Application Support/sops/age/keys.txt`,
NOT `~/.config/sops/age/keys.txt`. `setup-sops-key.sh` writes the Linux path, so
on a Mac it appears to succeed while decryption keeps failing.

## Still open

- `SIGNUPS_ALLOWED` is still `true`. Set it to `false` once you have confirmed
  you can sign in. It was not flipped automatically because the image ships no
  sqlite3, the account count could not be verified, and doing it against an empty
  database locks you out of your own vault permanently.
- No SMTP is configured, so emergency access, organisation invites and email 2FA
  do not work. Emergency access in particular is the feature that lets someone
  you trust reach the vault if you cannot.
