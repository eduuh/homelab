# DNS across the segments

Where each segment resolves, and why it is not the same answer everywhere.

| Segment | Handed out by DHCP | Filtered |
|---|---|---|
| TRUSTED `10.10.0.0/24` | `10.10.0.105, 10.10.0.106` | yes |
| OFFICE `10.20.0.0/24` | `10.10.0.106` | yes |
| IOT `10.30.0.0/24` | `10.10.0.106` | yes |

Two Pi-holes exist. Only TRUSTED gets both, and that is not a preference.

## RESOLVED 23 Aug: `10.10.0.105` is a working secondary again

Two settings on that Pi, both now corrected:

```
listeningMode = "LOCAL"  ->  "ALL"     # answered only directly-attached subnets
optimizer     = 3600     ->  -1        # dnsmasq serve-stale
```

`listeningMode = LOCAL` is what made it refuse OFFICE and IOT. `optimizer` is
the serve-stale window that kept an expired upstream CNAME for
homepage.eduuh.com alive for hours, in preference to the
`address=/eduuh.com/10.10.0.54` rule, on **both** Pi-holes.

Note `pihole restartdns` does not clear that cache - it reloads lists and leaves
FTL running, uptime unchanged. Only `systemctl restart pihole-FTL` does.

All three segments now receive `10.10.0.106,10.10.0.105` (Pi-hole 2 first since
2026-11-30, when Pi-hole 1 was down and every lookup waited on it), and IOT gained
a pass rule for `.105` to match the one it already had for `.106`. Verified from
OFFICE and IOT source addresses against both resolvers.

The original problem, kept for the record:

## `10.10.0.105` only answered its own subnet

```
from 10.20.0.1 -> 10.10.0.105    no answer
from 10.20.0.1 -> 10.10.0.106    NOERROR
from 10.10.0.1 -> 10.10.0.105    NOERROR     <- control: the host is fine
```

dnsmasq's `local-service` default. Routing is not involved — `.106` proves the
return path. TRUSTED works because it is directly attached.

Handing both to a routed segment would leave roughly half of every client's
lookups stalling on a resolver that never replies, while every config file read
correctly. So routed segments get `.106` alone. One working resolver beats one
working and one black hole.

To fix, on the Pi: `pihole -a -i all` then `pihole restartdns`. The OFFICE pass
rule for `.105` is already in place for that day; IOT deliberately has no such
rule, because opening the untrusted segment to a host that refuses to answer buys
nothing.

## The holes, exactly

Both non-trusted segments reach TRUSTED on port 53 and nothing else.

```
OFFICE (opt4)   pass tcp/udp -> 10.10.0.105 :53      <- staged, .105 not yet serving
                pass tcp/udp -> 10.10.0.106 :53
IOT    (opt1)   pass tcp/udp -> 10.10.0.106 :53      <- one host only
```

Each sits immediately **before** that interface's `block DNS to any` and
`block to 10.0.0.0/8`. Position is the whole mechanism. On IOT they also sit
before the `route-to wg0` rule, so tunnelled devices resolve locally instead of
sending DNS down Surfshark.

## Verified from real clients, not from the firewall

A query sourced on the firewall bypasses the very interface rules under test. So
both segments were checked from a namespace holding an actual DHCP lease.

```
                        OFFICE 10.20.0.100      IOT 10.30.0.100
resolver handed out     10.10.0.106             10.10.0.106
github.com              20.87.245.0             20.87.245.0
doubleclick.net         0.0.0.0                 0.0.0.0
@1.1.1.1 / @8.8.8.8     blocked                 blocked
proxmox :22             blocked                 blocked
firewall :443           blocked                 blocked
pi-hole :80             blocked                 blocked
10.10.0.106 udp/53      reachable               reachable    <- the control
https://github.com      HTTP 200                HTTP 200
```

That last control is what makes the rest mean anything. A suite where every line
reads "blocked" proves nothing until something is expected to pass and does.

## Two things still open

**The gateway resolver is an unfiltered bypass.** Both segments still permit DNS
to their own gateway, and Unbound there does not filter:

```
dig @10.30.0.1 doubleclick.net  ->  172.217.170.174     (real address, unfiltered)
dig @10.10.0.106 doubleclick.net ->  0.0.0.0            (filtered)
```

Any device that hardcodes its gateway as DNS silently opts out of filtering.
DHCP hands out `.106`, so well-behaved devices are fine; this is about the ones
that are not. Two ways to close it:

- Drop the `pass DNS to (vlan01)` / `(vtnet1)` rules. Simple, but a device that
  hardcodes the gateway then has no DNS at all.
- **Better: an `rdr` rule that transparently redirects any port 53 on the
  segment to `10.10.0.106`.** Hardcoded resolvers keep working *and* get
  filtered, including devices pointed at `8.8.8.8` that are currently just
  blocked outright.

**Device-to-device isolation inside IOT is not what the firewall rule suggests.**
From a test client on the wired trunk, `10.30.0.30` answered ping. Rule 104
(`block ... to (vlan01:network)`) did not stop it, and could not: that traffic is
switched, never routed, so it never reaches the firewall. The MikroTik's
`horizon=1` is what actually isolates IoT devices, and horizon only blocks
forwarding between ports sharing the same value — the trunk has `horizon=none`,
so trunk-to-device is permitted by design.

This is not a new hole, and the firewall rule is still worth having as the layer
that survives someone plugging in a dumb switch. But it means the real isolation
lives on the MikroTik, which is currently a box nobody can log into.

Note also that `10.30.0.101` reported "blocked" in the same test, and that result
is worth nothing — plenty of IoT devices simply ignore ICMP. A negative from a
host that may not answer anyway is not evidence.

## Split horizon covers subdomains only (2026-11-30)

`misc.dnsmasq_lines` on **both** Pi-holes:

```
address=/*.eduuh.com/10.10.0.54      # homelab subdomains -> ingress
address=/*.eduuh.com/::
server=/www.eduuh.com/#              # www -> public DNS
server=/_acme-challenge.eduuh.com/#  # ACME TXT -> public DNS
```

It used to be `local=/eduuh.com/` + `address=/eduuh.com/...`, which matches the
apex and every type. Two things broke:

- **The public site.** `eduuh.com` and `www.eduuh.com` (Cloudflare) resolved to
  the ingress from inside the house, so the blog failed with a certificate error.
- **Certificate renewal.** TXT for `_acme-challenge.eduuh.com` came back empty,
  cert-manager's DNS-01 self-check waited forever, and the wildcard certificate
  expired on 2026-11-20.

The `*.` prefix (dnsmasq 2.86+) matches subdomains but not the apex; `server=/.../#`
sends those names to the normal upstream servers. Apply on a Pi-hole with
`sudo pihole-FTL --config misc.dnsmasq_lines '[...]'`. The previous config is
saved beside it as `/etc/pihole/pihole.toml.bak-split-horizon`.


## TCL TV telemetry is blocked (2026-12-07)

The Google TV on IOT (`10.30.0.36`) is TCL-built. Its firmware held about seven
connections open at all times to `*.api.leiniao.com` (TCL's Shenzhen software
arm: push messages, launcher, ads, upgrades), hosted on Alibaba Cloud Singapore
(`8.219.0.0/16`, `8.222.0.0/16`, `47.236.0.0/14`) on ports 6177/6179. None of it
is needed by Netflix, YouTube, Prime Video or Jellyfin.

Both Pi-holes carry one regex deny entry, added with `pihole --regex`:

```
(^|\.)(leiniao\.com|tcllauncher\.com|huan\.tv|cedock\.com|tclking\.com)$
```

That is every TCL backend the TV queried over 14 days. `tcl.com` is left alone
because it is also the public website. Expect TCL-only features (TCL channels,
firmware update prompts) to stop working; Google TV itself is unaffected.

A second regex deny entry covers Transsion (Tecno/Infinix/itel phone OS
telemetry, app store and ad network), seen from a visitor's phone on IOT:

```
(^|\.)(shalltry\.com|transsion-os\.com|transsion\.com|palmplaystore\.com|hisavana\.com|eagllwin\.com)$
```

DNS blocking did not stop the TV on its own: it kept reconnecting to IPs it
already held. The firewall rule against alias `tcl_cloud` does that; see
`docs/network-plan.md`, "Inbound to IoT, and the TCL TV".
