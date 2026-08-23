# Operational gotchas

Hard-won, non-obvious facts from the 2026-08 single-node revive. Each of these
cost real debugging time and is not visible from the manifests alone.

## MetalLB won't announce from a control-plane-only node

Talos labels control-plane nodes `node.kubernetes.io/exclude-from-external-load-balancers`.
MetalLB honours it and refuses to announce a VIP from an excluded node. On this
single-node cluster the control plane is also the only worker, so MetalLB saw
zero eligible nodes and silently skipped every LoadBalancer:

```
skipping should announce l2  reason="no available nodes"
```

The address gets allocated (shows as EXTERNAL-IP) but nothing on the LAN can
ARP for it. Fix is `speaker.ignoreExcludeLB: true` in the MetalLB HelmRelease
(`cluster/networking/metallb.yaml`) - not deleting the label, which Talos
restores. Symptom to recognise: `kubectl get servicel2status -A` is empty.

## cert-manager DNS-01 can't self-check: OPNsense blocks outbound :53

The `letsencrypt-prod` ClusterIssuer shipped with
`--dns01-recursive-nameservers=1.1.1.1:53,8.8.8.8:53`. OPNsense blocks outbound
port 53 from the cluster, so cert-manager's propagation self-check times out
forever and no certificate ever issues:

```
Waiting for DNS-01 challenge propagation: dial tcp 1.1.1.1:53: i/o timeout
```

The Cloudflare API calls (over 443) work fine - only the DNS *check* is
blocked. Fix is to point the check at the LAN Pi-holes, which are reachable and
forward TXT upstream (`cluster/cert-manager/cert-manager.yaml`):

```
--dns01-recursive-nameservers=10.10.0.105:53,10.10.0.106:53
```

## Pi-hole v6 here ignores /etc/dnsmasq.d/

Both Pi-holes run with `misc.etc_dnsmasq_d = false`, so a
`/etc/dnsmasq.d/*.conf` drop-in is never read. Wildcard DNS has to go in
`misc.dnsmasq_lines` in `pihole.toml` (or via the v6 API). See
`cluster/README-DNS.md` for the exact records. Two lines are needed, not one:
the `address=/eduuh.com/10.10.0.54` A record plus `address=/eduuh.com/::` to
sink AAAA - otherwise dnsmasq forwards IPv6 queries to Cloudflare and a
dual-stack client can 522 on the proxied record.

## Flux bootstrap: CRD consumers must wait for the HelmReleases

kustomize-controller dry-runs every object before applying any, so a custom
resource (Certificate, ClusterIssuer, IPAddressPool, RecurringJob,
ServiceMonitor, PrometheusRule, longhorn Node) whose CRD is installed by a
HelmRelease *in the same Kustomization* fails the whole apply - including the
release that would create the CRD. On a from-scratch bootstrap, comment those
resources out, let the controllers install, then re-enable them. Steady state
is fine; this only bites an empty cluster.

## Access notes

- **`10.10.0.105`** is a Solar Assistant appliance that also runs Pi-hole.
  Its web UI (Solar Assistant) is on `:80`; the Pi-hole API is on **`:8080`**.
  SSH user is `solar-assistant` (sudo-capable).
- **`10.10.0.106`** is Proxmox LXC 101, reachable via the Proxmox console at
  `https://10.10.0.2:8006`. Its Pi-hole admin API currently has **no password
  set** - anyone on the LAN can reconfigure its DNS. Set one with
  `pihole setpassword` when convenient.

## Cloudflare is split-horizon - do not grey-cloud blindly

`eduuh.com` also serves a blog on Cloudflare Pages. The homelab is LAN-only by
design: the Pi-holes override `*.eduuh.com` to the ingress locally, while
off-LAN the name still resolves to the blog. Grey-clouding or repointing the
wildcard to "fix" a 522 can break the blog. A LAN 522 almost always means the
client resolved via the wrong DNS server (e.g. a second NIC on another subnet),
not a cluster problem.
