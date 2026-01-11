# DNS Configuration for Services

## Overview

This cluster runs Pi-hole for DNS with ad-blocking and uses CoreDNS for internal service discovery:

1. **Pi-hole** (`10.0.0.55`): Primary DNS server with ad-blocking
2. **CoreDNS** (`10.0.0.53`): Serves `*.eduuh.com` internal services from etcd
3. **External-DNS**: Automatically creates DNS records for ingresses in etcd
4. **Cloudflare** (`1.1.1.1`): Fallback for public domains and general DNS

## Architecture

```
Client DNS Query
       │
       ▼
  Pi-hole (10.0.0.55)
       │
       ├── *.eduuh.com ──────► CoreDNS (10.0.0.53)
       │                            │
       │                            ├── etcd (internal services)
       │                            │   └── glance.eduuh.com → 10.0.0.54
       │                            │
       │                            └── fallthrough → Cloudflare
       │                                └── eduuh.com → public IP
       │
       └── other domains ──────► Cloudflare (1.1.1.1)
                                  (with ad-blocking applied)
```

## Current Services with DNS Names

| Service | External DNS | Notes |
| ------- | ------------ | ----- |
| **Pi-hole** | `pihole.eduuh.com` | DNS admin interface |
| **Glance** | `glance.eduuh.com` | Dashboard |
| **IT-Tools** | `tools.eduuh.com` | Developer tools |
| **Longhorn** | `longhorn.eduuh.com` | Storage UI |
| **Immich** | `images.eduuh.com` | Photo management |
| **Memos** | `memos.eduuh.com` | Notes |
| **n8n** | `n8n.eduuh.com` | Automation |
| **Nextcloud** | `nextcloud.eduuh.com` | File sync |
| **Uptime Kuma** | `uptime.eduuh.com` | Monitoring |
| **Vaultwarden** | `bitwarden.eduuh.com` | Password manager |

## Key IPs

| Service | IP | Purpose |
| ------- | -- | ------- |
| Pi-hole DNS | `10.0.0.55` | Primary DNS for all clients |
| CoreDNS | `10.0.0.53` | Internal eduuh.com resolution |
| Ingress | `10.0.0.54` | All HTTP/HTTPS services |

## Client Configuration

Point your router or devices to use `10.0.0.55` as the DNS server.

### Router Configuration
Set your router's DHCP to distribute `10.0.0.55` as the DNS server to all clients.

### Manual Configuration
On individual devices, set DNS to `10.0.0.55`.

## Split DNS: Internal vs Public Domains

The setup handles both internal cluster services and public domains under `eduuh.com`:

- **Internal services** (e.g., `glance.eduuh.com`): Resolved by CoreDNS via etcd → cluster IP
- **Public domains** (e.g., `eduuh.com`, `staging.eduuh.com`): CoreDNS falls through to Cloudflare → public IP

This is configured in CoreDNS with the `fallthrough` directive in the etcd plugin.

## Adding New Services

1. Create a Deployment, Service, and Ingress with the desired hostname
2. Add cert-manager annotation: `cert-manager.io/cluster-issuer: letsencrypt-prod`
3. External-DNS automatically creates the DNS record in etcd
4. The service is immediately accessible at `<name>.eduuh.com`

## Testing DNS Resolution

```bash
# Test internal service (should return 10.0.0.54)
dig @10.0.0.55 glance.eduuh.com

# Test public domain fallthrough (should return Cloudflare public IP)
dig @10.0.0.55 eduuh.com

# Test ad-blocking (should return 0.0.0.0)
dig @10.0.0.55 ads.google.com

# Test from within cluster
kubectl run -it --rm debug --image=nicolaka/netshoot --restart=Never -- nslookup glance.glance.svc.cluster.local
```

## Pi-hole Admin

Access the Pi-hole admin interface at: https://pihole.eduuh.com/admin

Default password is set in the `pihole-secret` Secret. Change it after first login.

## Troubleshooting

### DNS not resolving
```bash
# Check Pi-hole pod
kubectl get pods -n pihole
kubectl logs -n pihole -l app=pihole

# Check CoreDNS
kubectl logs -n kube-system -l k8s-app=kube-dns

# Check external-dns
kubectl logs -n external-dns -l app=external-dns
```

### Service not in DNS
```bash
# Verify ingress has an address
kubectl get ingress -A

# Check etcd for the record
kubectl exec -n kube-system etcd-0 -- etcdctl get /skydns --prefix
```
