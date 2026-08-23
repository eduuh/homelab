# Cluster Usage

## Prerequisites

### Required Tools

Ensure you have the following tools installed:

* [talosctl](https://www.talos.dev/latest/learn-more/talosctl/)
* [kubectl](https://kubernetes.io/docs/tasks/tools/)
* [sops](https://github.com/getsops/sops)
* [age](https://github.com/FiloSottile/age)

### Encryption Keys

Ensure your SOPS key is available. The helper script will attempt to load it from 1Password automatically.

If you need to load it manually:

```bash
export SOPS_AGE_KEY=$(op read "op://Personal/Talos Age Key/notesPlain")
```

## Accessing Applications

The cluster hosts several applications accessible via Ingress. Ensure your DNS is configured correctly (see `cluster/README-DNS.md`).

* **Glance Dashboard**: `https://glance.eduuh.com`
* **IT-Tools**: `https://tools.eduuh.com`
* **Longhorn UI**: `https://longhorn.eduuh.com`

## Talos Dashboard

Start by accessing the Talos dashboard (using process substitution to decrypt the config on the fly):

```bash
talosctl dashboard -n 10.0.0.201 -e 10.0.0.201 --talosconfig <(sops -d ./cluster/talosconfig)
```

## Accessing the Cluster (kubectl)

To interact with the cluster using `kubectl`, you have two options:

### Option 1: Temporary Session (Recommended)

Source the helper script to decrypt the `kubeconfig` into a temporary file for your current shell session:

```bash
source ./export-kubeconfig.sh
```

### Option 2: Permanent Installation

Install the decrypted kubeconfig to `~/.kube/config` for global access:

```bash
./setup-local-kubeconfig.sh
```

*Note: This will backup your existing config if one exists.*

Then you can run kubectl commands:

```bash
kubectl get nodes
```

## Deploying Manifests (Kustomize)

This repo is GitOps-first (Flux applies `cluster/`), but you can also apply Kustomizations manually for faster iteration.

### Apply in order

```bash
source ./export-kubeconfig.sh

kubectl apply --server-side -k cluster/networking
kubectl apply --server-side -k cluster/cert-manager
kubectl apply --server-side -k cluster/storage
kubectl apply --server-side -k cluster/apps
```

### Notes about SOPS Secrets

* `kubectl apply -k ...` will apply SOPS-encrypted Secrets *as-is* (it does not decrypt them).
* If you changed encrypted Secrets, prefer GitOps:

```bash
git push
source ./export-kubeconfig.sh
flux reconcile source git flux-system
```

## Adding a Worker Node

To add a new worker node to the cluster, apply the `worker.yaml` configuration to the new node's IP address:

### 1. Verify Installation Disk

Before applying the configuration, ensure the `install.disk` field in `worker.yaml` targets the correct drive (e.g., `/dev/nvme0n1` for NVMe drives, `/dev/sda` for SATA/USB).

You can list the available disks on the new node using:

```bash
talosctl -n <NEW_WORKER_IP> get disks --insecure
```

### 2. Apply Configuration

```bash
talosctl apply-config --insecure --nodes <NEW_WORKER_IP> \
  --file <(sops -d provisioning/worker.yaml) \
  --config-patch @provisioning/nodes/<node>.yaml
```

**The `--config-patch` is not optional, and the path is `provisioning/`, not
`cluster/`.** `worker.yaml` carries the control plane's network stanza verbatim:
hostname `amd-w-minipc` and a static `10.10.0.200/24` with `dhcp: false`. Applied
unpatched, the new node claims the running control plane's IP address.

## Removing a Node

To remove a node from the cluster:

1. Delete the node from Kubernetes:

    ```bash
    kubectl delete node <NODE_NAME>
    ```

2. Reset the node using `talosctl` (this will wipe the disk and reboot the node):

    ```bash
    talosctl reset --nodes <NODE_IP> --talosconfig <(sops -d cluster/talosconfig)
    ```

## Flux Operations

Flux automatically syncs changes from the git repository. However, you can trigger manual reconciliations or check status.

### Check Status

```bash
flux get kustomization
```

### Trigger Sync

To force Flux to pull the latest changes from git immediately:

```bash
flux reconcile source git flux-system
```

To also immediately apply the pulled revision:

```bash
flux reconcile kustomization flux-system --with-source
```

## Generating SSL Certificates

The cluster uses `cert-manager` with Let's Encrypt to automatically provision SSL certificates for Ingress resources.

To enable SSL for an application:

1. Ensure your `Ingress` resource has the following annotation:

    ```yaml
    annotations:
      cert-manager.io/cluster-issuer: letsencrypt-prod
    ```

2. Define the `tls` section in your `Ingress` spec, specifying the hostname and the secret name where the certificate will be stored:

    ```yaml
    spec:
      tls:
      - hosts:
        - app.example.com
        secretName: app-tls-secret
    ```

Example `Ingress` configuration:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-app
  namespace: my-namespace
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
spec:
  ingressClassName: nginx
  tls:
  - hosts:
    - my-app.eduuh.com
    secretName: my-app-tls
  rules:
  - host: my-app.eduuh.com
    http:
      paths:
      - path: /
        pathType: Prefix
        backend:
          service:
            name: my-app
            port:
              number: 80
```
