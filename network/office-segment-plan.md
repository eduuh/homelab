# OFFICE segment on nic0 — plan

Give the unused physical port its own isolated network, for an office WiFi
access point and switch.

**Executed and verified.** No reboot was needed after all — see the deviations
at the end.

## What is there now

```
nic0  01:00.0  link UP @ 1 Gbps   no IP, in no bridge, 0 packets   <- the target
nic1  02:00.0  PCI passthrough -> firewall WAN (igc0)
nic2  03:00.0  bridge vmbr0 -> LAN 10.10.0.1/24 @ 2.5 Gbps
nic3  04:00.0  no link
```

`nic0` is declared `iface nic0 inet manual` in `/etc/network/interfaces` and
belongs to nothing. A cable is connected and something powered is on the far
end — it negotiated 1 Gbps — but it has sent **zero packets**, so nothing over
there is currently trying to talk.

Existing OPNsense interfaces: `wan` igc0, `lan` vtnet0, `opt1` vlan01 (IOT),
`opt2` wg0 (SURFSHARK), `opt3` tailscale0. OFFICE becomes **opt4**.

Subnets in use: `10.10.0.0/24`, `10.30.0.0/24`, `10.14.0.0/16`,
`192.168.100.0/24`. **`10.20.0.0/24` is free** and is what this plan uses.

## Bridge, not PCI passthrough

WAN uses PCI passthrough, so passthrough is the obvious precedent. This plan
does not use it, for three reasons:

- **Reversible.** A bridge can be undone with two commands and no PCI state. A
  passthrough that binds wrong leaves you editing VM config from the console.
- **No IOMMU risk.** Passthrough needs `01:00.0` to sit in an isolated IOMMU
  group. It very likely does, but "very likely" is a bad property for a change
  that takes the firewall down if wrong.
- **VLANs later.** A bridged port can carry tagged VLANs to the office switch
  without touching the hypervisor again.

The cost is a virtio hop instead of the physical NIC. For an office WiFi
segment that is irrelevant — the WAN is the bottleneck, not the bridge.

## Addressing

| | |
|---|---|
| Network | `10.20.0.0/24` |
| Gateway (OPNsense opt4) | `10.20.0.1` |
| DHCP pool | `10.20.0.100 – 10.20.0.200` |
| Static reservations | below `.100`, outside the pool |
| AP management | `10.20.0.10` (suggested reservation) |
| Office switch | `10.20.0.11` if managed |

Reservations sit **outside** the pool — Kea in OPNsense 26.x wants them that
way, and a reservation inside the pool is a lease conflict waiting to happen.

## Steps

### 1. Host bridge — no downtime

Does not touch `vmbr0`, so the LAN is unaffected.

```bash
# /etc/network/interfaces
auto vmbr1
iface vmbr1 inet manual
    bridge-ports nic0
    bridge-stp off
    bridge-fd 0
```

```bash
ifreload -a          # or: ifup vmbr1
brctl show vmbr1     # expect nic0 as the only member
```

`inet manual` and no address on purpose: the hypervisor must **not** have a leg
in the office network. Only the firewall routes it. A dual-homed host is how
the first isolation test ended up measuring nothing.

### 2. Attach it to the firewall VM

```bash
qm set 100 -net1 virtio,bridge=vmbr1
```

VM 100 has no explicit `hotplug` line, so Proxmox's default (`disk,network,usb`)
applies and the device is offered live. **Expect the guest not to take it
anyway** — the VM is `ostype: l26` but is actually FreeBSD, and FreeBSD does
not do PCI hotplug reliably. Check with:

```bash
ssh root@10.10.0.1 'ifconfig -l'    # look for vtnet1
```

If `vtnet1` is absent, that is normal and step 3 is required.

### 3. Reboot the firewall — THE disruptive step

**Whole house loses internet for roughly 60–90 seconds.** Do this on mains.
Not at 26% battery with the shed ladder active.

```bash
qm reboot 100
```

Have the Proxmox console open before starting. If the firewall does not come
back, `qm terminal 100` and the QEMU guest agent are both available now — the
agent was installed for exactly this kind of moment.

### 4. Assign OFFICE in OPNsense

Interfaces → Assignments → add `vtnet1` → becomes `opt4`.

- Description: `OFFICE`
- Enable, IPv4 static, `10.20.0.1/24`
- IPv6: none

### 5. Kea DHCP

Services → Kea DHCP → subnet `10.20.0.0/24`, pool `.100–.200`, router
`10.20.0.1`, DNS `10.20.0.1`.

<!-- The firewall's own notes say this and it has bitten before: -->
**After any Kea change, confirm the service actually restarted.** In the
OPNsense UI a green ▶ means *stopped*, not running. Verify from a shell:

```bash
ssh root@10.10.0.1 'sockstat -4l | grep 67'
```

### 6. Firewall rules — order matters

Model on IOT, which is already proven by the isolation script. On the OFFICE
interface, in this order:

1. **Allow DNS to `opt4ip` only** — the interface address, **never `(self)`**.
   In pf, `(self)` expands to *every* address on the firewall, including the
   LAN-side one, which silently reopens the boundary you are drawing.
2. **Block to `10.10.0.0/24`, `10.30.0.0/24`, `10.14.0.0/16`** — no lateral
   movement into TRUSTED, IOT, or the VPN slice.
3. **Block the DoH/DoT resolver alias** (`doh_resolvers`, tcp/udp 853, and 443
   to the listed addresses). Blocking port 53 alone is close to useless.
4. **Allow OFFICE → any** — internet, and nothing else is left reachable.

### 7. Verify — from inside the segment

Reuse the existing isolation harness. Run it from a namespace on a VLAN
sub-interface with a real DHCP lease, **not** from Proxmox, which has a leg in
the LAN and will happily answer via the wrong path:

```bash
ip link add link vmbr1 name vmbr1.office type vlan id 0   # or attach directly
ip netns add officetest
# ... dhclient inside the namespace, then run the same checks as IOT
```

Prove both directions:

- the segment **works**: DNS via `10.20.0.1`, `https://github.com` reachable
- the segment **reaches nothing else**: TRUSTED gateway, Proxmox GUI :8006,
  MikroTik, OPNsense GUI, Pi-hole, DoH endpoints — all blocked

And prove the negative case: temporarily open one rule, confirm the check
**reports a leak**, then close it. A check that has never failed has not been
tested.

## Rollback

```bash
qm set 100 -delete net1
# remove the vmbr1 stanza from /etc/network/interfaces
ifreload -a
```

The OPNsense side can be left assigned but disabled; nothing else references
`opt4`.

## Decisions still open

1. ~~**How isolated?**~~ **Settled 9 Dec 2026** — OFFICE reaches the whole LAN.
   One pass rule, `OFFICE: allow access to LAN 10.10.0.0/24`, sits after the
   DNS blocks and before `block lateral to 10.0.0.0/8`, so DNS still goes only
   to the Pi-holes, and IOT (`10.30.0.0/24`) and the firewall itself (`(self)`)
   stay blocked. Verified from a namespace on `vmbr1`: ingress `.54:443`,
   Pi-hole `.106:80` and the k8s API `.200:6443` open; OPNsense `:443` and
   `10.30.0.1` blocked.

   **LAN → OFFICE** needs no rule for ordinary hosts: `Default allow LAN to
   any` already covers it. Two things still sent the traffic into a tunnel:
   - `vpn_clients` (`10.10.0.208/28`) are policy-routed into Surfshark for
     anything outside TRUSTED. `VPN: reach OFFICE 10.20.0.0/24 directly` now
     sits next to the TRUSTED pass rule, ahead of the `route-to wg0` rule.
   - A laptop running its own Surfshark client routes everything not in its
     main table into the tunnel. Give that connection the route itself:
     `nmcli con mod "<wifi>" +ipv4.routes "10.20.0.0/24 10.10.0.1"`, then
     `nmcli dev reapply <dev>`. Verified from `10.10.0.121` to `10.20.0.100`.
2. ~~**DNS path.**~~ **Settled 23 Aug 2026** — office clients resolve through
   Pi-hole `10.10.0.106`. The hole into TRUSTED is two pass rules, tcp/udp 53 to
   two named hosts, and nothing else. See *Pi-hole DNS for OFFICE* at the end of
   this file.
3. **VPN or direct?** The TV sits behind the WireGuard slice. The office could
   too, or exit via the ISP directly. Direct is the sane default for work
   traffic; VPN is a per-device decision later.
4. **Is the office equipment on the inverter?** `nic0` shows a live link and
   zero traffic. If the AP and switch are on mains, none of this will appear to
   work during an outage, and that is worth knowing before blaming the config.

## Unrelated but adjacent

SSH to the MikroTik (`10.10.0.3`) is refused — `Permission denied
(publickey,password)`, the same key loss that hit OPNsense. Worth restoring
while in the switch UI, since the office switch may end up trunked to it.


---

# Execution record

Done on mains, battery recovered to 65%. Fifteen isolation checks pass, run from
a namespace on the segment, and the negative case was proven by disabling the
10.0.0.0/8 block and confirming the suite reported the leak.

```
-- must WORK --                        -- must reach NOTHING else --
DNS via gateway 10.20.0.1     PASS     TRUSTED gw 10.10.0.1        blocked
https github.com              PASS     Proxmox GUI :8006           blocked
https example.com             PASS     OPNsense GUI :443           blocked
                                       Home Assistant 10.10.0.52   blocked
-- DNS only from the gateway --        Pi-hole 10.10.0.105         blocked
DNS to Pi-hole   blocked               IOT gw 10.30.0.1            blocked
DNS to 1.1.1.1   blocked               IOT device 10.30.0.100      blocked
DNS to 8.8.8.8   blocked
DoT 1.1.1.1:853  blocked               -- inside the office --
                                       device-to-device            ok
```

## Deviations from the plan

**No reboot was required.** The plan predicted FreeBSD would not accept a
hotplugged virtio NIC. It did — `vtnet1` appeared immediately after
`qm set 100 -net1`. Wrong in the harmless direction, and the house never went
offline.

**Intra-office traffic is allowed**, unlike IOT. An office where laptops cannot
reach the printer is not an office. The `pass ... to 10.20.0.0/24` rule sits
before the lateral blocks, because the `10.0.0.0/8` block would otherwise catch
the office's own subnet.

**Unbound's interface list is not where it looks like it is.** `$config["unbound"]
["active_interface"]` is a legacy key that nothing reads; the live setting is in
the MVC model and is reachable at `/api/unbound/settings/set`. Writing the legacy
key returned success, changed the config file, survived a service restart — and
had no effect whatsoever. Set it through the API and confirm with
`sockstat -4l | grep :53` that the daemon is actually bound to the new address.

## Three ways this bit back, all worth remembering

**`write_config()` needs `util.inc`.** With only `config.inc` loaded it dies on
an undefined `shell_safe()`. It failed cleanly — nothing partially written — but
"cleanly" was luck, not design.

**A PHP file without `<?php` is echoed, not executed.** The first attempt printed
its own source and reported no error. It looked like it had run.

**`1.1.1.1` is in the `doh_resolvers` alias.** Testing "can this segment reach
the internet?" against it reports a total failure while the segment is perfectly
healthy — the rule set is doing exactly its job. Use an address that is not a
public resolver, or the test is measuring the block list rather than
connectivity.

## Still to do

- Plug the office AP and switch into port 1 (`nic0`). DHCP hands out
  `10.20.0.100–.200`; reserve `10.20.0.10` for the AP once its MAC is known.
- Widen `10.10.0.105`'s DNS listening mode so it can serve as the OFFICE
  secondary. It currently refuses every query from off its own subnet, so OFFICE
  runs on a single resolver. Needs shell access to the Pi, which is still the
  last machine without a key.


---

# Pi-hole DNS for OFFICE — 23 Aug 2026

Open decision 2 is closed. Office clients resolve through Pi-hole, and the hole
into TRUSTED is two rules wide.

## What changed

**Firewall.** Two passes on `opt4`, inserted *before* the DNS blocks. Position is
the whole point, the same as with the IOT rules:

```
121-122  pass  tcp/udp -> 10.10.0.105 port 53
123-124  pass  tcp/udp -> 10.10.0.106 port 53
125-127  block DNS to anywhere else (53, 853)
128      block to 10.0.0.0/8
```

Rule 119, `block ... to (self)`, does not shadow these: the Pi-holes are not
firewall addresses.

**DHCP.** The Kea `domain-name-servers` option for `10.20.0.0/24` went from
`10.20.0.1` to `10.10.0.106`.

## The one that would have failed silently

The obvious move is to hand out both Pi-holes, matching TRUSTED. It does not
work:

```
from 10.20.0.1 -> 10.10.0.105    no answer
from 10.20.0.1 -> 10.10.0.106    NOERROR
from 10.10.0.1 -> 10.10.0.105    NOERROR     <- control: the host is fine
```

`10.10.0.105` answers its own subnet and refuses everything else — dnsmasq's
`local-service` default. Routing is not the problem; `.106` proves the return
path works. Had both been listed, roughly half of every client's lookups would
have stalled on a dead resolver, and the configuration would have looked
correct in every file.

So OFFICE gets `.106` alone. One working resolver beats one working and one
black hole. `.105` becomes a real secondary once its listening mode is widened
(`DNSMASQ_LISTENING=all`, then `pihole restartdns`); the pass rule for it is
already in place for that day.

## Verified from a real client on the segment

A namespace on `vmbr1` holding an actual DHCP lease — not a query sourced from
the firewall, which would bypass the very `opt4` rules under test:

```
lease   10.20.0.100 via 10.20.0.1, resolver handed out = 10.10.0.106

-- must work --                        -- must reach nothing else --
github.com         20.87.245.0         proxmox   :22     blocked
wikipedia.org      185.15.58.224       opnsense  :443    blocked
https github.com   HTTP 200            pi-hole   :80     blocked
https google.com   HTTP 200            pi        :22     blocked
https wikipedia    HTTP 301
                                       -- the one permitted hole --
-- filtering is live --                10.10.0.106 udp/53   reachable
doubleclick.net        0.0.0.0
googleadservices.com   0.0.0.0
http://doubleclick.net no connection
@1.1.1.1 / @8.8.8.8    blocked
```

That right-hand control is what makes the rest of the column mean anything. A
suite where every line reports "blocked" proves nothing unless something is
expected to pass and does.

## Three more checks that lied

Same shape as the rest of this file, three times in one sitting:

- **`configctl kea reload` returned `Action not allowed or missing`** and I read
  straight past it. The config was written, the daemon had six hours of uptime,
  and `kea-dhcp4.conf` still said `10.20.0.1`. Saved is not applied: the template
  must be re-rendered with `configctl template reload OPNsense/Kea` *before* the
  restart, or the daemon reloads the file it already had.
- **`dhcpcd -T` quotes its values.** `ip addr add "'10.20.0.100'"/24` failed, the
  client never got an address, and every isolation check then reported "blocked"
  — a clean pass for a host that could not emit a packet.
- **Ping to the gateway as a liveness guard.** Rule 119 blocks OFFICE to
  `(self)`, so the gateway is *supposed* to ignore ICMP. The guard aborted a
  perfectly healthy run. The liveness proof was already in hand: a DHCPACK from
  `10.20.0.1`.

And `1.1.1.1` caught me a second time, in the file that documents the trap.
