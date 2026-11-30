# Security & Encryption

We use [sops](https://github.com/getsops/sops) with [age](https://github.com/FiloSottile/age) to encrypt sensitive configuration files.

## Encryption Prerequisites

1. Install `age` and `sops`:

    ```bash
    brew install age sops
    ```

2. Generate a key:

    ```bash
    age-keygen -o keys.txt
    ```

3. Set the environment variable (add this to your shell profile):

    ```bash
    export SOPS_AGE_KEY_FILE=$(pwd)/keys.txt
    ```

4. **Important:** Update `.sops.yaml` with your public key (found in `keys.txt`). Replace `AGE-PUBLIC-KEY-HERE` with your actual public key.

## Storing the Key in 1Password

To securely manage the private key, you can store it in 1Password:

1. Copy the content of `keys.txt`.
2. Save it as the `private-key` field of the `sops-age-key` item in the `homelab` vault.
3. Use the 1Password CLI (`op`) to set the variable:

    ```bash
    export SOPS_AGE_KEY=$(op read "op://homelab/sops-age-key/private-key")
    ```

## Encrypting Files

To encrypt a file in place:

```bash
sops --encrypt --in-place provisioning/controlplane.yaml
sops --encrypt --in-place provisioning/worker.yaml
sops --encrypt --in-place provisioning/talosconfig
sops --encrypt --in-place provisioning/kubeconfig
```

## Flux Authentication

Flux requires a Deploy Key to authenticate with the GitHub repository.

1. Get the public key from the cluster:

    ```bash
    kubectl get secret flux-system -n flux-system -o jsonpath='{.data.identity\.pub}' | base64 -d
    ```

2. Add this key to your GitHub Repository under **Settings > Deploy keys**.
    * **Title**: `flux-system`
    * **Allow write access**: Yes (required for image automation)

## Using Encrypted Files

Since `talosctl` doesn't natively support sops, use process substitution to decrypt on the fly:

```bash
talosctl apply-config --insecure --nodes <NODE_IP> --file <(sops -d cluster/controlplane.yaml)
```

To edit an encrypted file:

```bash
sops cluster/controlplane.yaml
```

## Bootstrapping Secrets

To ensure Flux can decrypt secrets, you must create the `sops-age` secret in the cluster. We have a helper script for this:

```bash
source ./export-kubeconfig.sh
./setup-flux-secrets.sh
```

This script reads your local Age key (from environment or file) and creates the necessary Kubernetes secret.
