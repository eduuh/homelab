# Secrets

Every Secret under `cluster/` is SOPS-encrypted to the age recipient in
`.sops.yaml`. Flux decrypts them in-cluster with the `sops-age` Secret created
by `./setup-flux-secrets.sh`.

The one exception is `security/alertmanager-config-secret.yaml`: it is a Secret
by type only. It holds Alertmanager routing rules and *file paths*, no
credentials, so it stays readable in diffs.

## Editing

```bash
sops <file>                       # decrypt, open $EDITOR, re-encrypt
sops -d <file>                    # print decrypted
sops --encrypt --in-place <file>  # encrypt a file written in plaintext
```

Never `git add` a Secret that lacks a `sops:` block. To check the whole tree:

```bash
for f in $(grep -rl '^kind: Secret' cluster/ --include='*.yaml' --include='*.yml'); do
  grep -q '^sops:' "$f" || echo "PLAINTEXT: $f"
done
```

## Inventory

Values were regenerated during the 2026-08 rebuild; the previous age key was
lost, so nothing from before could be recovered. Every database backing these
is empty, so freshly generated credentials are the correct ones.

| File | Secret | Source of truth |
|---|---|---|
| `apps/immich-secret.yaml` | `immich-secret` | generated - also seeds the shared `immich-postgres` StatefulSet |
| `apps/nextcloud-secret.yaml` | `nextcloud-secret` | generated (app disabled in kustomization) |
| `apps/matrix-secret.yaml` | `matrix-secrets` | generated - Continuwuity registration token |
| `apps/ntfy-secret.yaml` | `ntfy-secret` | generated - ntfy users, ACL, token, web-push private key |
| `apps/sokoni-secret.yaml` | `sokoni-secret` | generated - `connection-string` must keep matching `db-password` |
| `monitoring/grafana-secret.yaml` | `grafana-admin-secret` | generated |
| `monitoring/speedtest-tracker-secret.yaml` | `speedtest-tracker-secret` | generated Laravel `APP_KEY` |

These six are self-contained. The rest hold `REPLACE_ME_*` placeholders and
need a credential issued outside this repo before the workload will run:

| File | Where to get it | Blast radius if left unset |
|---|---|---|
| `cert-manager/cloudflare-api-token.yaml` | Cloudflare -> API Tokens (`Zone:DNS:Edit` + `Zone:Zone:Read`, `eduuh.com` only) | **no TLS anywhere** - the wildcard cert never issues |
| `apps/acr-pull-secret.yaml` | Azure Portal -> `wira360` registry -> Access keys | Sokoni `ImagePullBackOff` |
| `networking/tailscale/tailscale-secret.yaml` | Tailscale admin -> OAuth clients (`tag:k8s-operator`) | no remote access; operator crashloops |
| `monitoring/opnsense-exporter-secret.yaml` | OPNsense -> System -> Access -> Users -> API keys | firewall metrics missing |
| `security/discord-webhooks-secret.yaml` | Discord -> Server Settings -> Integrations -> Webhooks | alerts fire but are never delivered |
| `apps/media-secret.yaml` | each *arr app's Settings -> General -> API Key, after first start | Recyclarr CronJob fails (stack disabled anyway) |

To list what is still unset:

```bash
for f in $(grep -rl '^sops:' cluster/ --include='*.yaml'); do
  sops -d "$f" | grep -q REPLACE_ME && echo "$f"
done
```

## Back up the age key

`~/.config/sops/age/keys.txt` is the only thing that can read any of this.
Losing it is what forced the 2026-08 rebuild. Store it in 1Password
(`op://Personal/Talos Age Key/notesPlain`, which `setup-sops-key.sh` reads).
