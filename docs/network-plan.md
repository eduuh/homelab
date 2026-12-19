# Network Plan

Status: **Phase 2 built and working.** Two segments live, isolation verified.
Last updated: 2026-08-13

The homelab is being rebuilt around networking rather than Kubernetes. This
document is both the design and the record of what has been built.

> Device configs are snapshotted into [`network/`](../network/README.md) —
> secret-stripped views in `network/plain/` and raw configs in
> `network/secrets/`, both SOPS-encrypted. Run `./network/backup.sh` before and after any change;
> the diff between two snapshots *is* the change record. This exists because
> the outage below was caused entirely by config nothing surfaced as an error.

## As-built — what is running today

Verified working 2026-08-13:

| Component | Address | State |
|---|---|---|
| Proxmox host `firewall` | `10.10.0.2` on `vmbr0` | behind the firewall; `192.168.100.20` retired |
| OPNsense VM 100 `fw-saf` | — | 2.5GB intended (configured `3072` as of 2026-12-16), WAN via PCI passthrough + LAN via bridge |
| WAN — `igc0` = `nic1` | DHCP from ISP router (`192.168.100.21`) | 2.5GbE, PCI passthrough |
| LAN — `vtnet0` on `vmbr0`/`nic2` | `10.10.0.1/24` | TRUSTED segment |
| IOT — `vlan01`, tag **30**, parent `vtnet0` | `10.30.0.1/24` | untrusted segment, isolated |
| DHCP — Kea | `10.10.0.100`–`.200`, `10.30.0.100`–`.200` | serving both subnets |
| Pi-hole 1 (on solar-assistant Pi) | `10.10.0.105` (reserved) | filtering + resolving |
| Pi-hole 2 (Proxmox LXC 101) | `10.10.0.106` (reserved) | filtering + resolving |
| Unbound on OPNsense | `10.10.0.1`, `10.30.0.1` | recursive to roots |
| Nest AP | bridged onto LAN | WiFi clients land on `10.10.0.x` |
| MikroTik RB2011 | `10.10.0.3` mgmt, VLAN 30 access layer | 10 IoT ports + `iot` SSID, clients isolated |
| SSH management | OPNsense + Proxmox + MikroTik, key auth | OPNsense listener is LAN-only; see below |

**Management access is the prerequisite, not the polish.** OPNsense now runs
sshd bound to LAN only, with the backup key installed. Every long outage in
this lab traced back to debugging blind through a console that could not be
read; nothing else on this list matters if that is missing.

**DNS chain as built** — note this is the *classic* order, not the gateway-only
model proposed further down:

```
clients ──▶ Pi-hole 10.10.0.105 ──▶ Unbound 10.10.0.1 ──▶ roots
```

Verified: `example.com`, `github.com`, `eduuh.com`, `cloudflare.com` all resolve;
`doubleclick.net` and `googleadservices.com` return `0.0.0.0` (blocked).

> **Loop guard.** Pi-hole's own DHCP reservation hands it `10.10.0.1` as *its*
> DNS, not itself, and Unbound resolves recursively rather than forwarding to
> Pi-hole. Break either of those and the two will bounce queries between each
> other until they time out.

### DNS redundancy — secondary Pi-hole (built and serving)

Pi-hole on the Raspberry Pi is a single point of failure: an SD card dying takes
DNS down for every client. A second instance runs as a Proxmox LXC.

| Setting | Value |
|---|---|
| Container | `101` / `pihole2`, Debian 12, unprivileged |
| Resources | 512MB RAM, 512MB swap, 1 core, 4GB disk |
| Network | `10.10.0.106/24`, gw `10.10.0.1`, DNS `10.10.0.1` |
| Bridge | `vmbr0` on `nic2` — the same bridge OPNsense's LAN sits on |
| Pi-hole | Core v6.4.3 / Web v6.6 / FTL v6.7, 97,647 gravity domains |
| Upstream | `10.10.0.1` (Unbound) — **not itself, not the other Pi-hole** |
| Start on boot | yes |

Both resolvers answer, and Kea hands out `10.10.0.105, 10.10.0.106` to TRUSTED
clients. The "awaiting a cable to `nic0`" blocker is gone: converting the LAN
from PCI passthrough to a bridge put Proxmox, the container and OPNsense's LAN
on the same `vmbr0`, so no extra cable was ever needed.

> **Redundancy scope.** The LXC shares a physical host with OPNsense, so this
> protects against the Pi or its SD card failing — the likely fault — not
> against the Glovary going down. That is the right trade for the effort.

> **Keep them in sync.** Two Pi-holes drift apart. Use Teleporter for a one-off
> copy, or `gravity-sync` to keep blocklists and settings aligned. Not yet done.

### IOT segment (built 2026-08-13)

**The requirement, stated plainly: IoT is a black box.** Devices get internet
and nothing else. They do not touch the rest of the network, they do not use
the Pi-holes, and they do not talk to each other. If an IoT device is
compromised, the blast radius is that device.

VLAN 30 on `vlan01`, parent `vtnet0`, address `10.30.0.1/24`. Kea serves
`10.30.0.100`–`.200` with gateway and DNS both `10.30.0.1` — IoT resolves
through the firewall's own Unbound, never through Pi-hole. That is deliberate:
Pi-hole sits on TRUSTED, and reaching it would mean a hole in the wall for
the sake of ad-blocking a device that has no user staring at ads.

Ten rules on the interface, first-match-wins, verified in `pfctl -sr`:

| # | Action | Destination | Purpose |
|---|---|---|---|
| 1 | pass tcp/udp | **`opt1ip`** :53 | DNS — the IOT gateway address only |
| 2 | pass udp | **`opt1ip`** :123 | NTP — the IOT gateway address only |
| 3 | **block** + log | `(self)` | no GUI, no SSH, nothing else on the firewall |
| 4 | **block** + log | `opt1` net | device-to-device inside the segment |
| 5 | **block** + log | any :53 | no bypassing the resolver with hardcoded public DNS |
| 6 | **block** + log | any :853 | no DNS-over-TLS |
| 7 | **block** + log | `10.0.0.0/8` | no lateral movement |
| 8 | **block** + log | `172.16.0.0/12` | no lateral movement |
| 9 | **block** + log | `192.168.0.0/16` | includes the ISP router on the WAN transit net |
| 10 | pass | any | internet |

> **`opt1ip`, not `(self)`.** The first cut used `(self)` for rules 1–2. In pf
> that expands to *every* address on the firewall, so an IoT device could query
> the TRUSTED-side `10.10.0.1` as well. Rule 3 then never got a chance to stop
> it, because the pass above matched first. Narrowing the destination to the
> interface address closes it.

Rules 5–6 stop the common IoT habit of ignoring DHCP and dialling a hardcoded
`8.8.8.8`. DNS-over-HTTPS cannot be blocked by port — it is 443, and
indistinguishable from ordinary web traffic without SNI inspection. It is
blocked **by destination** instead, via a `doh_resolvers` alias holding the
30 well-known DoH/DoT endpoints (Cloudflare, Google, Quad9, OpenDNS, AdGuard,
NextDNS, ControlD, CleanBrowsing, dns0.eu, Mullvad).

Those are IPs dedicated to the resolver service, not shared CDN front-ends, so
blocking them costs no ordinary web traffic — verified: `example.com` and
`github.com` still load on 443 from the segment.

> **Side effect worth knowing:** `1.1.1.1` and `8.8.8.8` are now unreachable
> from IOT entirely, not just on 443. They are the reflex targets for "is the
> internet up" — so a connectivity test from that segment has to use something
> else, or it fails for the right reason and looks like an outage.

This is mitigation, not closure. A device hardcoding a DoH endpoint on a shared
CDN address, or one that ships its own resolver IP not on this list, still gets
out. The residual gap is now narrow rather than wide open.

DHCP works because OPNsense auto-generates the `bootpc → bootps` pass rules
ahead of these. Outbound NAT is on `automatic`, which already covers `vlan01`.

The blocks log, so `Firewall → Log Files` shows exactly what an IoT device tried
to reach — which is the point of putting them on their own segment.

#### Inbound to IoT (2026-12-07)

Firewall Automation rules (evaluated before the interface rules above) limit
who may open connections into IOT: Home Assistant, and casting from the LAN.
Everything else from LAN, remote-access and OFFICE interfaces is blocked and
logged. A few per-device outbound blocks exist too. Device-level detail is kept
out of this repo, which is public; `network/netguard.sh` checks these rules hold.

#### Device-to-device isolation

Rule 4 blocks IoT peers **at layer 3 only**, which is a backstop rather than the
mechanism. Two devices in `10.30.0.0/24` talk to each other through the switch;
those frames never reach the router, so no firewall rule can see them. Real
enforcement has to happen on the access layer:

- **Wired** — MikroTik split-horizon. Put every IoT access port in the same
  `horizon` value; ports sharing a horizon cannot forward to one another, only
  to the trunk. One property per port, no rules to maintain.
- **Wireless** — `default-forwarding=no` on `wlan1`, which stops associated
  clients from bridging to each other.

Both are in the MikroTik configuration below. Until that switch is configured,
IoT devices sharing a dumb switch **can** still see each other; the segment is
sealed from the rest of the network but not yet internally.

#### Verified, not assumed

`network/verify-isolation.sh iot` proves it — 40 checks across both layers,
all passing as of 2026-08-13.

**Layer 3** builds a VLAN 30 interface on the Proxmox host, moves it into a
**network namespace** so the segment is the only path out, takes a real DHCP
lease, and then tries to reach everything it should not.

**Layer 2** audits the MikroTik's port policy: `vlan-filtering` on, wireless
client isolation on, every interface assigned to the bridge, and per-port PVID
/ `horizon` / `ingress-filtering` / `frame-types`. This part exists because the
layer 3 test traverses the Proxmox bridge and **never touches the MikroTik** —
it is structurally incapable of catching a switch fault. An 18/18 pass sat on
top of an open VLAN-hopping hole for exactly that reason.

Its honest limit: layer 2 is verified by *configuration*, not by packets.
Proving `horizon` and ingress filtering for real needs two devices on separate
physical access ports. The audit catches drift and omission, which is what
actually goes wrong, but it cannot catch a switch that lies about its own
config.

The namespace is the point. A first attempt tested from the Proxmox host
directly and reported four leaks that did not exist — the host is dual-homed, so
that traffic never traversed the firewall at all. Then the rewritten test
reported five DNS leaks that also did not exist, because `dig +short` prints
`;; no servers could be reached` **to stdout**, and the check was grepping for
non-empty output. Both times the firewall was correct and the test was wrong.

> **A test that cannot fail honestly is worse than no test.** It costs the same
> time to run and it teaches you the wrong thing. Check exit codes, and make
> sure the thing under test is genuinely in the path.

### Not yet built

- **OFFICE** — moving to its own physical NIC (`nic0`) at `172.16.20.0/24`
  rather than a VLAN. See the revision note below.
- GUEST / LAB / MEDIA / MGMT segments.

### Architecture revision — OFFICE on its own NIC

The original plan put every segment on VLAN tags down one trunk. That has
changed for OFFICE specifically:

- **OFFICE gets `nic0`**, its own physical port, its own bridge (`vmbr1`), and
  `172.16.20.0/24`. Physical separation, not a tag — nothing to misconfigure on
  a switch, and no trunk to get wrong.
- **IOT stays a VLAN** on the LAN bridge, tag 30, handed to the MikroTik.
- The MikroTik's own WiFi (`wlan1`) lands in VLAN 30 too, so wireless IoT gets
  the same isolation as wired IoT rather than sitting on TRUSTED via the Nest.

The `nic0` port is free and the Glovary has four; spending one on the segment
that most needs to be un-bridgeable is the right use of it.

### Traffic shaping — Usenet yields (built 2026-12-19)

The line is 150 Mbit/s symmetric (speedtest-tracker: ~143/143 idle, 5 ms).
SABnzbd at 110 connections took the whole line: other traffic got 5–12 Mbit/s
and the household saw the internet as "very slow".

Usenet is matched by **port, not host**. SABnzbd runs as a pod on
`amd-w-minipc` and Flannel SNATs it to the node IP `10.10.0.200`, which it shares
with Jellyfin and the *arr apps. Every provider is on TCP 563, so inbound
traffic from source port 563 is Usenet and nothing else.

Firewall > Shaper on OPNsense:

| Object | Settings |
|---|---|
| Pipe 1 `DL-Pipe` | 115 Mbit/s (~80% of line), WF2Q+ |
| Pipe 2 `UL-Pipe` | 130 Mbit/s, FQ-CoDel, ECN |
| Queue 1 `DL-High` | DL-Pipe, weight 90, CoDel + ECN |
| Queue 2 `DL-Bulk` | DL-Pipe, weight 10, CoDel + ECN |
| Rule 10 | WAN in, TCP, src port 563 → `DL-Bulk` |
| Rule 20 | WAN in, any → `DL-High` |
| Rule 30 | WAN out, any → `UL-Pipe` |

SABnzbd's server connections are part of the fix: **12 / 12 / 6**
(`usenet-farm` / `frugal` / `frugal-bonus`, was 40 / 50 / 20). They live in
`sabnzbd.ini` on its PVC, not in git. With ~110 connections each flow loses too
little to back off, so OPNsense's drops did nothing; 20 connections capped
Usenet at ~60 Mbit/s even on an idle line, and 30 was the balance.

Measured after (counters on rules 10/20, 10 s windows):

| | Usenet | Everything else |
|---|---|---|
| Usenet alone | ~80 Mbit/s | background only |
| Ookla test competing | 66 Mbit/s | 66 Mbit/s |
| Latency under load | — | 9 ms (10 ms idle) |

It shares the line about evenly rather than 90/10. Inbound shaping only drops
packets after they have crossed the ISP link, so it cannot force a busy TCP
sender all the way down; the gain is latency and a fair share, not strict
priority. In practice a speed test still got only 57 Mbit/s against Usenet's 83:
the contention happens at the ISP before OPNsense sees it.

So SABnzbd limits itself on a schedule (Config > Scheduling, in `sabnzbd.ini`):

| Time (EAT) | Speed limit |
|---|---|
| 08:00–22:00 | 28% of `bandwidth_max` 18M ≈ 42 Mbit/s |
| 22:00–08:00 | 100%, full line |

The pod runs on EAT, so the times are local.

Applying it took the internet down once: see
`operational-gotchas.md`, "OPNsense shaper: reload dnctl before ipfw".
Pre-shaper config backup: `/conf/config.xml.pre-shaper-20261219-120803`.

## Stale config — the trap that cost a day

Every component carried leftovers from the previous `192.168.1.x` / `192.168.20.x`
build. **None of them reported an error anywhere visible.** In order of how long
each took to find:

| # | Where | Stale value | Symptom |
|---|---|---|---|
| 1 | OPNsense interfaces | LAN/WAN bound to `vtnet0`/`vtnet1` | deleted virtio NICs; no connectivity |
| 2 | Proxmox VM memory | `14048` MB on a 7.5GB host | 2× overcommit, host swapping |
| 3 | Kea subnets | `192.168.1.0/24`, `192.168.20.0/24` | no subnet matched the LAN; silent |
| 4 | **Kea reservation** | `192.168.1.20` | **fatal — see below** |
| 5 | **Pi-hole upstream** | `192.168.1.1` ×2 | **fatal — see below** |
| 6 | Proxmox `/etc/resolv.conf` | `192.168.100.1` | no package installs; host had no DNS |
| 7 | Kea TRUSTED subnet | NTP server `192.168.1.1` | clients silently failed to sync time |

Number 7 was found only by dumping the generated `kea-dhcp4.conf` over SSH —
it is three scroll-lengths down a modal in the GUI and looks like every other
populated field. This is precisely why `network/backup.sh` renders a flat text
view of every subnet: a dead address in a diff is obvious, in a form it is not.

**The two fatal ones share a shape:** a service that looks healthy, accepts
traffic, logs activity, and answers nothing.

- **Kea:** one reservation outside the new subnet makes Kea **refuse its entire
  config**. `kea-dhcp4` then dies on startup while `kea-ctrl-agent` stays up, so
  the GUI shows the service running. It received every DHCP query and answered
  none.
- **Pi-hole:** upstream pointed at an address that no longer exists. Dashboard
  read *Active* with 3,300 queries logged and 6 clients, while resolving nothing
  — every query forwarded into a void.

### Rules learned

1. **Set Kea's log severity to `Debug` before diagnosing.** At `Warning` the
   `DHCP4_INIT_FAIL` line is invisible. `Debug` shows both the received queries
   and the config failure.
2. **OPNsense 26.x removed ISC DHCP.** The console's "enable DHCP server" prompt
   writes config nothing reads. All DHCP is Kea, configured in the GUI.
3. **A service showing green is not evidence it works.** Test the function, not
   the status indicator — `dig @server` beats any dashboard.
4. **After changing a subnet, audit its reservations.** They are validated
   against the subnet at load time, and one bad entry kills everything.
5. **`iface X` without `auto X`** in `/etc/network/interfaces` is silently
   skipped by `ifreload -a` — no error, no address.
6. **Kea stops itself after a config change and does not come back.** The green
   play button in the GUI means *stopped, click to start*, not *running*. This
   has been mistaken for healthy three times.
7. **Get a shell before you get clever.** Enabling sshd on OPNsense turned
   multi-hour blind console sessions into single commands. Do it first.
8. **Read the generated config, not the form that wrote it.** `config.xml` and
   `kea-dhcp4.conf` state what the device will actually do; a GUI field can be
   scrolled past.

Each new VLAN segment will hit these again. The stale `192.168.20.0/24` "IOT
NETWORK" Kea subnet is now **resolved** — renumbered to `10.30.0.0/24` and
verified live via `DHCP4_CONFIG_COMPLETE ... added IPv4 subnets: 2`.

## Where things actually stand

The three-node cluster described in the [homelab hardware
post](https://eduuh.com/blog/homelab-hardware) no longer exists:

| Machine | Was | Now |
|---|---|---|
| Glovary (`intel-c-firewall`) | Firewall + control plane | **Alive** — Proxmox bare metal, OPNsense as a VM |
| AMD mini PC (`amd-w-minipc`) | Primary worker | **Control plane** at `10.10.0.200` |
| ACEMAGIC (`intel-w-acemagic`) | Storage worker | **Retired** — died 2026-12-02, removed from the cluster 2026-12-12 |
| Dell laptop (i7 8th gen) | Planned addition | Still available, unassigned |

The cluster itself is covered in [cluster-overview.md](cluster-overview.md);
this plan covers the network around it.

DNS mostly survives this. Pi-hole runs on a **Raspberry Pi**, not in the
cluster, so the resolver chain established in `4db656a3` keeps working:

```
clients -> Pi-hole (Raspberry Pi) -> OPNsense Unbound -> roots
```

> ~~Pi-hole conditional-forwards `eduuh.com` to `10.0.0.54`~~ — **resolved.**
> Audited 2026-08-13: Pi-hole has no local DNS records, no CNAMEs, and no
> conditional forwarders. The v6 migration cleared it. `eduuh.com` resolves
> correctly through the chain.

### Historical — topology before the rebuild (traced 2026-08-12)

Kept for reference. This is what the network looked like before OPNsense was put
in the path; Pi-hole has since moved to `10.10.0.105` behind the firewall.

```
client 192.168.86.x
   └─▶ Nest WiFi        192.168.86.1     [NAT 1]
        └─▶ ISP router  192.168.100.1    [NAT 2]   ← Pi-hole lives here (.26)
             └─▶ CGNAT  100.80.0.1       [NAT 3]
                  └─▶ internet
```

Three layers of NAT. Pi-hole is at `192.168.100.26` (admin on `:8080`), sitting
on the **ISP router's** LAN rather than the Nest's — which is why it is
reachable from the Nest subnet but not authoritative for it.

> **You are behind carrier-grade NAT.** `100.80.0.1` falls in `100.64.0.0/10`,
> the CGNAT range. There is no public IP on that link, so **inbound port
> forwarding is impossible** regardless of how OPNsense is configured. This is
> an ISP-side constraint, not something the firewall can solve. See
> [Remote access](#remote-access).

## Goals

1. An **office network** for work — wired only, office devices only, internet
   access but fully segregated.
2. A **home network** for personal devices and WiFi.
3. An **untrusted IoT segment** — internet access only, no lateral movement.
4. DNS and DHCP owned by infrastructure that survives a reboot without
   Kubernetes.
5. An addressing and policy scheme that maps onto VLANs later without rework.
6. Intrusion detection on the traffic that matters.

## Hardware inventory

| Device | Ports | Speed | Role in this plan |
|---|---|---|---|
| Glovary (N150, 8GB DDR5, 1TB NVMe) | 4x Intel i226-V | 2.5GbE | Proxmox host; OPNsense VM does all routing + firewall |
| MikroTik RB750Gr3 hEX | 5x | 1GbE | **VLAN switch** — trunk + 4 access ports |
| Unmanaged switch | 5x | 2.5GbE | TRUSTED fan-out, below MikroTik `ether3` |
| 8-port gigabit switch | 8x | 1GbE | *To buy* — OFFICE fan-out, below `ether2` |
| 2x Google Nest WiFi Pro | — | — | WiFi APs, bridged — one on TRUSTED, one on GUEST |
| Raspberry Pi | 1x | 1GbE | **Pi-hole** — upstream resolver for OPNsense |

### On the MikroTik

The RB750Gr3 hEX is a 5-port gigabit RouterOS device. It has **no WiFi**, and
the "150Mbps" figure in retail listings is wrong.

**It is a fully VLAN-capable managed switch.** The MT7621A switch chip supports
802.1Q bridge VLAN filtering — tagged/untagged per port, PVIDs, trunk ports —
with **hardware offload**, so VLAN switching runs at wire-speed gigabit and the
CPU is not in the path. This is genuine managed-switch capability, not the
partial VLAN support common on cheap smart switches.

That matters because it removes the segment ceiling. Its two possible roles:

- **As a router**, throughput is CPU-bound. The 880MHz CPU handles full firewall
  and queueing in the low hundreds of Mbps.
- **As a VLAN switch** with hardware offload, it forwards at **wire-speed
  gigabit**, CPU uninvolved.

This plan uses it as a switch. That sidesteps the CPU limit, avoids adding
another NAT layer, and keeps all routing policy in exactly one place (OPNsense)
rather than split across two devices with two rule syntaxes.

**What VLAN support does not solve:** it does not create ports. Five physical
ports is five physical ports whether they are tagged or not, so the 8+ office
requirement still needs a downstream switch either way — see [Port
budget](#port-budget).

What it *does* solve is the segment ceiling. Seven segments now ride one trunk
cable, and the downstream switches can stay unmanaged because each access port
delivers its VLAN untagged.

### WiFi: the Nest constraints

Two separate limitations, both load-bearing for this design.

**1. Bridge mode works only with a single unit.** Google's documentation is
explicit: to run a mesh with multiple devices, the primary point cannot be in
bridge mode. Meshing two pucks therefore forces NAT.

That trade-off is worse than it first appears:

| Approach | Result |
|---|---|
| One puck bridged | WiFi clients land on `10.10.0.0/24` directly. Per-client firewall rules, Pi-hole stats, and IDS visibility all work. Single AP coverage. |
| Two pucks meshed (NAT) | Adds a **fourth NAT layer**. Every wireless device appears to OPNsense as a single IP. Per-client rules, Pi-hole per-device stats, and IDS attribution all break. |
| Two pucks bridged, wired backhaul | Two APs, both cabled, each in a separate Google Home "home". Clunky to manage, no coordinated fast-roaming, but preserves client visibility. |

**Meshing in NAT mode would undo much of the point of this plan** — careful
segmentation upstream, with every wireless device hidden behind one address
downstream. Prefer bridged, even at the cost of coverage.

Both pucks need **wired backhaul** to their respective access ports.

**2. No VLAN support.** Nest WiFi Pro has no 802.1Q and no per-SSID VLAN
mapping; bridged, each puck passes untagged traffic onto exactly one segment.

**Consequence: two wireless segments, maximum** — one per puck. This plan spends
them on TRUSTED and GUEST, which means **MEDIA and IOT have no WiFi at all**.
Wireless TVs, Chromecasts, cameras and plugs land on TRUSTED or GUEST rather
than their own tier.

Isolating them properly requires VLAN-capable APs — Ubiquiti, TP-Link Omada, or
MikroTik's own cAP line. Until then, TRUSTED holds untrusted wireless devices
alongside your laptops, and the firewall rules cannot tell them apart.

## What the ISP can see (measured 2026-08-14)

The ONT is ISP-managed — the WAN is literally named `1_TR069_INTERNET_R_VID_10`,
and TR-069 is a remote administration protocol. Assume they can read and
re-provision that box at will. So the question is not whether they have access
to the router; it is what crosses the wire behind it.

Captured on `igc0` rather than reasoned about:

| | Visible to the ISP? |
|---|---|
| Internal IPs (`10.10.0.x`, `10.30.0.x`) | **No** — 0 occurrences in 1783 packets |
| Internal MACs | **No** — one MAC crosses, `a8:b8:e0:09:c5:2e` (OPNsense WAN) |
| Internal hostnames | **No** |
| Device count / identity | **No** |
| That traffic comes from >1 OS family | Yes, to someone deliberately fingerprinting |
| Domains resolved (DNS) | ~~Yes, plainly~~ → **fixed, see below** |
| Sites connected to (TLS SNI) | **Yes, plainly. Not fixed.** |

NAT does its job: they see one device. The leak was never *who* — it was *what*.

### The ONT's own WiFi — off (confirmed 2026-08-14)

Worth checking explicitly, because it is the one thing that would make every
rule in this document irrelevant. The HG8145V6 has its own radios. Anything
joining them sits **in front of** OPNsense — on the `192.168.100.0/24` transit
network, bypassing every segment, rule and resolver here, and directly visible
to the ISP.

Owner confirms it is disabled. Corroborated from the MikroTik's radio: a
2.4GHz scan finds no `0c:4f:9b` beacon (the ONT's OUI), only neighbouring
households and the house's own Nest AP at `90:CA:FA`.

**Caveat: that scan only covers 2.4GHz.** The MikroTik's radio is single-band
and the ONT is dual-band, so 5GHz is unverified from here. If the ONT is ever
re-provisioned over TR-069 — which the ISP can do without telling you — this is
the first thing to re-check, and the check needs a 5GHz-capable scanner.

### Surfshark VPN — an opt-in slice of TRUSTED (built 2026-08-14)

No new VLAN and no new SSID. A range **inside** TRUSTED is policy-routed through
a WireGuard tunnel; everything else goes straight out. You move a device onto
the VPN by changing its IP into that range — statically, or with a DHCP
reservation for things like a TV that you would rather not hand-configure.

```
10.10.0.100–.200   DHCP pool      → ISP directly
10.10.0.208–.223   alias vpn_clients → Surfshark (za-jnb)
```

That beats a separate segment for three reasons: it works on the **Nest APs**,
which cannot tag VLANs at all; reverting your IP *is* the escape hatch, so
failing closed is safe; and there is no extra segment to maintain.

**It is an egress-path choice, not a security boundary.** Hosts in the range sit
on the same layer 2 as the rest of TRUSTED, so casting, printing, Pi-hole and
SSH all still work between them. IOT is a wall; this is a doorway.

| | |
|---|---|
| Tunnel | `wg0`, peer `za-jnb.prod.surfshark.com:51820`, exit `154.47.30.101` |
| Keys | generated **on the firewall** — only the public half was given to Surfshark |
| Address | `10.14.0.2/16`, MTU 1420, MSS clamped to 1380 |
| Interface | `opt2` (SURFSHARK), gateway `SURFSHARK_GW` monitoring `1.1.1.1` |
| DNS | unchanged — `10.10.0.1`, so Pi-hole filtering survives |
| Latency | ~60ms to Johannesburg |

**Rule order on LAN, above the default allow — this is where it goes wrong**

1. pass `vpn_clients` → `(self)`:53 on the **default** route. Policy-routing DNS
   sends it down the tunnel, Unbound answers on the wrong path, resolution dies.
2. pass `vpn_clients` → LAN net, directly — the permeability that makes this useful
3. pass `vpn_clients` → any, `route-to (wg0 10.14.0.1)`
4. **block** `vpn_clients` → any — the kill switch

Rule 4 is the whole design. When the gateway drops, rule 3 stops matching and
without a block the traffic falls through to the default LAN rule and leaves via
the ISP — the leak reopening in silence, which is exactly what this exists to
prevent.

Outbound NAT is **hybrid**, not manual: hybrid keeps every automatic rule and
adds `vpn_clients → (wg0:0)`. Manual would drop the automatic set and break the
whole house.

#### Verified, including the test everyone skips

```
exit IP from 10.10.0.210 : 154.47.30.101   (Johannesburg, ZA — Datacamp)
exit IP from 10.10.0.150 : <home ISP IP>   (ISP, unchanged)
TRUSTED reachable        : yes
DNS via 10.10.0.1        : yes

tunnel forced down:
  exit IP                : (nothing)       ← kill switch held
  fallback to ISP        : none
  TRUSTED reachable      : still yes
```

#### Five things that cost time here

- **`/usr/local/etc/wireguard` must exist.** The GUI creates it on first save;
  writing `config.xml` directly does not, and the failure is an unhandled PHP
  `flock(): Argument #1 must be of type resource, false given` — which says
  nothing about a missing directory.
- **`configctl template reload OPNsense/Wireguard` is required** after editing
  config.xml by hand. `wg syncconf` reads a generated file; without the template
  pass the interface comes up with an address and **no peer**, which looks like
  a handshake failure and is not.
- **Gateways moved to `//OPNsense/Gateways`.** A `gateway_item` written to the
  legacy top-level `<gateways>` is silently ignored — no error, no dpinger, no
  gateway. Nothing tells you; it simply never appears.
- **`ipaddr=none` on the tunnel interface prevents a gateway existing.** OPNsense
  treats the interface as unconfigured and refuses to build one. Declare the
  tunnel address statically instead; WireGuard has already set the same address,
  so this agrees with reality.
- **MSS clamping is not optional.** Without it the TCP handshake succeeds and TLS
  hangs forever on the first full-size record. Ping works, `nc` works, every
  browser stalls — the classic PMTU black hole, and it reads like a broken tunnel
  rather than a broken MTU.

#### The gateway monitor needs its own route — or the kill switch is decoration

`disableroutes=1` is what stops OPNsense installing a default route through the
tunnel. It also means **no route to the monitor target exists**, so dpinger
binds to `10.14.0.2` and its packets follow the *default* route out the ISP.
The gateway reads `Offline, 100% loss` while the tunnel is perfectly healthy —
handshaking, moving hundreds of megabytes.

That is worse than a cosmetic bug. The kill switch fires on gateway state, so a
monitor stuck Offline means policy routing is dropped and traffic quietly takes
the ISP path — the exact leak the segment exists to prevent.

Fix is a host route for the monitor target via the tunnel gateway:

```
staticroutes: 1.1.1.1/32 -> SURFSHARK_GW
```

`route add -net 1.1.1.1/32 10.14.0.1` proves it in one line: 100% loss becomes
66ms. Without the route, the monitor is measuring the wrong path entirely.

#### Status: built, currently carrying nothing (checked 2026-12-01)

`vpn_clients` is the range `10.10.0.208/28` again, and **no device sits in
it**. It used to hold one host, `10.10.0.50` (the Google TV), as a `/32` -
the MacBook once ended up back on the tunnel by renewing into a reservation
that happened to fall inside a `/28`, which is worth remembering before
handing out addresses in that range.

The Google TV has since moved to the **IoT VLAN** (VLAN 30, `10.30.0.0/24`,
leases `10.30.0.32` "tv" / `10.30.0.36` "googletv"). IoT cannot reach
TRUSTED, so the Jellyfin app on the TV reaches `jellyfin.eduuh.com` through
**Tailscale** (OPNsense advertises `10.10.0.0/24`), signed in as the
non-admin `tv` user. A narrower option, not built: allow IoT -> the ingress
`10.10.0.54:443` only.

Everything else on TRUSTED goes straight out. Adding an address to the alias
turns the tunnel on for that host and nothing else changes.

Cluster pods do not use this range: they leave through the node IP.

That is not because the design failed — it is because the tunnel costs too much
here to run by default:

```
                download      upload
direct (wired)   593 Mbps    64 Mbps
via Surfshark     13-47       0.68
```

Upload takes the worst of it, roughly a 90x penalty, and upload is what makes a
connection feel broken — page loads, calls, anything that sends. Tried
Johannesburg (60ms), Dubai (184ms), Lagos and London; all similar. It is the
tunnel and the hop, not the config.

> **A warning about diagnosing this.** The first measurement blamed the VPN for
> everything, and two separate things were actually wrong. A `grep -rn` left
> over from an earlier SSH command that had *timed out on the client* was still
> running on the firewall, pinning one of four cores at 100% for ten hours —
> `top` showed "75% idle" because it averages across cores, and only `vmstat -P`
> exposed it. Then, with the VPN removed entirely, this laptop was still slow:
> it sits on 2.4GHz channel 6 at **-74 dBm, MCS 0, 8 Mbps link rate**, while the
> wired host on the same internet gets 593 Mbps.
>
> Three causes, one symptom. Measure each path separately before blaming the
> most recent change.

#### What this does and does not hide

Inside the range, DNS *and* SNI are both hidden from the ISP — the queries go to
`10.10.0.1` and leave through the tunnel. Outside the range, SNI still leaks, as
before. So the honest summary is: the leak is now a choice per device, rather
than a property of the house.

### DNS leak — closed

Unbound was resolving recursively, which means cleartext UDP 53 straight to
root and authoritative servers. Pi-hole did not help: it forwards to Unbound,
and Unbound went out in the clear. A 25-second capture read back
`grindr.com`, `alcoholics-anonymous.org`, `betting.co.ke`, `healthline.com`
and `monster.com` off the wire.

Now forwarded over **DNS-over-TLS to Quad9** (`9.9.9.9` and `149.112.112.112`,
port 853, certificate verified against `dns.quad9.net`). Generated into
`/var/unbound/etc/dot.conf` — note it is an *include*, not `unbound.conf`, which
is where to look when verifying.

**`forward_first=0` is deliberate.** If TLS fails, resolution fails. It does not
fall back to cleartext recursion, because a fallback would silently reinstate
the exact leak this closes. Two upstreams cover the availability risk.

Verified after the change:

```
packets on port 53 leaving WAN:  0
DoT packets to 9.9.9.9:853:      97
readable domain strings:          0
```

> A first pass at that check reported 6 "leaked" hits for `nhs`. They were
> three-character matches against random bytes inside the encrypted payload —
> `.NHsR....0`, `*@.nhSt2`. Case-sensitive matching on full domain strings
> returns zero. Grep loose enough to match noise will always find some.

**The trade is real and worth stating: Quad9 now sees the queries instead of
the ISP.** That is a Swiss non-profit with no query logging, versus a company
that can correlate DNS with your billing identity and physical address. Better,
not private.

### SNI leak — still open

TLS SNI carries the hostname in cleartext in the ClientHello, before encryption
starts. DoT does nothing for it. Re-tested after the DNS fix:

```
STILL VISIBLE: www.grindr.com
STILL VISIBLE: www.plannedparenthood.org
```

Worse, SNI leaks *independently* of DNS — those two showed up in the original
capture with no matching DNS query, because the answers were already cached.
Fixing DNS alone would never have hidden them.

Nothing on the firewall fixes this. ECH needs support at both ends and is not
broadly available. **The only thing that closes it is a tunnel**, which is what
the VPN section below is for. Until that exists, treat the browsing history of
this network as visible to the ISP.

## Segmentation approach — trust tiers over VLANs

Segments are organised by **how much the devices on them are trusted**, not by
what they do. The advantage is that the firewall policy falls out of the tier
rather than being argued case by case: traffic flows *down* the trust gradient
freely and *up* it only by explicit exception.

| Tier | VLAN | Segment | Subnet | What lives here |
|---|---|---|---|---|
| **T0** | 99 | **MGMT** | `10.99.0.0/24` | Proxmox GUI, OPNsense GUI, MikroTik, switch management |
| **T1** | 10 | **TRUSTED** | `10.10.0.0/24` | Your laptops, phones, personal devices |
| **T2** | 20 | **OFFICE** | `10.20.0.0/24` | Work devices — isolated in *both* directions |
| **T3** | 40 | **LAB** | `10.40.0.0/24` | Proxmox guests, self-hosted services |
| **T4** | 60 | **MEDIA** | `10.60.0.0/24` | TVs, consoles, Chromecast |
| **T5** | 30 | **IOT** | `10.30.0.0/24` | Cameras, plugs, sensors |
| **T6** | 50 | **GUEST** | `10.50.0.0/24` | Visitors |

OFFICE sits outside the gradient deliberately. It is not "more or less trusted"
than home — it is a **separate domain** that neither initiates into the house nor
accepts connections from it.

### Inter-segment policy

Read as *row initiates to column*. Return traffic is permitted by state tracking,
so a `✓` implies replies flow back without a matching entry in the reverse cell.

| ↓ from / to → | MGMT | TRUSTED | OFFICE | LAB | MEDIA | IOT | GUEST | Internet |
|---|---|---|---|---|---|---|---|---|
| **MGMT** | — | ✓ | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ |
| **TRUSTED** | ▲ | — | ✗ | ✓ | ✓ | ✓ | ✗ | ✓ |
| **OFFICE** | ✗ | ✗ | — | ✗ | ✗ | ✗ | ✗ | ✓ |
| **LAB** | ✗ | ✗ | ✗ | — | ✗ | ✗ | ✗ | ✓ |
| **MEDIA** | ✗ | ✗ | ✗ | ✗ | — | ✗ | ✗ | ✓ |
| **IOT** | ✗ | ✗ | ✗ | ✗ | ✗ | — | ✗ | ✓ |
| **GUEST** | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | — | ✓ |

**▲ TRUSTED → MGMT is the one exception**, and it must be narrow: a single named
admin host by static IP, not the whole subnet. Everything else above the
diagonal is denied, which is the entire point of the tiering — **nothing
initiates upward**.

Note the bottom four rows are identical: LAB, MEDIA, IOT and GUEST all get
internet and nothing else. They differ only in what may reach *them* from above.

### DNS — two possible models

> **As built, TRUSTED uses the classic model:** clients point directly at
> Pi-hole (`10.10.0.105`), which forwards to Unbound. That preserves per-client
> attribution in the Pi-hole dashboard, which is worth having on the segment you
> actually watch.

For the remaining six segments there is a choice, and it is worth making
deliberately rather than by default:

**Classic — clients → Pi-hole → Unbound.** Per-client visibility in Pi-hole.
Costs one cross-segment DNS rule per segment (six more rules), and every segment
then depends on the Pi being up.

**Gateway-only — clients → their own gateway → Pi-hole.** Every segment resolves
against `10.X.0.1`, so **no segment crosses a boundary for DNS** and the policy
matrix needs no DNS exceptions at all. Pi-hole sees all queries as coming from
OPNsense, losing per-client attribution.

**Recommendation: classic for TRUSTED, gateway-only for the rest.** You get
visibility where you care about it and avoid punching six holes through the
isolation rules for segments you are deliberately not trusting. IOT and GUEST
especially should never have a direct path to a host on TRUSTED.

### Physical mapping

> **Interface naming.** The Glovary's ports are renamed `nic0`–`nic3` on the
> Proxmox host (not the default `enp*`). Inside OPNsense the same cards appear
> as `igc0`–`igc3`, and **the numbering does not correspond** — OPNsense sees
> only the NICs passed through to it, numbered in its own order. Always work
> from the **PCI address**, which is stable in both.

| Host name | PCI | Role | Owner |
|---|---|---|---|
| `nic0` | `0000:01:00.0` | Proxmox 2nd mgmt — `10.10.0.2` configured, **awaiting cable** | Host |
| `nic1` | `0000:02:00.0` | **OPNsense WAN** | VM — PCI passthrough |
| `nic2` | `0000:03:00.0` | **OPNsense LAN / future trunk** | VM — PCI passthrough |
| `nic3` | `0000:04:00.0` | **Proxmox management** `192.168.100.20` | Host — static, ISP subnet |

> **Releasing a passed-through NIC needs a manual rebind.** After
> `qm set 100 --delete hostpciN`, the card stays bound to `vfio-pci` and the host
> cannot see it. Rebind it:
> ```
> echo 0000:01:00.0 > /sys/bus/pci/drivers/vfio-pci/unbind
> echo 0000:01:00.0 > /sys/bus/pci/drivers/igc/bind
> ```
> Cabling `nic0` puts Proxmox on the LAN at `10.10.0.2` with no downtime — it
> keeps `nic3` and the default route until you retire the ISP-router path.

> **Why management is on `nic3` rather than `nic0`:** `nic3` was the only cabled
> port when this was built. Moving management to a different NIC would have
> required a lockout window with no recovery path but the physical console.
> Which socket holds which role is arbitrary; keeping the working one working is
> not.

Each NIC sits in its **own IOMMU group** (12–15), so they pass through
individually with no ACS override needed.

```
                    ┌──────────────────────────────────────────┐
  ISP router ───────┤ nic3  PROXMOX MGMT  192.168.100.20       │
                    │       (host only — no VM can claim it)   │
                    │                                          │
                    │   Glovary — Proxmox (bare metal)          │
                    │   └── OPNsense VM (routing/firewall)      │
                    │                                          │
  ISP router ───────┤ nic1  WAN            → passthrough       │
                    ├──────────────────────────────────────────┤
  ┌─────────────────┤ nic2  TRUNK          → passthrough       │
  │                 │       tagged 10,20,30,50,60,99           │
  │                 ├──────────────────────────────────────────┤
  │                 │ nic0  spare                              │
  │                 └──────────────────────────────────────────┘
  │
  └──▶ MikroTik RB750Gr3  (802.1Q, hardware offload)
        ├── ether1  trunk uplink       tagged 10,20,30,50,60,99
        ├── ether2  PVID 20  OFFICE  ──▶ 8-port switch ──▶ 7 devices
        ├── ether3  PVID 10  TRUSTED ──▶ 2.5GbE switch ──▶ Nest AP#1
        ├── ether4  PVID 30  IOT     ──▶ wired IoT
        └── ether5  PVID 50  GUEST   ──▶ Nest AP#2

  LAB   (VLAN 40) — virtual only, a tagged Proxmox bridge. No physical port.
  MGMT  (VLAN 99) — tagged on the trunk; the MikroTik's own address lives here.
```

Both `nic3` and `nic1` cable to the **ISP router**. That costs two ports there
and is deliberate — see below.

### Proxmox management replaces the out-of-band port

An earlier draft gave OPNsense a dedicated recovery interface on
`10.98.0.0/24`. That is dropped. **Proxmox management on `nic3`, upstream of
OPNsense on the ISP subnet, does the same job better.**

The failure this protects against: enabling VLAN filtering with one wrong PVID
takes out the firewall GUI and the switch simultaneously, with no way back.

- A dedicated OOB port on OPNsense only helps if **OPNsense is still running**.
- Proxmox management helps even when OPNsense is **broken, mid-reinstall, or
  refusing to boot** — you reach the hypervisor and open the VM's console
  through noVNC.

Two rules make this hold, and both were learned the hard way:

1. **`nic3` holds its IP directly — no bridge, no VM.** A bridged management NIC
   can be claimed by a guest; a passed-through one is gone entirely. Either way
   you are locked out the moment the VM starts.
2. **The address is static, never DHCP from a guest.** A hypervisor that gets
   its address from a VM it hosts cannot be reached when that VM is down —
   which is exactly when you need it.

> **Watch for a missing `auto` line.** `iface nic3 inet static` without
> `auto nic3` above it is silently skipped by `ifreload -a` — no error, no
> address, and the host quietly falls back to DHCP. This cost an afternoon.

**LAB needs no cable.** Its members are Proxmox guests on an internal bridge
tagged VLAN 40, which is why seven segments fit on five switch ports.

### What does not fit

Two constraints bite, and both were foreseeable:

**1. WiFi can serve only two segments.** The Nest APs cannot tag VLANs, so each
puck carries exactly one untagged VLAN. With two pucks you get two wireless
segments — the plan above spends them on **TRUSTED** and **GUEST**.

The consequences are unavoidable without different APs:

- **MEDIA and IOT have no WiFi.** Wireless TVs, Chromecasts, cameras and plugs
  land on TRUSTED or GUEST instead of their own tier.
- **No mesh or roaming.** The two pucks are now on different segments entirely,
  so they cannot mesh and clients will not roam between them.

**2. MEDIA has no port either.** All five MikroTik ports are committed. Wired
media devices would need `igc3`, or a sixth port.

So of the seven segments, **MEDIA is currently notional** — defined in the
policy, deliverable only for wired devices via `igc3`, and not reachable over
WiFi at all. It is included because the addressing and rules should exist before
the hardware does, not because it works on day one.

> This is the third time the Nest limitation has decided a design outcome. A pair
> of VLAN-capable APs would deliver MEDIA, IOT and GUEST over WiFi properly and
> restore roaming. **It is now the single highest-value purchase in this plan** —
> ahead of the 8-port switch and ahead of the RAM.

### Complexity warning

Seven segments is a large step up from three. The rule count grows roughly with
the square of the segment count, and every new segment is another chance to
strand a device with a rule that looks right.

**Build them in stages, not at once** — see [Implementation
order](#implementation-order). MGMT, TRUSTED and OFFICE first; LAB, IOT, GUEST
and MEDIA once those are proven.

## Addressing

Third octet matches the VLAN ID throughout.

| Segment | VLAN | Carried on | Subnet | Gateway |
|---|---|---|---|---|
| WAN | — | `nic1` (passthrough) | DHCP from ISP | — |
| TRUSTED | 10 | trunk `nic2` | `10.10.0.0/24` | `10.10.0.1` |
| OFFICE | 20 | trunk `nic2` | `10.20.0.0/24` | `10.20.0.1` |
| IOT | 30 | trunk `nic2` | `10.30.0.0/24` | `10.30.0.1` |
| LAB | 40 | Proxmox bridge | `10.40.0.0/24` | `10.40.0.1` |
| GUEST | 50 | trunk `nic2` | `10.50.0.0/24` | `10.50.0.1` |
| MEDIA | 60 | trunk `nic2` | `10.60.0.0/24` | `10.60.0.1` |
| MGMT | 99 | trunk `nic2` tagged | `10.99.0.0/24` | `10.99.0.1` |

The old flat `10.0.0.0/24` is retired; the cluster moved to `10.10.0.0/24`.

### Host allocations

A consistent convention across every segment — `.1` gateway, `.2`–`.9`
infrastructure, `.10`–`.99` static, `.100`+ DHCP:

| Address | Use |
|---|---|
| `10.X.0.1` | OPNsense gateway for that segment |
| `10.X.0.2` – `10.X.0.9` | Infrastructure on that segment |
| `10.X.0.10` – `10.X.0.99` | Static reservations |
| `10.X.0.100` – `10.X.0.200` | DHCP pool |

Specific assignments worth pinning:

| Address | Device |
|---|---|
| `10.99.0.1` | OPNsense (MGMT gateway + GUI) |
| `10.99.0.2` | Proxmox host GUI |
| `10.99.0.3` | MikroTik management |
| `192.168.100.20` | Proxmox management (upstream, ISP subnet) |
| `10.10.0.2` | Pi-hole — the physical Raspberry Pi |
| `10.10.0.10` | Admin workstation — the only host allowed into MGMT |

Pi-hole sits on **TRUSTED, not LAB**, because LAB is a virtual-only segment with
no physical port and Pi-hole runs on real hardware. Since DNS is gateway-only,
nothing but OPNsense ever talks to it, so its placement costs nothing.

Moving Pi-hole into a Proxmox LXC would put it on LAB properly and free both the
Pi and a switch port — see [Optional: move Pi-hole into an
LXC](#optional-move-pi-hole-into-an-lxc). Not a day-one task.

## Office network

The requirement: **wired only, office devices only, internet-only isolation.**
No path to home devices, IoT, or the Proxmox/OPNsense management interfaces —
and nothing from the house can initiate into the office.

### Firewall rules (OPNsense, OFFICE interface, in order)

Rules are evaluated top-down, first match wins. Order is load-bearing here —
the block must sit above the allow.

| # | Action | Source | Destination | Port | Purpose |
|---|---|---|---|---|---|
| 1 | Allow | OFFICE net | `10.20.0.1` | 53 (TCP/UDP) | DNS to the gateway |
| 2 | Allow | OFFICE net | `10.20.0.1` | 67-68 | DHCP |
| 3 | **Block** | OFFICE net | `This Firewall` | any | No access to OPNsense GUI/SSH |
| 4 | **Block** | OFFICE net | alias `RFC1918` | any | **The isolation rule** |
| 5 | Allow | OFFICE net | any | any | Internet |

Define the alias once and reuse it on every segment:

```
RFC1918 = 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
```

Rules 1 and 2 must precede rule 3, or the office loses DNS and DHCP along with
GUI access. Rule 4 must precede rule 5, or "allow any" leaks into the other
segments.

No rule is needed on the HOME or IOT interfaces to block traffic *into* the
office — OPNsense is default-deny inbound per interface, so unsolicited traffic
toward `10.20.0.0/24` is dropped unless something explicitly permits it.

### MikroTik configuration — the IoT access layer (built 2026-08-13)

RB2011UiAS-2HnD, RouterOS 6.49.20. It is **not** a general-purpose trunk. It is
the IoT access layer and nothing else: all ten ethernet ports and the radio land
in VLAN 30, and the only other traffic it carries is its own management, on the
untagged native VLAN of the uplink.

The whole device being one segment makes the config short and the failure modes
few. A port miswired here drops a device into IoT — the segment that already
assumes hostility — rather than into TRUSTED.

**Cabling as built:** `ether5` → the 2.5GbE unmanaged switch → Glovary `nic2`.
That single uplink carries VLAN 30 tagged and management untagged.

The as-built config is captured verbatim in
[`network/plain/mikrotik.rsc`](../network/plain/mikrotik.rsc). What follows is
the same thing with the reasoning attached.

RouterOS ships with a default config that fights this — DHCP server, NAT and a
firewall out of the box. Reset without it first:

```
/system reset-configuration no-defaults=yes skip-backup=yes
```

**Order matters.** Build the whole VLAN table with `vlan-filtering=no`, and only
then switch filtering on. Enabling it before the table is populated cuts your own
management session — which is exactly what happened here on the first attempt.

```
# 0. SAFETY NET — arm this BEFORE touching vlan-filtering, and remove it the
#    moment you have confirmed you are still connected. It fires repeatedly.
/system scheduler
add name=undo-vlan interval=3m policy=read,write,policy,test \
    on-event="/interface bridge set bridge1 vlan-filtering=no"

# 1. Bridge, filtering OFF for now.
#    pvid=10 is the setting that decides whether you keep management. See below.
/interface bridge
add name=bridge1 vlan-filtering=no protocol-mode=none pvid=10

# 2. Ports.
#    ether5 is the uplink: VLAN 30 tagged for IoT, untagged VLAN 10 for this
#    device's own management. Everything else is an IoT access port, and
#    horizon=1 is what stops IoT devices from talking to each other.
/interface bridge port
add bridge=bridge1 interface=ether5 hw=yes pvid=10 ingress-filtering=yes frame-types=admit-all
:foreach n in={"ether1";"ether2";"ether3";"ether4";"ether6";"ether7";"ether8";"ether9";"ether10"} \
  do={/interface bridge port add bridge=bridge1 interface=$n hw=yes pvid=30 horizon=1}
add bridge=bridge1 interface=wlan1 pvid=30 horizon=1

# 3. VLAN table. Do NOT add bridge1 to VLAN 30 — see below.
/interface bridge vlan
add bridge=bridge1 vlan-ids=10 untagged=ether5,bridge1
add bridge=bridge1 vlan-ids=30 tagged=ether5 \
    untagged=ether1,ether2,ether3,ether4,ether6,ether7,ether8,ether9,ether10,wlan1

# 4. Management address on the native VLAN, reachable from TRUSTED only
/ip address add address=10.10.0.3/24 interface=bridge1
/ip route add gateway=10.10.0.1

# 5. WiFi — IoT SSID, WPA2, clients cannot see each other
/interface wireless security-profiles
set [ find default=yes ] mode=dynamic-keys authentication-types=wpa2-psk \
    unicast-ciphers=aes-ccm group-ciphers=aes-ccm \
    wpa2-pre-shared-key="<generated, stored in secrets/mikrotik-full.rsc>"
/interface wireless
set [ find default-name=wlan1 ] disabled=no mode=ap-bridge ssid="iot" \
    band=2ghz-b/g/n channel-width=20mhz frequency=auto \
    default-forwarding=no country=kenya installation=indoor

# 6. Lock down services
/ip service set [find name=ssh]    address=10.10.0.0/24
/ip service set [find name=winbox] address=10.10.0.0/24
/ip service set [find name=www]    address=10.10.0.0/24
# telnet, ftp, api, api-ssl, www-ssl were already disabled

# 7. Only now
/interface bridge set bridge1 vlan-filtering=yes

# 8. Confirm you are still connected, THEN
/system scheduler remove [find name=undo-vlan]
```

#### The two things that caused the lockout

The first attempt at step 7 killed management instantly. Both causes are
invisible until you hit them:

- **`/interface bridge set bridge1 pvid=10` is mandatory, and the property is
  hidden until `vlan-filtering=yes`.** Adding `bridge1` to VLAN 10's `untagged=`
  list only fixes *ingress*. Frames the router's own CPU originates get tagged
  with the bridge's PVID, which defaults to 1 — and VLAN 1 is not in the table,
  so every reply is dropped. Worse, `print detail`, `export` and
  `get bridge1 pvid` all show nothing while filtering is off, so it reads as if
  the property does not exist. It does. Set it blind, then confirm after step 7.
- **Do not put `bridge1` in VLAN 30's `tagged=` list.** It was added
  temporarily to test the trunk from the router itself; that alone is enough to
  break CPU egress on VLAN 10. Test the trunk the way described below instead.

#### VLAN hopping — the default that undoes the whole design

RouterOS 6 ships bridge ports with **`ingress-filtering=no`** and
**`frame-types=admit-all`**. Left alone, that hands an IoT device a way out of
its own segment: it sends a frame *tagged VLAN 10*, the bridge accepts the tag
because nothing checks whether the ingress port belongs to that VLAN, and the
frame lands in the management VLAN on TRUSTED. Every firewall rule on OPNsense
is bypassed, because the traffic never reaches a router.

A PVID is what a port does with *untagged* frames. On its own it says nothing
about tagged ones. Both settings are needed:

```
# Access ports: an IoT device speaks untagged. A tagged frame from one is an
# escape attempt, so refuse it outright rather than trusting the tag.
/interface bridge port
set [find interface=ether1] frame-types=admit-only-untagged-and-priority-tagged \
    ingress-filtering=yes
# ...same for ether2-4, ether6-10, wlan1, sfp1

# Trunk: legitimately carries untagged VLAN 10 and tagged VLAN 30, so it stays
# admit-all — but ingress-filtering still confines it to VLANs it belongs to.
set [find interface=ether5] frame-types=admit-all ingress-filtering=yes
```

**`sfp1` was the other gap.** It was the one interface not in the bridge at all
— an unmanaged orphan rather than a leak, but a port whose behaviour nobody had
decided. It is now an IoT access port like the rest, so anything ever plugged
into it lands in the segment that assumes hostility.

The rule: **every port gets a decision.** A port with no VLAN assignment is not
neutral, it is undefined, and undefined is where surprises live.

#### Other things that bite

- **`horizon=1` is the device-to-device isolation** — a bridge-port property,
  not a firewall rule. Same-subnet frames never reach OPNsense, so nothing on
  the firewall can stop them. This is the only thing that can.
- **`default-forwarding=no` is the wireless equivalent.** `horizon` covers the
  `wlan1` bridge port; `default-forwarding` covers clients associated to the
  *same* radio, whose traffic never leaves the AP.
- **`horizon=` silently disables hardware offload** on the ports that carry it —
  the `H` flag disappears from `/interface bridge port print`. Fine for IoT on a
  600MHz MIPS; not fine if you ever reuse this box as a real trunk.
- **`cpu-load` on the RB2011 lies.** It reported 89–100% while
  `/tool profile` showed ~12%. The LCD process inflates it. Profile before
  concluding the box is saturated.
- **RouterOS 6 rejects ed25519 SSH keys** — `/user ssh-keys` is RSA/DSA only,
  and modern OpenSSH needs `HostKeyAlgorithms=+ssh-rsa` to talk to it at all.
  Hence the dedicated `~/.ssh/id_rsa_mikrotik` in `hosts.env`.
- **In RouterOS 6 a bare `/export` prints secrets in clear.** `hide-sensitive`
  is opt-in; v7 flipped the default. Get it backwards and the WiFi PSK lands in
  a plaintext file in git. `backup.sh` uses `hide-sensitive` for `plain/` and the
  bare export for the SOPS-encrypted copy.

No DHCP server, no NAT, no firewall rules on the MikroTik — OPNsense owns all of
that. The MikroTik only tags, isolates and forwards.

#### Verifying the trunk

The open question was whether 802.1Q frames survive the *unmanaged* 2.5GbE
switch between the Glovary and `ether5`. Cheap switches sometimes drop or mangle
tagged frames. Proof without touching the config — generate VLAN 30 traffic from
the Proxmox host and read the MikroTik's learning table:

```
/interface bridge host print where !local
```

```
 8   D   A8:B8:E0:09:C5:2F   30 ether5           bridge1   1s
```

A MAC learned on **VID 30 via ether5** is the trunk working end to end.

> **The MikroTik's own management sits on TRUSTED (`10.10.0.3`).** That is a
> deliberate asymmetry: the switch is infrastructure, not an IoT device. Its
> management must not be reachable from the segment it polices, which is what
> the native VLAN achieves — IoT ports are PVID 30 and the VLAN table gives them
> no path to VLAN 10.

#### Still unproven

Trunk, management, radio and VLAN table are all verified. **The access ports are
not** — nothing is plugged into `ether1`–`ether4` or `ether6`–`ether10` yet, so
`horizon=1` and PVID 30 are configured but untested. Plug two IoT devices into
different ports and confirm: both get `10.30.0.x`, both reach the internet, and
neither can ping the other.

### Port budget

VLANs change the arithmetic. Because each MikroTik access port carries a whole
segment, the downstream switches no longer need to be managed — they just
inherit whatever VLAN their uplink port is set to.

**MikroTik — all five ports committed:**

| Port | VLAN | Feeds |
|---|---|---|
| `ether1` | trunk | Glovary `igc1` |
| `ether2` | 20 OFFICE | 8-port switch → 7 office devices |
| `ether3` | 10 TRUSTED | 2.5GbE switch → Nest AP#1, Pi-hole, wired devices |
| `ether4` | 30 IOT | wired IoT |
| `ether5` | 50 GUEST | Nest AP#2 |

**TRUSTED — 2.5GbE 5-port switch, hanging off `ether3`:**

| Port | Device |
|---|---|
| 1 | Uplink to MikroTik `ether3` |
| 2 | Nest AP #1 (bridged) |
| 3 | Raspberry Pi — Pi-hole `10.10.0.2` |
| 4–5 | Wired trusted devices |

Two spare ports here, because the second Nest AP has moved to GUEST on `ether5`.
That is a genuine improvement over the previous layout, where this switch was
exactly full.

**OFFICE — still needs the 8-port switch:**

`ether2` gives the office one port. Everything beyond the first device hangs off
a downstream switch, so the **8-port gigabit switch (~3,000–5,000 KSH) is still
required** for the 8+ port target:

```
MikroTik ether2  (untagged VLAN 20)
   └─▶ 8-port switch ──▶ 7 office devices
```

An unmanaged switch is fine here — it receives untagged VLAN 20 frames and has
no idea VLANs exist. Adding a second one downstream extends the office further
whenever needed.

**Note the 1GbE ceiling.** Everything now traverses the gigabit MikroTik,
including TRUSTED. The 2.5GbE switch still runs at 2.5GbE *between its own
ports*, so local transfers between two devices plugged into it stay fast — but
anything crossing to another segment or the internet is capped at 1Gbps. Given
the ISP link sits well under that, this only matters for large local transfers
that leave the switch.

## IoT network (untrusted)

**Posture: assume every device on this segment is already compromised.** IoT
gear ships with vendor firmware that is rarely updated, often never patched, and
routinely phones home to hosts you did not choose. The segment exists so that
when one of them is owned, the blast radius stops there.

### Firewall rules (OPNsense, IOT interface, in order)

| # | Action | Source | Destination | Port | Purpose |
|---|---|---|---|---|---|
| 1 | Allow | IOT net | `10.30.0.1` | 53 (TCP/UDP) | DNS to its own gateway |
| 2 | Allow | IOT net | `10.30.0.1` | 67-68 | DHCP |
| 3 | **Block** | IOT net | `This Firewall` | any | No GUI/SSH access |
| 4 | **Block** | IOT net | alias `RFC1918` | any | **No lateral movement** |
| 5 | **Block** | IOT net | any | 853 | Kill DNS-over-TLS |
| 6 | Allow | IOT net | any | any | Internet |

Rules 1 and 2 must precede rule 3 — `10.30.0.1` *is* "This Firewall", so
blocking it first would take DNS and DHCP with it.

TRUSTED is allowed to initiate *into* IOT so you can control the devices; IOT
can never initiate anywhere. OPNsense is default-deny inbound per interface, so
no explicit block is needed in the other direction.

### Force DNS through the gateway

Many IoT devices ignore DHCP and hardcode `8.8.8.8`, which defeats both
filtering and visibility. Two measures:

- **NAT port 53 redirect** on the IOT interface — rewrite any outbound DNS to
  `10.30.0.1` regardless of what the device asked for. OPNsense then forwards to
  Pi-hole, so filtering still applies.
- **Block port 853** (DoT) as above. DNS-over-HTTPS is harder since it rides
  443; Pi-hole's blocklists cover the common DoH endpoints, which is adequate
  for consumer gear.

Apply the same redirect on GUEST and MEDIA. Any segment you do not trust to
respect DHCP should have its DNS forcibly reclaimed.

### The mDNS trap

**This is what usually breaks IoT segmentation.** Discovery protocols — mDNS,
SSDP, Bonjour — are link-local multicast and **do not cross subnets**. The
moment IoT moves to its own segment, Chromecasts stop appearing, smart speakers
vanish from apps, and printers become invisible from TRUSTED.

Rule 3 is not the cause and loosening it will not help. The fix is a **repeater**:
enable the **Avahi** plugin on OPNsense (`os-mdns-repeater`) to relay mDNS
between TRUSTED and IOT.

Be aware of the trade-off: a repeater deliberately punches a hole in the
isolation for discovery traffic. It reflects service advertisements across
segments, so an attacker on IOT can enumerate advertised services on TRUSTED. That
is a much smaller hole than full L3 reachability, but it is not zero.

### Where IDS earns its keep

Point Suricata at this interface once WAN is tuned. **Outbound detection on IoT
is the highest-value IDS placement on the whole network** — a compromised camera
beaconing to a known C2 host is precisely the signal Suricata is good at, and
precisely why this segment exists.

### The honest gap: most IoT is WiFi

The Nest APs cannot tag VLANs, so **this segment covers wired IoT only**. WiFi
smart-home devices land on HOME, on the trusted segment, with the laptops and
the Pi-hole.

That is the single largest gap between "treat IoT as unsafe" and what this
hardware delivers. The wired rules above are correct and worth building, but
they protect against a minority of the devices. **Genuinely isolating IoT
requires VLAN-capable APs** — Ubiquiti, TP-Link Omada, or MikroTik cAP. Until
then, HOME must be treated as holding untrusted devices too, which is exactly
the flat-network problem the segmentation was meant to solve.

If IoT isolation is a real goal rather than a nice-to-have, replacing the APs
matters more than any other purchase in this plan.

## DNS

Pi-hole runs on the Raspberry Pi and stays, but the **chain direction reverses**
under the seven-segment design:

```
before:  clients -> Pi-hole -> OPNsense Unbound -> roots
after:   clients -> OPNsense Unbound (10.X.0.1) -> Pi-hole (10.10.0.2) -> roots
```

Clients now talk only to their own gateway. OPNsense forwards to Pi-hole for
filtering, and Pi-hole resolves upward. This is what removes DNS from the
inter-segment policy entirely — no segment needs a rule to cross to the Pi.

> **Reconfigure Pi-hole's upstream accordingly.** It currently forwards to
> OPNsense Unbound. Leaving that in place once OPNsense forwards *to Pi-hole*
> creates a **resolution loop** — queries bounce between the two until they time
> out. Point Pi-hole at either its own recursive resolver (Unbound installed on
> the Pi) or an external resolver, but **not back at OPNsense**.

The trade-off is per-client attribution: Pi-hole sees every query as coming from
OPNsense. At three segments that was not worth paying; at seven, removing seven
cross-segment DNS exceptions is worth more than the dashboard detail.

Three changes are needed.

**1. Remove the dangling `eduuh.com` conditional forward.** Pi-hole forwards
that zone to `10.0.0.54` (`coredns-external`), which no longer exists. Left in
place, `eduuh.com` lookups hang on a dead forwarder until they time out — which
is worse than an immediate NXDOMAIN, because it stalls page loads rather than
failing them. Delete the entry and let `eduuh.com` resolve publicly.

**2. Re-address the Pi** from its current `192.168.100.26` (on the ISP router's
LAN) to `10.10.0.2` on TRUSTED, behind OPNsense.

> **Set listening behaviour to "Allow all origins".** Pi-hole defaults to
> `DNSMASQ_LISTENING=local`, answering only queries from its own subnet.
> Verified today: its admin UI responds on `:8080`, but a DNS query from a
> different subnet **times out** rather than being refused. OPNsense will be
> querying it from the gateway address, so under the default it would silently
> refuse to answer and every segment would lose DNS at once. Access control is
> the firewall's job here, not Pi-hole's subnet check.

**3. Hand out a fallback resolver.** DHCP on every segment offers the segment
gateway first, with a public resolver as secondary:

```
10.X.0.1      (OPNsense Unbound — forwards to Pi-hole)
1.1.1.1       (fallback if OPNsense's forwarder is down)
```

If the Pi dies, OPNsense Unbound still resolves — it just stops filtering. If
OPNsense itself is down, nothing on that segment is routing anyway, so the
secondary is belt-and-braces rather than load-bearing.

### The office deliberately does not use Pi-hole

Office devices resolve against `10.20.0.1`, and **OPNsense should not forward
office queries to Pi-hole** — configure that segment's resolver to go direct to
roots or a public resolver instead. That is a design choice, not an oversight:

- **Work DNS stays off your personal query log.** Every hostname a work laptop
  looks up would otherwise land in your Pi-hole dashboard.
- **Work does not depend on the Pi.** A Raspberry Pi on an SD card is the least
  reliable thing in this plan; nothing work-critical should sit behind it.
- A corporate VPN will often override client DNS anyway, making Pi-hole
  filtering moot on those devices.

The trade-off is no ad-blocking on the office segment. If that turns out to
matter, enable OPNsense's own blocklists on Unbound rather than routing office
traffic to the Pi — it keeps the separation intact.

### No segment crosses for DNS

Because every client resolves against its own gateway, **no segment needs a
cross-segment DNS rule at all** — including IoT. This is the main structural
payoff of the gateway-only model: seven segments, zero DNS exceptions in the
policy matrix.

## Virtualization and the resource budget

**Resolved: the Glovary's RAM is socketed.** That settles the architecture —
Proxmox with OPNsense as a VM is viable, and the 8GB ceiling is not permanent.

At the current 8GB, intrusion detection binds hard:

| Consumer | Realistic RAM |
|---|---|
| Proxmox host | 1–2 GB |
| OPNsense base | ~1 GB |
| Suricata + ET Open ruleset (~40k rules) | 2–4 GB |
| **Total** | **4–7 GB of 8 GB** |

That fits barely, with nothing left for another VM and no margin for ruleset
growth. **Upgrade to 16GB before building this out** — roughly 5,000–8,000 KSH,
and by far the highest-leverage spend in the plan. The hardware post already
called 8GB the thing it would change; IDS/IPS is what makes that concrete.

With 16GB the budget stops being interesting:

| Consumer | RAM |
|---|---|
| Proxmox host | 2 GB |
| OPNsense VM (comfortable Suricata headroom) | 8 GB |
| Spare for additional VMs / LXCs | ~6 GB |

**Checked 2026-12-16 (`dmidecode`): one DDR5 SO-DIMM slot**, holding a single
8GB Samsung `M425R1GB4PB0-CWM` (5600 rated, runs at 4800 MT/s). The CPU is an
**N150**, not an N100. The firmware reports a 32GB maximum; Intel specs 16GB.
An upgrade replaces the stick; buy one DDR5 SO-DIMM, 4800 MT/s or faster.

### As measured, 2026-12-16

The host is one standalone Proxmox node (no corosync). Neither VM balloons,
so each pins its full allocation:

| Consumer | RAM |
|---|---|
| OPNsense VM 100 | 3 GB (`memory: 3072`; the intended 2.5GB has drifted) |
| Home Assistant VM 102 | 2 GB |
| Pi-hole LXC 101 | 512 MB cap, ~25 MB used |
| Proxmox daemons + kernel | ~0.9 GB |
| **Available** | **~1.5 GB of 7.5 GB**, ~0.5 GB in swap |

### Planned: a control-plane VM, after the RAM upgrade

`intel-c-firewall` can come back as a Talos control plane once the box has
16GB or more. It needs 2–3 GB and 2 cores, which 8GB cannot give without
starving OPNsense. Two rules:

- **Three etcd members, not two.** Two members need both up, so adding only
  the firewall makes the API less available than today's single member. Go to
  minipc + firewall + laptopvm together.
- **No workloads.** Give the node a `NoSchedule` taint in
  `provisioning/nodes/intel-c-firewall.yaml` (the cluster allows scheduling on
  control planes for `amd-w-minipc`). For it to hold Longhorn replicas, set
  Longhorn's taint toleration and point `cluster/storage/node-intel-c-firewall.yaml`
  at a real disk; its `/var/mnt/backup` path and 100GB reservation date from
  the old backup role.

### Optional: move Pi-hole into an LXC

The 16GB headroom opens a choice worth weighing. Running Pi-hole as a Proxmox
LXC instead of on the Raspberry Pi would:

- **Remove the least reliable component** in the plan — a Pi on an SD card is
  the most likely thing here to fail silently.
- **Free a HOME switch port**, which matters because that switch is exactly
  full.
- Free the Pi for another role.

The counter-argument is failure coupling: DNS and routing would then share one
physical host, so a Proxmox reboot takes out both. That is softened by the
fallback resolver already in the DHCP config — clients degrade to OPNsense
Unbound rather than losing name resolution.

Given the Pi is working today, this is a *later* optimisation, not a Phase 1
task. Do not fold it into the initial build.

### NIC passthrough is required for IPS

This is the detail that most often derails a virtualized OPNsense with IPS
enabled:

> OPNsense's IPS (inline blocking) mode is built on **netmap**. Netmap over
> **virtio** NICs is unreliable — the widely-recommended configuration is to
> **PCIe-passthrough the physical NICs** to the OPNsense VM.

So if Proxmox stays:

1. Enable **VT-d / IOMMU** in the Glovary BIOS.
2. Pass the i226-V NICs through to the OPNsense VM directly, rather than
   attaching virtio bridges.
3. Verify netmap actually initialises on the `igc` driver under your OPNsense
   version **before** committing to IPS — test with a small ruleset first. The
   i225/i226 family has had netmap rough edges historically.

If passthrough cannot be made to work, run OPNsense bare metal. Do not run IPS
on virtio and hope.

## Intrusion detection (Suricata)

**Start in IDS mode, not IPS.** IDS only alerts; IPS drops. Going straight to
inline blocking on a default ruleset reliably breaks legitimate traffic and
produces a network that fails in ways that are hard to attribute. Run detection
for a week, tune away the false positives, then flip to blocking.

Recommended starting configuration:

- **Interface: WAN only.** Running Suricata on every LAN segment multiplies CPU
  cost on a 4-core N100 for little added value at home. WAN-only catches
  internet-facing threats at the lowest cost. Add LAN interfaces later if
  headroom allows — the benefit there is seeing pre-NAT internal source IPs.
- **Ruleset: ET Open** to begin with. Enable categories deliberately rather than
  everything; a full enable is the fastest route to both false positives and RAM
  exhaustion.
- **Disable hardware offloading** (CRC, TSO, LRO) under Interfaces → Settings.
  IPS mode requires it, and leaving it on causes traffic corruption that looks
  like random application failures.
- **Watch the disk.** The Glovary's root is 96GB (on a 1TB NVMe) and Suricata is verbose.
  Configure log rotation up front, or alerts will fill the disk and take the
  firewall down — a self-inflicted outage that is genuinely annoying to
  diagnose.

### What IDS will and will not do here

Worth being clear-eyed, because IDS is often oversold:

- Most traffic is **TLS-encrypted**, so Suricata inspects metadata — SNI, JA3
  fingerprints, IPs, DNS — not payloads. It is not reading your HTTPS.
- Its strongest value on a home network is **outbound**: catching a compromised
  IoT device beaconing to a known C2 host, which is exactly the threat model the
  IoT segment exists for.
- It will not compensate for a flat network. Segmentation does the heavy
  lifting; IDS tells you when something is wrong inside it.

## Proxmox host updates — prepped, window deferred

174 packages queued, 36 security-flagged, including
`proxmox-kernel-6.17` (`6.17.13-2` → `6.17.13-21`), `pve-manager`
9.1.7 → 9.2.10, `libc6` and `systemd`. All of it needs a reboot.

**Deferred deliberately (2026-08-14):** a mid-day outage is the wrong trade when
the whole house routes through this box. It runs at night. Console access on the
Glovary is confirmed available.

**The risk is not downtime, it is PCI passthrough.** OPNsense's WAN is
`0000:02:00.0` bound to `vfio-pci`. A kernel change is exactly when that binding
misbehaves, and the failure mode is a firewall that boots with no internet-facing
NIC — which this network has already lived through once.

Reference captured ahead of time so the window itself stays short:

| | |
|---|---|
| Passthrough device | `hostpci0: 0000:02:00.0`, bound to `vfio-pci` |
| VM 100 | q35 + OVMF, 4 cores, 2560MB, `net0` virtio on `vmbr0` |
| Rollback kernel | `proxmox-kernel-6.17.2-1-pve-signed`, installed and selectable in GRUB |
| Fallback access | `10.10.0.2` is **direct on the LAN** — SSH and `https://10.10.0.2:8006` stay up without OPNsense |

**What is lost if the firewall does not return:** the house's internet, and the
assistant working on it — this session reaches the outside world *through*
OPNsense, so it goes dark exactly when help would be wanted. Recovery is the
Proxmox web UI (boot the previous kernel, or re-add the passthrough device) or
the physical console.

Sequence when the window comes:

1. `./network/backup.sh` — every device config, sealed
2. raise VM 100 to 4096MB while it is down anyway; that is what unblocks
   Suricata, which cannot run in the current ~500MB of headroom
3. `apt update && apt full-upgrade`, reboot
4. verify **in order**: Proxmox up → VM 100 up → **OPNsense WAN has an address**
   → internet → `./network/healthcheck.sh` → `./network/verify-isolation.sh iot`

Step 4's order matters: checking the internet before checking the WAN address
tells you something is broken without telling you what.

## Layer 2 security — what the switches can and cannot do

An unmanaged switch cannot be "hacked" in the usual sense: no IP, no management
interface, no login, no firmware to exploit. There is no attack surface of that
kind, which is a genuine advantage over a managed switch.

Its *switching behaviour* is a different matter, and it has no defences:

| Attack | Effect | Managed defence | Unmanaged |
|---|---|---|---|
| **MAC flooding** | CAM table overflows; many switches **fail open and act as a hub**, flooding all frames to all ports | Port security | **None** |
| **ARP spoofing** | Attacker becomes MITM on the segment | Dynamic ARP Inspection | **None** |
| **DHCP spoofing** | Rogue DHCP hands out attacker gateway/DNS | DHCP snooping | **None** |
| **Physical port access** | Anyone plugging in joins the segment | 802.1X, port disable | **None** |

**All of these are intra-segment attacks.** They require the attacker to already
be on that L2 segment, and none of them cross to another — the boundaries
between OFFICE, HOME and IOT are enforced by OPNsense at **layer 3**. An
attacker who fully owns the HOME switch still cannot reach OFFICE. The
segmentation does the load-bearing work; the switch does not.

### Where this actually bites

The unmanaged 2.5GbE switch is on HOME, and because the Nest cannot VLAN, HOME
also carries untrusted WiFi IoT. A compromised camera therefore shares an L2
segment with the laptops, the Pi-hole and the AP backhaul, on a switch with no
ARP or MAC-flood protection.

This is the same WiFi VLAN gap noted earlier, seen from the L2 side. It is the
strongest argument for VLAN-capable APs.

### The MikroTik is on the right segment

RouterOS supports L2 hardening the unmanaged switch cannot: **DHCP snooping**,
bridge filter rules, and port isolation. The managed device sits on OFFICE — the
segment carrying work data — which is the correct placement.

Worth enabling on the office bridge once basic connectivity is proven:

```
/interface bridge set bridge1 dhcp-snooping=yes
```

Leave this until after the office is working. Debugging DHCP through a snooping
misconfiguration is unpleasant, and it adds nothing until the segment is live.

## VPN and remote access

OPNsense supports VPN extensively: **WireGuard, OpenVPN and IPsec are built in**,
with **Tailscale** (`os-tailscale`) and **ZeroTier** available as plugins. The
important distinction is direction — CGNAT breaks one and leaves the other
untouched.

### Inbound (getting in from outside) — constrained

**Port forwarding is impossible here.** The ISP places you behind carrier-grade
NAT (`100.80.0.1`), so there is no public IP to forward from. A WireGuard,
OpenVPN or IPsec *server* on the WAN cannot be reached, regardless of OPNsense
configuration. This is not a firewall problem and no setting fixes it.

What works instead:

**Tailscale (recommended).** Already in use — there is a policy file at
`tailscale/policy.hujson` in this repo. It traverses CGNAT via DERP relays, needs
no inbound ports, and a subnet router advertising `10.10.0.0/24` gives remote
access to home resources without exposing anything. Install the OPNsense plugin
so the firewall *is* the subnet router, rather than dedicating another device to
it. The existing ACL needs its `tag:k8s` rules stripped now that the cluster is
gone.

**Cloudflare Tunnel** for anything that must be reachable from a browser with no
client installed — the blog already deploys through Cloudflare.

It is worth **asking the ISP for a public IP or bridge mode**. If granted,
OPNsense becomes the true network edge, a NAT layer disappears, and self-hosted
WireGuard becomes viable — simpler and faster than relay-based options.

### Outbound (routing traffic through a VPN) — fully available

This direction is unaffected by CGNAT. OPNsense can act as a **VPN client** to a
commercial provider and then **policy-route each segment independently**, which
pairs naturally with the segmentation already designed:

| Segment | Suggested gateway | Why |
|---|---|---|
| OFFICE | **WAN direct** | Never route work traffic through a personal VPN — it breaks corporate VPN split-tunnelling, trips geo/security controls on work SaaS, and puts your employer's traffic through a provider you chose |
| HOME | Either | Personal preference |
| IOT | WAN direct, or VPN | Some IoT breaks behind VPN egress; test per device |

Two things to get right if you do this:

- **Configure a kill switch.** Without one, a dropped tunnel silently fails
  traffic back to the plain WAN — you keep browsing and never notice the VPN is
  gone. In OPNsense this means a floating block rule on the segment for any
  destination not on the VPN gateway.
- **Watch DNS leaks.** Segments routed through a VPN should resolve through
  that tunnel, not through Pi-hole over the plain WAN, or the queries expose
  what the tunnel was meant to hide.

This is optional and none of it is required for the build. Get the segments
routing and the office isolated first.

## Implementation order

Each step is verifiable on its own. Do not proceed past a failed step.

**Phase 0 — before touching anything**

1. **Identify the SODIMM type (DDR4 vs DDR5) and order 16GB.** The slot is
   confirmed socketed. Install before building out, so Suricata is never
   squeezed.
2. **Enable VT-d / IOMMU in the BIOS** while the case is open.
3. **Back up the current Pi-hole configuration** — it is the one piece of
   working infrastructure that survives, and it is about to be re-addressed.

**Phase 1 — routing, with a way back**  ✅ DONE

4. ~~**Proxmox on the Glovary**~~ ✅ — confirm it boots and all 4 NICs enumerate.
5. ~~**OPNsense VM with NIC passthrough.**~~ ✅ Verify netmap initialises before
   relying on IPS later.
6. **The out-of-band port first.** Configure `igc2` as untagged
   `10.98.0.0/24` with a small DHCP pool and a rule permitting the OPNsense GUI.
   Test it with a laptop. **Do this before any VLAN work** — it is the only
   recovery path when step 9 goes wrong.
7. ~~**TRUSTED as a plain untagged interface**~~ ✅ on the trunk NIC — no tagging yet.
   Get `10.10.0.0/24` routing to the internet with DHCP on one cable. This
   proves routing independently of VLANs.
8. ~~**Nest #1 to bridge mode**~~ ✅ on TRUSTED. This drops every device on the network
   and is the point of no return for the current `192.168.86.1` setup. Do it
   when nobody needs the internet.

**Phase 2 — VLANs**  ← next

9. **MikroTik VLAN config** — follow the numbered steps above, leaving
   `vlan-filtering=yes` until last. This is the lockout step; have the OOB port
   proven and a laptop ready.
10. **Convert TRUSTED to tagged VLAN 10** on the OPNsense side and confirm it
    still works. One segment, tagged, verified — before adding six more.
11. **MGMT (VLAN 99)** — move the Proxmox and OPNsense GUIs onto it, restrict to
    the admin host `10.10.0.10`, and confirm you can still reach them.
12. **OFFICE (VLAN 20)** — interface, DHCP, then the firewall rules in the exact
    table order.
13. **Verify office isolation** — see below. Do not skip.

**Phase 3 — remaining segments, one at a time**

14. ~~**Pi-hole**~~ ✅ at `10.10.0.105`, listening set to allow all origins, the dangling
    `eduuh.com` forwarder deleted, and **its upstream repointed away from
    OPNsense** to avoid a resolution loop.
15. **IOT (VLAN 30)** + rules + port 53 redirect. Verify.
16. **GUEST (VLAN 50)** + Nest #2 bridged onto it. Verify.
17. **LAB (VLAN 40)** as a tagged Proxmox bridge.
18. **MEDIA (VLAN 60)** — defined but not deliverable over WiFi; wire it to
    `igc3` only if you have wired media devices.

**Phase 4 — hardening**

19. **Tailscale subnet router**; strip the dead `tag:k8s` rules from
    `tailscale/policy.hujson`.
20. **DHCP snooping** on the MikroTik bridge.
21. **Suricata in IDS mode on WAN.** Run about a week and tune.
22. **Flip Suricata to IPS** once the alert stream is quiet and understood.
23. **Add Suricata on IOT** — the highest-value placement.

> **Do not build all seven segments in one sitting.** Steps 10–12 give a working
> three-segment network. Stop there, live on it for a few days, and add the rest
> once it is boring.

## Verification

### Office isolation

Tested **from an office device**. Every line must behave as annotated.

```bash
# MUST succeed — internet and DNS work
curl -sS -o /dev/null -w '%{http_code}\n' https://example.com
dig +short example.com @10.20.0.1

# MUST all fail or time out — isolation is real
ping -c1 -W2 10.10.0.1                        # TRUSTED gateway
ping -c1 -W2 10.30.0.1                        # IOT gateway
ping -c1 -W2 10.99.0.1                        # MGMT gateway
ping -c1 -W2 10.10.0.2                        # Pi-hole
curl -sS --max-time 3 https://10.99.0.2       # Proxmox GUI
curl -sS --max-time 3 https://10.99.0.3       # MikroTik WebFig
```

Note the MikroTik is now on MGMT, not in the office — so unlike the previous
design, **office devices must not be able to reach it**.

Then confirm the reverse **from a TRUSTED device** — this must fail:

```bash
ping -c1 -W2 10.20.0.100
```

A rule set that passes the office-side checks but fails this one is the common
failure mode: an allow rule on another interface punching through from the other
direction.

### IoT isolation

Tested **from a wired IoT device** (or a laptop patched into `ether4`):

```bash
# MUST succeed
curl -sS -o /dev/null -w '%{http_code}\n' https://example.com
dig +short example.com @10.30.0.1       # its own gateway

# MUST all fail
ping -c1 -W2 10.10.0.1                  # TRUSTED gateway
ping -c1 -W2 10.20.0.1                  # OFFICE gateway
ping -c1 -W2 10.10.0.2                  # Pi-hole — no direct path any more
curl -sS --max-time 3 https://10.99.0.2 # Proxmox GUI
dig +short example.com @1.1.1.1         # must be reclaimed by the NAT redirect
```

The last line is the one people skip. If it returns an answer OPNsense never
handled, the port 53 redirect is not working and any device hardcoding a public
resolver is bypassing filtering entirely.

### The upward-initiation check

The tiering is only real if nothing initiates up the gradient. From **any** of
GUEST, IOT, MEDIA or LAB, all of these must fail:

```bash
ping -c1 -W2 10.99.0.1      # MGMT
ping -c1 -W2 10.10.0.1      # TRUSTED
ping -c1 -W2 10.20.0.1      # OFFICE
```

And from **TRUSTED**, only the named admin host `10.10.0.10` should reach MGMT.
Test from a second trusted device — it must fail.

## Open decisions

Ordered by how much they block the work.

- [x] ~~Is the Glovary's RAM socketed?~~ **Yes.** Proxmox + OPNsense VM is the
      architecture.
- [x] ~~Get one segment routing with DHCP and DNS~~ **Done 2026-08-13.**
- [ ] **Fix the stale `192.168.20.0/24` IOT subnet in Kea** before building IOT
- [ ] Cable `nic0` to put Proxmox on `10.10.0.2`
- [ ] Take an OPNsense config backup before starting VLAN work
- [ ] **Order 16GB RAM** — check DDR4 vs DDR5 first. Blocks comfortable IDS.
- [ ] **Does netmap work on the i226-V** under the target OPNsense version?
      Decides whether IPS is achievable at all in a VM.
- [ ] Buy an 8-port gigabit switch — the only way to reach the 8+ port
      requirement for the office
- [ ] Ask the ISP for a public IP / bridge mode — removes a NAT layer and makes
      self-hosted WireGuard viable
- [ ] **Whether to replace the Nest APs with VLAN-capable ones.** Without this,
      IoT isolation covers wired devices only — and most IoT is WiFi
- [ ] Whether to route any segment through a commercial VPN (never OFFICE)
- [ ] Where the Dell laptop lands — it has no assigned role in this plan
- [ ] Management access — confirm only HOME should reach the OPNsense and
      Proxmox GUIs

## Deliberately out of scope

Kubernetes, Talos, Flux, Longhorn, and the in-cluster application stack: see
[cluster-overview.md](cluster-overview.md).
