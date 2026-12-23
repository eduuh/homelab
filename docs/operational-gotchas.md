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
blocked. Fix is to point the check at OPNsense's Unbound, which the cluster
may query (`cluster/cert-manager/cert-manager.yaml`). Never the Pi-hole: it
answers every `*.eduuh.com` name locally, `_acme-challenge` TXT included.

```
--dns01-recursive-nameservers=10.10.0.1:53
```

The chain is devices -> Pi-hole `10.10.0.106` -> OPNsense `10.10.0.1` -> Quad9;
cert-manager joins at OPNsense. A challenge that was looked up before its TXT
record existed stays NXDOMAIN at Quad9 for up to the zone's SOA minimum (30
min on Cloudflare). Flushing Unbound on OPNsense does not help; wait it out.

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
ServiceMonitor, PrometheusRule, longhorn Node, ClusterSecretStore,
ExternalSecret) whose CRD is installed by a
HelmRelease *in the same Kustomization* fails the whole apply - including the
release that would create the CRD. On a from-scratch bootstrap, comment those
resources out, let the controllers install, then re-enable them. Steady state
is fine; this only bites an empty cluster.

## Access notes

- **`10.10.0.105`** is a Solar Assistant appliance. Its web UI is on `:80`. It
  ran a Pi-hole on `:8080` until 2026-12-16; that is switched off now.
  SSH user is `solar-assistant` (sudo-capable).
- **`10.10.0.106`** is Proxmox LXC 101, reachable via the Proxmox console at
  `https://10.10.0.2:8006`. Its Pi-hole admin API is password-protected
  (reset with `pihole setpassword` inside the container).

## Cloudflare is split-horizon - do not grey-cloud blindly

`eduuh.com` also serves a blog on Cloudflare Pages. The homelab is LAN-only by
design: the Pi-holes override `*.eduuh.com` to the ingress locally, while
off-LAN the name still resolves to the blog. Grey-clouding or repointing the
wildcard to "fix" a 522 can break the blog. A LAN 522 almost always means the
client resolved via the wrong DNS server (e.g. a second NIC on another subnet),
not a cluster problem.

## Proxied apps see the NODE IP, not the pod IP

Non-cluster boxes get a `*.eduuh.com` name by being reverse-proxied through
ingress-nginx (`cluster/apps/external-hosts.yaml`, `firewall.yaml`). Any app
behind that proxy which cares about client IP - allowlists, IP bans, login
throttling - has to be told which address to trust, and the obvious answer is
wrong.

Flannel runs with `--ip-masq`, so a pod talking to a LAN address is SNAT'd to the
node it happens to be running on. The pod CIDR never appears on the wire.
Measured by connecting from each controller pod to a listener:

| Controller pod | Node | Source IP the device sees |
| -------------- | ---- | ------------------------- |
| `10.244.0.108` | `amd-w-minipc` | `10.10.0.200` |
| `10.244.1.243` | `intel-w-acemagic` (removed 2026-12-12) | `10.10.0.201` |
| - | `intel-w-desktop` | `10.10.0.201` (on the LAN since 2026-12-14; was `10.20.0.50` on OFFICE) |

ingress-nginx is a **DaemonSet**, so either node can originate the request.
Trusting only one produces the worst kind of bug: it works, then fails on
refresh, depending on which node took the connection. Trust every node:
`10.10.0.200` and `10.10.0.201`. External clients only reach the controller on
`amd-w-minipc` (the Service is `externalTrafficPolicy: Local` and MetalLB never
announces from the VM), so a missing `.50` breaks in-cluster callers only.

Never trust `10.10.0.1`. A client that
reaches the LAN over Tailscale (this desktop, for one: `10.10.0.0/24 dev
tailscale0`) is SNATed by OPNsense's Tailscale subnet router and arrives as
`10.10.0.1` - trusting it trusts every tailnet device.

### Home Assistant is the case that bites

nginx sets `proxy_set_header X-Forwarded-For` on every server block
unconditionally. HA rejects that header outright unless it is configured to trust
the sender - it fails closed on purpose, because X-Forwarded-For is spoofable and
HA uses client IP for login throttling and IP bans.

Isolated by sending each header directly to `10.10.0.52`: `X-Forwarded-For` alone
returns **400**, while `X-Forwarded-Proto`, `X-Forwarded-Host`, `X-Real-IP` and a
rewritten `Host` all return 200.

Setup on HA 2026.8 and later: **Settings → System → Network → Reverse proxy**.
Turn on *Trust X-Forwarded-For*, add `10.10.0.200/32` and `10.10.0.201/32` as
trusted proxies, then *Save and restart*. HA stores this in `.storage/http`.
An `http:` block in `configuration.yaml` is **ignored** on these versions
(`.storage/http` has `yaml_migration_done: true`): on 2026-12-01 the block below
passed `ha core check`, HA restarted, and it still logged `not set-up for
reverse proxies` until the UI setting was saved.

**Saving is not enough: confirm it.** HA writes the new setting to `pending`
in `.storage/http`, runs it as a trial on the next start, and reverts to
`stable` five minutes later unless the change is confirmed in the UI. The
2026-12-01 save was never confirmed, so it sat as `"error": "not_promoted"` and
`hass.eduuh.com` kept returning 400 until 2026-12-13. Fixed then by stopping
core (`ha core stop`) and writing the setting into `stable` with
`"pending": null` - the shape a confirmed promotion leaves. Do not delete the
`pending` key: HA's `http` component then fails to load (`KeyError: 'pending'`)
and the whole UI is down.

On older versions, edit `configuration.yaml` on VM 102 (File Editor or Terminal
add-on, or the Proxmox console; HA OS has **no SSH** on 22 or 22222 unless the
add-on is installed), then restart Home Assistant:

```yaml
http:
  use_x_forwarded_for: true
  trusted_proxies:
    - 10.10.0.200   # amd-w-minipc
    - 10.10.0.201   # intel-w-desktop
```

Verified against Home Assistant 2026.9.0 in a throwaway container, testing each
case on a **freshly created** container (a `docker restart` answers before the
config reloads and reports a false pass):

| `trusted_proxies` | Result | Log line |
| ----------------- | ------ | -------- |
| no `http:` block | `400` | `...but your HTTP integration is not set-up for reverse proxies` |
| the pod CIDR `10.244.0.0/16` | `400` | `Received X-Forwarded-For header from an untrusted proxy <ip>` |
| the actual source IP | `302` | none |

The two failures log *different* messages. `not set-up for reverse proxies` means
`use_x_forwarded_for` is missing; `untrusted proxy` means it is set but the
address is wrong - and the message names the address you should have trusted.

The same reasoning applies to anything else proxied that filters on client IP;
Proxmox, both Pi-holes and the MikroTik do not, and need nothing.

## After a power cut: wrong clock looks like "no internet"

2026-12-14: Proxmox came back with its hardware clock reset to 2025-09-03, and
the OPNsense VM inherits the host clock at start. The WAN was fine (it pinged
`8.8.8.8`), but Unbound failed every DNSSEC check on the wrong date (`SERVFAIL`),
Tailscale's TLS failed, and NTP could not repair it because the pool hostnames
need DNS. Check `date -u` on Proxmox and OPNsense before blaming the ISP.

Both now also sync from NTP servers by IP (Cloudflare `162.159.200.1`/`.123`,
Google `216.239.35.0`/`.4`): Proxmox in `/etc/chrony/sources.d/by-ip.sources`,
OPNsense under Services > Network Time > General. OPNsense's `ntpd -g` steps
any offset once it reaches one of them. Replace the Proxmox board's CMOS
battery to stop the reset. Manual fix if it recurs:
`date -u -s @<epoch>; hwclock --systohc` on Proxmox, `date -u -f %s <epoch>` on
OPNsense, then restart Unbound.

`amd-w-minipc` also stayed off after that outage and had to be started by hand.
Its MAC is `b0:41:6f:0f:31:ae`, so a magic packet to the LAN broadcast can
start it if Wake-on-LAN is enabled in its BIOS. Its own clock came back right
(Talos syncs `time.cloudflare.com`).

## After a power cut: a device leased an address from the ISP router

2026-12-23: the hEX timed out in Glance but still switched traffic. While OPNsense
was down, the ISP router's DHCP had reached the LAN and leased it `192.168.100.12`.
That server was gone once OPNsense was back, but the hEX kept the lease and sent
its replies to the dead gateway `192.168.100.1`.

Find such a device by ARP-probing `192.168.100.0/24` from Proxmox, or for the hEX
by its MNDP broadcast (`tcpdump -ni vmbr0 -vv -X udp port 5678`), which carries its
address. Its link-local address answers ping but not logins: its services only
accept `10.10.0.0/24`. To get in, have Proxmox stand in for the dead gateway, so
the replies come back:

```bash
ip addr add 192.168.100.1/32 dev vmbr0
ip route add 192.168.100.12/32 dev vmbr0 src 10.10.0.2
# from a machine with the hEX key: ssh -J root@10.10.0.2 admin@192.168.100.12
#   /ip dhcp-client release [find]
ip route del 192.168.100.12/32 dev vmbr0
ip addr del 192.168.100.1/32 dev vmbr0
```

The hEX is static since 2026-12-24, so it cannot recur there. Any other DHCP device
can still be caught; power-cycle it once OPNsense is up.

## OPNsense shaper: reload dnctl before ipfw

2026-12-19: enabling the traffic shaper from a script cut the internet. On
OPNsense 26 the pipes and queues belong to a separate `dnctl` service;
`configctl ipfw reload` only loads the rules. The rules went live pointing at
pipes that did not exist in the kernel, and every WAN packet was dropped. The
sign is rules in `ipfw show` while `dnctl pipe show` is empty.

Apply it the way Firewall > Shaper > Apply does, in this order:

```
configctl template reload OPNsense/Shaper
configctl template reload OPNsense/IPFW
configctl shaper reload    # pipes and queues (dnctl)
configctl ipfw reload      # rules
```

Then check `dnctl pipe show` lists every pipe. Rules added through the model in
the same PHP process as their pipes fail validation ("Related pipe or queue not
found"): save the pipes first, then add rules in a new process.

The "OPNsense Router API" key in 1Password returns 401 as of 2026-12-19, so
this was done over SSH as root (`sh -s`, since root's shell is csh).
