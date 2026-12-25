# GitHub Copilot Instructions

This repository is a GitOps-managed Kubernetes home lab on Talos Linux: one
control-plane node and its workers, reconciled by Flux v2 from `cluster/` on
`main`. It is not highly available.

**Read [`CLAUDE.md`](../CLAUDE.md) first.** It is the maintained description of
the nodes, storage, network and commands, and it wins if this file disagrees.

## Rules that matter most

1. **Never commit plaintext secrets.** App and cluster Secrets live in the
   1Password vault `homelab` (item `<namespace>.<name>`) and are declared as an
   `ExternalSecret`; see `cluster/README-SECRETS.md`. SOPS is only for the
   1Password Connect bootstrap Secrets, `provisioning/` and `network/`.
2. **Change git, not the cluster.** A merge to `main` deploys everything under
   `cluster/`. Do not `kubectl apply` production changes.
3. **Talos has no SSH.** Use `talosctl`. Files in `provisioning/` are machine
   configs, not Kubernetes manifests. Apply them together with the matching
   patch in `provisioning/nodes/`, and check the install disk first.
4. **Storage.** Use the `longhorn` StorageClass for PVCs, never `local-path`.
   CLAUDE.md lists the exceptions for media.
5. **New apps** go in `cluster/apps/` and are listed in
   `cluster/apps/kustomization.yaml`. Add a line to
   `cluster/apps/activity/apps.json`, a `monitor` site to the matching group
   in `cluster/apps/glance/glance.yml` (being replaced by
   activity.eduuh.com) and its alias to "Failing checks" there, and the
   namespace to both reflector lists in
   `cluster/cert-manager/wildcard-certificate.yaml`.
6. **Ingress TLS** uses `secretName: eduuh-wildcard-tls`, with no
   `cert-manager.io/cluster-issuer` annotation.
7. **Devices outside the cluster** are proxied from
   `cluster/apps/external-hosts.yaml` with a Service and EndpointSlice, never
   `type: ExternalName` with an IP.

## Access

`source scripts/homelab-env.sh` before `kubectl`, `flux`, `talosctl` or `sops`.
