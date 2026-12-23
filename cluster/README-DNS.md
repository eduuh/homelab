# DNS and Certificates

> Rewritten 2026-08-22 for the rebuilt cluster. The previous design (in-cluster
> Pi-hole → CoreDNS LoadBalancer → etcd → external-dns) no longer exists.

## How names resolve

```
LAN client
    │
    ▼
Pi-hole  10.10.0.106 (Proxmox LXC 101) - the only resolver
    │        handed out by Kea DHCP on every subnet
    │
    ├── *.eduuh.com ──► 10.10.0.54 ──► ingress-nginx ──► app
    │
    └── everything else ──► upstream resolver, with ad-blocking

Remote (off-LAN)
    │
    └── Tailscale ──► OPNsense subnet route ──► 10.10.0.54 ──► ingress-nginx ──► app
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

The first two lines are not enough on their own:

```
address=/*.eduuh.com/10.10.0.54  # A  -> the ingress
address=/*.eduuh.com/::          # AAAA sink
local=/*.eduuh.com/              # never forward anything else (HTTPS records)
server=/www.eduuh.com/#          # public blog, resolved upstream
server=/_acme-challenge.eduuh.com/#
address=/homelab.eduuh.com/10.10.0.202  # homenode laptop, SSH, not via ingress (see network/README.md)
address=/homelab.eduuh.com/::
```

The first answers A records for the apex and every subdomain. The second is not
optional: with only the A line, dnsmasq still forwards AAAA (IPv6) queries
upstream to Cloudflare, so a dual-stack client can follow the IPv6 answer to the
proxied record and get a 522. `::` answers those locally with an unreachable
address, forcing the client back to the working IPv4 record.

`local=` closes the same hole for every other record type. Chrome also asks for
the `HTTPS` record, which the `address=` lines do not cover; forwarded, it comes
back from Cloudflare as a CNAME to the Pages blog with Cloudflare IP hints, and
Chrome follows it to a 522 while curl still works (2026-12-16).

Apply it over the v6 API (no drop-in file, no UI):

```bash
# .105 (Solar Assistant appliance, Pi-hole API on :8080) needs its admin
# password; edit /etc/pihole/pihole.toml over SSH and `systemctl restart
# pihole-FTL`, or authenticate to the API first.
# .106 (Proxmox LXC 101) has an admin password too (API answers 401 without
# it): authenticate first, then send the session id.
sid=$(curl -s -X POST http://10.10.0.106/api/auth -d '{"password":"<admin password>"}' | jq -r .session.sid)
curl -X PATCH http://10.10.0.106/api/config -H "X-FTL-SID: $sid" \
  -H 'Content-Type: application/json' \
  -d '{"config":{"misc":{"dnsmasq_lines":["address=/eduuh.com/10.10.0.54","address=/eduuh.com/::"]}}}'
```

Read it back with `curl -s http://<pihole>/api/config/misc`. FTL rewrites
`pihole.toml` on apply, so the value survives reboots. Do **both** resolvers -
DHCP hands out `.105` and `.106`, so fixing only one leaves resolution working
for roughly half of clients.


## Fixed addresses

| Service | IP | Notes |
| ------- | -- | ----- |
| ingress-nginx | `10.10.0.54` | pinned via `loadBalancerIP`; the wildcard points here |
| Syncthing (LB) | `10.10.0.56` | discovery/relay ports need a dedicated LB IP |
| MetalLB pool | `10.10.0.53-10.10.0.60` | sits below the DHCP pool (`.100`-`.199`) |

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
to `eduuh.com` and `wira360.com` (the latter for
`cluster/cert-manager/wira360-certificate.yaml`).

## Public exposure

The cluster is **not** internet-facing. Cloudflare should hold `*.eduuh.com` as
**DNS-only (grey cloud)** — used solely so DNS-01 can complete. A proxied
(orange cloud) record makes Cloudflare try to reach a non-existent origin and
return `522`.

The one exception is `forge-mcp.eduuh.com`, a proxied CNAME to a Cloudflare
Tunnel (`cluster/apps/forge-mcp-tunnel.yaml`) that publishes only Forge's MCP
paths for the claude.ai connector. On the LAN the Pi-hole wildcard still sends
that name to the ingress, which has no such host and answers `404`.

Remote access is via Tailscale, and OPNsense is the only house machine on the
tailnet: it advertises `10.10.0.0/24`, so a remote device reaches
`10.10.0.54` and every `nginx` ingress through it. Nothing in the cluster
joins the tailnet and there is no `tailscale` ingress class.

## Adding a service

1. Create the Deployment, Service, and Ingress.
2. Use `ingressClassName: nginx` and `secretName: eduuh-wildcard-tls`.
3. Add the namespace to both reflector annotation lists in
   `cluster/cert-manager/wildcard-certificate.yaml`.
4. DNS needs no change — the wildcard already covers it.

## Adding a box that isn't in the cluster

Proxmox, the Pi-holes, Home Assistant, the MikroTik and OPNsense all answer on
`*.eduuh.com` without any DNS record of their own. They ride the same wildcard
into ingress-nginx, which reverse-proxies back out to the LAN IP.

The pattern is a selector-less `Service` + a hand-written `EndpointSlice` holding
the IP + an `Ingress`. It lives in `cluster/apps/external-hosts.yaml`
(`firewall.yaml` holds OPNsense). Use `namespace: default` — it is already in both
reflector lists, so step 3 above is a no-op.

Do **not** use `type: ExternalName` with an IP address. ExternalName is a CNAME
target and must be a DNS name; ingress-nginx 1.11 passed IPs through by accident
and 1.15 resolves them properly, serving 503.

Two gotchas worth knowing before adding another one:

- Some devices reject a proxied `Host` header. OPNsense's DNS-rebind protection
  needed `nginx.ingress.kubernetes.io/upstream-vhost: "10.10.0.1"`. Proxmox, both
  Pi-holes and the MikroTik do not — they were tested and answer normally.
- Home Assistant rejects `X-Forwarded-For` from an untrusted proxy with a `400`,
  and nginx sets that header on every request. HA needs
  `http.use_x_forwarded_for: true` plus `trusted_proxies` in its own
  `configuration.yaml`. Anything else fronting a proxy-aware app may need the
  equivalent.

  **Trust the node IPs, not the pod CIDR.** Flannel runs with `--ip-masq`, so pod
  egress to a LAN address is SNAT'd to the node it runs on. Measured by connecting
  from each controller pod to a listener: pod `10.244.0.108` arrives as
  `10.10.0.200`, pod `10.244.1.243` arrived as `10.10.0.201` (`intel-w-acemagic`,
  removed 2026-12-12). ingress-nginx is a DaemonSet, so every LAN node IP must be
  trusted:

  ```yaml
  http:
    use_x_forwarded_for: true
    trusted_proxies:
      - 10.10.0.200   # amd-w-minipc
      - 10.10.0.201   # intel-w-laptopvm
  ```

  Add a new node's IP here if the cluster grows, or the app starts 400ing only for
  requests that happen to land on that node.

These names only work while the cluster does. The IPs remain the way back in
during an outage — which matters most for Proxmox, since it hosts OPNsense,
Pi-hole 2 and Home Assistant.

## Testing

```bash
# Should return 10.10.0.54
dig @10.10.0.106 anything.eduuh.com +short

# Certificate should be the wildcard, not a per-host cert
echo | openssl s_client -connect 10.10.0.54:443 -servername memos.eduuh.com 2>/dev/null \
  | openssl x509 -noout -subject -ext subjectAltName

kubectl get certificate -n cert-manager
kubectl get secret eduuh-wildcard-tls -A
```
