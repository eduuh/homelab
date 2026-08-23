# DNS and Certificates

> Rewritten 2026-08-22 for the rebuilt cluster. The previous design (in-cluster
> Pi-hole → CoreDNS LoadBalancer → etcd → external-dns) no longer exists.

## How names resolve

```
LAN client
    │
    ▼
Pi-hole  10.10.0.105 (Raspberry Pi)  /  10.10.0.106 (Proxmox LXC 101)
    │        handed out by Kea DHCP on the LAN subnet
    │
    ├── *.eduuh.com ──► 10.10.0.54 ──► ingress-nginx ──► app
    │
    └── everything else ──► upstream resolver, with ad-blocking

Remote (off-LAN)
    │
    └── Tailscale ──► tailscale-class ingress ──► app
```

There is **no in-cluster DNS stack**. Every `*.eduuh.com` hostname is served by
the same ingress controller, so a single wildcard record replaces per-record
automation. That removed four moving parts: `external-dns`, the standalone
`etcd` StatefulSet it wrote to, the CoreDNS LoadBalancer service, and the
CoreDNS configmap. The etcd StatefulSet was single-replica, which on a
one-node cluster made it a single point of failure for all internal DNS.

## Required manual DNS setup

On **both** Pi-holes, add one local DNS record:

| Domain | IP |
| ------ | -- |
| `*.eduuh.com` | `10.10.0.54` |

Pi-hole's admin UI does not accept wildcards under *Local DNS Records*, and a
`/etc/dnsmasq.d/*.conf` drop-in is **ignored** on these two boxes: both run
Pi-hole v6 with `misc.etc_dnsmasq_d = false`, so FTL never reads that directory.
The wildcard has to go into `misc.dnsmasq_lines` in `pihole.toml` instead.

Two lines are needed, not one:

```
address=/eduuh.com/10.10.0.54    # A  -> the ingress
address=/eduuh.com/::            # AAAA sink
```

The first answers A records for the apex and every subdomain. The second is not
optional: with only the A line, dnsmasq still forwards AAAA (IPv6) queries
upstream to Cloudflare, so a dual-stack client can follow the IPv6 answer to the
proxied record and get a 522. `::` answers those locally with an unreachable
address, forcing the client back to the working IPv4 record.

Apply it over the v6 API (no drop-in file, no UI):

```bash
# .105 (Solar Assistant appliance, Pi-hole API on :8080) needs its admin
# password; edit /etc/pihole/pihole.toml over SSH and `systemctl restart
# pihole-FTL`, or authenticate to the API first.
# .106 (Proxmox LXC 101) currently has NO admin password, so its API is open:
curl -X PATCH http://10.10.0.106/api/config \
  -H 'Content-Type: application/json' \
  -d '{"config":{"misc":{"dnsmasq_lines":["address=/eduuh.com/10.10.0.54","address=/eduuh.com/::"]}}}'
```

Read it back with `curl -s http://<pihole>/api/config/misc`. FTL rewrites
`pihole.toml` on apply, so the value survives reboots. Do **both** resolvers -
DHCP hands out `.105` and `.106`, so fixing only one leaves resolution working
for roughly half of clients.

> Security note: `.106` answering its admin API with no password means anyone
> on the LAN can repoint its DNS. Set one with `pihole setpassword` (via the
> Proxmox console for container 101) when convenient.

## Fixed addresses

| Service | IP | Notes |
| ------- | -- | ----- |
| ingress-nginx | `10.10.0.54` | pinned via `loadBalancerIP`; the wildcard points here |
| Syncthing (LB) | `10.10.0.56` | discovery/relay ports need a dedicated LB IP |
| MetalLB pool | `10.10.0.53-10.10.0.60` | sits below the DHCP pool (`.100`-`.199`) |

Do **not** assign cluster addresses in `10.10.0.208-10.10.0.223`. That is the
`vpn_clients` range on OPNsense: traffic from it is force-routed through the
Surfshark tunnel and hard-blocked by a kill-switch rule when the tunnel is
down. A node or service there would fail intermittently in a way that looks
like a cluster fault.

## Certificates

One wildcard certificate covers everything:

- `Certificate/eduuh-wildcard` in `cert-manager` requests `eduuh.com` and
  `*.eduuh.com` from `letsencrypt-prod`.
- The challenge is **DNS-01 via Cloudflare**, so no inbound connectivity is
  needed. This matters because the OPNsense WAN sits behind a second router.
- The resulting `eduuh-wildcard-tls` secret is mirrored into every app
  namespace by **reflector**. All ingresses reference that one secret name.

Ingresses therefore carry **no** `cert-manager.io/cluster-issuer` annotation.
Adding one back would make cert-manager try to manage a reflected secret and
fight the mirror.

Issuing 22 separate certificates instead would burn Let's Encrypt's
5-failures-per-hour limit during any misconfiguration and lock the cluster out
mid-debug.

### Cloudflare token

`cluster/cert-manager/cloudflare-api-token.yaml` is SOPS-encrypted and ships
with a placeholder. Set the real value before expecting certificates:

```bash
sops cluster/cert-manager/cloudflare-api-token.yaml
```

Scope the token narrowly: **Zone:DNS:Edit** and **Zone:Zone:Read**, restricted
to `eduuh.com`.

## Public exposure

The cluster is **not** internet-facing. Cloudflare should hold `*.eduuh.com` as
**DNS-only (grey cloud)** — used solely so DNS-01 can complete. A proxied
(orange cloud) record makes Cloudflare try to reach a non-existent origin and
return `522`.

Remote access is via Tailscale. Most apps already declare a second,
`tailscale`-class ingress alongside the nginx one.

## Adding a service

1. Create the Deployment, Service, and Ingress.
2. Use `ingressClassName: nginx` and `secretName: eduuh-wildcard-tls`.
3. Add the namespace to both reflector annotation lists in
   `cluster/cert-manager/wildcard-certificate.yaml`.
4. DNS needs no change — the wildcard already covers it.

## Testing

```bash
# Should return 10.10.0.54
dig @10.10.0.105 anything.eduuh.com +short

# Certificate should be the wildcard, not a per-host cert
echo | openssl s_client -connect 10.10.0.54:443 -servername memos.eduuh.com 2>/dev/null \
  | openssl x509 -noout -subject -ext subjectAltName

kubectl get certificate -n cert-manager
kubectl get secret eduuh-wildcard-tls -A
```
