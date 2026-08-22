# OPNsense configuration backup

`config.xml` in this directory is a SOPS-encrypted copy of the live OPNsense
configuration from `10.10.0.1` - firewall and NAT rules, interfaces and VLANs,
DHCP static leases, the Surfshark gateway and its kill-switch rule, users, and
certificates.

This is a **backup**, not GitOps. OPNsense has no reconcile loop, so editing
`config.xml` here changes nothing on the firewall. The repo is the restore
source of truth, and the firewall is the edit surface.

## Taking a backup

```bash
./scripts/backup-opnsense.sh
```

The script fetches the config over the API, refuses anything that is not a
complete OPNsense XML document, and skips writing when nothing changed - so a
no-op run produces no diff. Review and commit the result yourself.

Credentials are resolved in order:

1. `$OPNSENSE_API_KEY` / `$OPNSENSE_API_SECRET`
2. the 1Password item in `$OPNSENSE_OP_ITEM` (default `op://Personal/OPNsense API`)
3. `cluster/monitoring/opnsense-exporter-secret.yaml`

The API user needs the **System: Configuration: Backups** privilege. The
monitoring exporter key is read-only and normally lacks it, so create a
dedicated key under *System > Access > Users* rather than widening the
exporter's.

## Reading it back

```bash
sops -d --input-type binary --output-type binary provisioning/opnsense/config.xml
```

XML is not a format SOPS can parse field-by-field, so the file is stored whole
through the binary store - hence the explicit `--input-type`/`--output-type`.
The plaintext never touches the working tree except as
`provisioning/opnsense/.staging.xml`, which is gitignored and deleted on every
exit path.

## Restoring

Write the decrypted XML to a file, then upload it in the web UI under
*System > Configuration > Backups > Restore*. The firewall reboots.

For a from-scratch rebuild, install OPNsense, reach the web UI on the LAN
interface, and restore there - the backup carries the interface assignments,
so expect addressing to jump to `10.10.0.1` after the reboot.
