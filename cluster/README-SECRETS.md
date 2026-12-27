# Secrets

Secret values live in the 1Password vault **`homelab`**, not in git. Each
Kubernetes Secret is declared as an `ExternalSecret`; External Secrets Operator
reads the vault through an in-cluster 1Password Connect server and writes the
real Secret, refreshing hourly. Setup is in `external-secrets/`.

```
1Password vault "homelab" --> Connect (external-secrets ns) --> ESO --> Secret
```

## Conventions

- Item title: `<namespace>.<secret-name>` (e.g. `monitoring.grafana-admin-secret`).
  No `/` in titles - it breaks `op://` references.
- One concealed field per Secret key; the field label is the key.
- The ExternalSecret keeps the Secret's original filename, so kustomizations
  are unchanged.

## Editing a value

```bash
op item edit "monitoring.grafana-admin-secret" --vault homelab 'admin-password=<new>'
```

ESO picks it up within the hour; to apply now, force a sync:

```bash
kubectl -n monitoring annotate externalsecret grafana-admin-secret force-sync=$(date +%s) --overwrite
```

ESO updates the Secret only. Pods that read it as environment variables keep
the old value until they restart.

## Adding a Secret

1. Create the item in the `homelab` vault, titled `<namespace>.<name>`.
2. Copy any file in this tree with `kind: ExternalSecret` and list one `data`
   entry per key.

## Kept in n8n, not here

n8n encrypts its credentials in its own database (`n8n-data`). Its two GitHub
tokens expire, and are separate on purpose: `main` deploys to the cluster, so
the token that can write code must not reach this repo.

| n8n credential | GitHub token | Access | Expires |
|---|---|---|---|
| GitHub account | Nightly backup | `eduuh/n8n-workflows`: contents, write | 2027-01-24 |
| GitHub webhooks | n8n-homelab-webhooks | `eduuh/homelab`: webhooks, write | 2027-12-25 |

## What is still SOPS

SOPS (age recipient in `.sops.yaml`) stays for what cannot come from Connect:

| File | Why |
|---|---|
| `external-secrets/op-credentials.yaml` | Connect's own credentials - the bootstrap |
| `external-secrets/onepassword-connect-token.yaml` | the read-only token ESO uses |
| `provisioning/*` | Talos configs, talosconfig, kubeconfig - not cluster objects |
| `network/secrets/*`, `network/plain/*` | device-config backups |

Flux decrypts those with the `sops-age` Secret from `./setup-flux-secrets.sh`.
Never `git add` a `kind: Secret` that lacks a `sops:` block:

```bash
for f in $(grep -rl '^kind: Secret' cluster/ --include='*.yaml'); do
  grep -q '^sops:' "$f" || echo "PLAINTEXT: $f"
done
```

## Vaults

| Vault | Holds | Read by |
|---|---|---|
| `homelab` | pod secrets only, `<namespace>.<name>` | Connect (the cluster) |
| `homelab-ops` | admin keys (`sops-age-key`, `talos.*`, `connect.homelab-k8s`, device SSH keys) and every app/device admin login no pod reads | you, and the per-machine `agent-<host>` service account (read-only) |

Admin keys stay out of `homelab`: anything in it can be pulled into any namespace
through the `onepassword` ClusterSecretStore, and the age key decrypts everything.

Locally, `source scripts/homelab-env.sh` reads `op://homelab-ops/sops-age-key/private-key`
once per boot into `$XDG_RUNTIME_DIR/homelab` (tmpfs) with `opa` (dotfiles: the
`agent-<host>` service account, token in the login keyring or Keychain), so it
never prompts. `gh-ssh-eduuh` creates the account on a new machine. Revoke the token in
1Password if the machine is lost.

| Item (`homelab-ops`) | What |
|---|---|
| `sops-age-key` | the age key (`private-key` field) - reads every SOPS file above |
| `connect.homelab-k8s` | Connect credentials JSON + ESO token |
| `talos.*` | `controlplane.yaml`, `worker.yaml`, `talosconfig`, `kubeconfig` (documents) |
| `* SSH (homelab)` | device root keys (OPNsense, Proxmox, MikroTik, Solar Pi); loaded into a tmpfs ssh-agent by `homelab-env.sh` |

`forge.forge-secret` stays in `homelab` - `forge` is applied by hand, outside this repo.
The `talos.*` documents are copies; `provisioning/` stays the source.
