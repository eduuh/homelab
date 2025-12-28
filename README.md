# 🏠 Production Home Lab

Infrastructure as Code for a high-availability Kubernetes cluster running on [Talos Linux](https://www.talos.dev).

## 🌟 Overview

This repository manages the configuration and state of my home laboratory Kubernetes cluster. It follows GitOps principles and prioritizes security through encryption and immutable infrastructure.

**Key Technologies:**

* **OS:** Talos Linux (Immutable, API-managed)
* **Orchestration:** Kubernetes
* **GitOps:** Flux v2 (via SSH)
* **Networking:** MetalLB (Layer 2), Ingress-Nginx, CoreDNS
* **Storage:** Longhorn (Distributed Block Storage)
* **Secret Management:** SOPS + Age + 1Password

## 📊 Cluster Status

* **Kubernetes:** `v1.34.1`
* **Talos Linux:** `v1.11.5`
* **Nodes:** 3 (1 Control Plane, 2 Workers)
* **Resources:** 24 CPU Cores, ~35GB RAM, ~2.1TB Storage
* **Networking:** Flannel CNI, MetalLB, Ingress-Nginx
* **Applications:** Glance (Dashboard), IT-Tools, Longhorn UI

## 📂 Repository Structure

* `provisioning/`: Talos machine configuration (Control Plane, Workers, Kubeconfig). These files are used to bootstrap the nodes.
* `cluster/`: Kubernetes manifests managed by Flux. This is the source of truth for the cluster state.
* `docs/`: Detailed operational documentation.
* `export-kubeconfig.sh`: Helper script to decrypt and load the kubeconfig for the current session.
* `setup-local-kubeconfig.sh`: Helper script to install the decrypted kubeconfig globally to `~/.kube/config`.

## 🔄 GitOps & Flux

This cluster uses [Flux](https://fluxcd.io) for GitOps.

* **Sync:** Flux watches the `cluster/` directory (via SSH) and automatically applies changes to the cluster.
* **Encryption:** Secrets in the `cluster/` directory are encrypted with SOPS. Flux is configured with the Age key to decrypt them automatically.

### Verification (Podinfo)

A `podinfo` deployment is included in `cluster/podinfo.yaml` to verify the GitOps pipeline.

* **Deployment:** Verifies that Flux can sync and apply standard manifests.
* **Secret:** `cluster/podinfo-secret.yaml` contains an encrypted secret. This verifies that Flux's SOPS integration is working correctly (i.e., it can decrypt secrets before applying them).

## 🚀 Getting Started

### Prerequisites

Ensure you have the following tools installed:

* [talosctl](https://www.talos.dev/latest/learn-more/talosctl/)
* [kubectl](https://kubernetes.io/docs/tasks/tools/)
* [sops](https://github.com/getsops/sops)
* [age](https://github.com/FiloSottile/age)

### Accessing the Cluster

**Option 1: Temporary Session (Recommended for security)**
Source the helper script to decrypt the kubeconfig into a temporary file for your current shell session:

```bash
source ./export-kubeconfig.sh
```

**Option 2: Permanent Installation**
Install the decrypted kubeconfig to `~/.kube/config` for global access:

```bash
./setup-local-kubeconfig.sh
```

*Note: This will backup your existing config if one exists.*

## 📚 Documentation

* **[Security Guide](docs/security.md)**: Detailed setup for encryption keys and secret management.
* **[Cluster Operations](docs/usage.md)**: How to access the dashboard, manage nodes, and perform maintenance.

## 🛠️ Maintenance

To apply changes to the cluster nodes, use the base configuration combined with the node-specific patch:

```bash
# Example: Apply configuration to a worker node (e.g., amd-w-minipc)
talosctl apply-config --insecure --nodes <NODE_IP> \
  --file <(sops -d provisioning/worker.yaml) \
  --config-patch @provisioning/nodes/amd-w-minipc.yaml
```

```bash
# Example: Apply configuration to the control plane
talosctl apply-config --insecure --nodes <NODE_IP> \
  --file <(sops -d provisioning/controlplane.yaml) \
  --config-patch @provisioning/nodes/intel-c-firewall.yaml
```

---
Managed with ❤️ and Talos Linux
