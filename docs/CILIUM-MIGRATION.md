# CNI Migration to Cilium

## Overview

This document describes the migration from the default Kubernetes CNI to Cilium with Hubble for enhanced network observability.

## Current State

The cluster is currently using Kubernetes default networking (no custom CNI configured). The Talos configuration shows:

```yaml
cluster:
  network:
    cni:
      name: none  # Uses Kubernetes default
```

## Migration Plan

### Phase 1: Deploy Cilium as CNI

1. **Deploy Cilium via Helm** - The Helm chart will deploy Cilium as a DaemonSet
2. **Enable Hubble** - For network observability and service maps
3. **Update Talos configuration** - Configure Talos to skip CNI installation (let Cilium handle it)

### Phase 2: Node Reconfiguration (Breaking Change)

⚠️ **WARNING: This requires node reconfiguration and will cause downtime**

To fully migrate to Cilium, the Talos machines must be reconfigured:

```yaml
cluster:
  network:
    cni:
      name: none  # Let Cilium handle CNI
```

Then apply the configuration:
```bash
talosctl apply-config --nodes <node-ip> --file <(sops -d provisioning/controlplane.yaml)
talosctl apply-config --nodes <node-ip> --file <(sops -d provisioning/worker.yaml)
```

### Phase 3: Verification

1. Check Cilium status:
   ```bash
   kubectl -n kube-system exec -it ds/cilium -- cilium status
   ```

2. Verify Hubble:
   ```bash
   kubectl -n kube-system exec -it ds/cilium -- hubble status
   ```

3. Test network connectivity:
   ```bash
   kubectl run test-pod --image=nginx --rm -it -- /bin/sh
   ```

## Cilium Features Enabled

- **eBPF-based networking** - High performance packet processing
- **Hubble observability** - Service maps, flow logs, network metrics
- **Network policies** - Enhanced microsegmentation
- **Prometheus metrics** - Network performance monitoring
- **Service mesh capabilities** - Optional for future use

## Rollback Plan

If Cilium causes issues:

1. Remove Cilium:
   ```bash
   kubectl delete -k cluster/networking/cilium/
   ```

2. Revert Talos configuration to use default CNI
3. Restart nodes to restore original networking

## Resources

- [Cilium Installation Guide](https://docs.cilium.io/en/stable/gettingstarted/k8s-install-default/)
- [Cilium on Talos Linux](https://www.talos.dev/v1.5/kubernetes-guides/network/deploying-cilium/)
- [Hubble Observability](https://docs.cilium.io/en/stable/observability/hubble/)
