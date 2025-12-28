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

## 📊 Cluster Status & Applications

For detailed node status, resource capacity, and deployed applications, see **[Cluster Overview](docs/cluster-overview.md)**.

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

1. **Prerequisites**: Install `talosctl`, `kubectl`, `sops`, and `age`.
2. **Access**: Source the helper script to load the kubeconfig:

    ```bash
    source ./export-kubeconfig.sh
    ```

3. **Operations**: See **[Cluster Operations](docs/usage.md)** for detailed guides on managing nodes, accessing dashboards, and troubleshooting.

## 📚 Documentation

* **[Cluster Overview](docs/cluster-overview.md)**: Hardware specs, network layout, and resource usage.
* **[Security Guide](docs/security.md)**: Encryption keys, secret management, and Flux authentication.
* **[Cluster Operations](docs/usage.md)**: Day-to-day tasks and maintenance.

## 🛠️ Maintenance

To apply changes to the cluster nodes, use the base configuration combined with the node-specific patch:

```bash
# Example: Apply configuration to a worker node (e.g., amd-w-minipc)
talosctl apply-config --insecure --nodes <NODE_IP> 
  --file <(sops -d provisioning/worker.yaml) 
  --config-patch @provisioning/nodes/amd-w-minipc.yaml
```

```bash
# Example: Apply configuration to the control plane
talosctl apply-config --insecure --nodes <NODE_IP> 
  --file <(sops -d provisioning/controlplane.yaml) 
  --config-patch @provisioning/nodes/intel-c-firewall.yaml
```


---
Managed with ❤️ and Talos Linux
