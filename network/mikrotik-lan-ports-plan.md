# Gigabit LAN ports on the MikroTik

**Goal.** Get usable 1 Gb LAN sockets out of the RB2011. Today it has none: the
only VLAN 10 port is `ether5`, and that is the uplink.

**Status: blocked on router login.** SSH offers `publickey,password`, no key is
installed, and the password is not in this repo or on the Mac. Everything below
is ready to paste once that is solved. See the end of this file.

## The hardware decides the layout

RB2011UiAS-2HnD has two switch chips, and they are not equivalent:

| Ports | Chip | Speed | VLAN filtering in hardware |
|---|---|---|---|
| `ether1`–`ether5`, `sfp1` | AR8327 | 1000 Mb | yes |
| `ether6`–`ether10` | AR8227 | 100 Mb | **no** — CPU-switched |

Traffic between the two groups always crosses the CPU. On a 600 MHz RB2011 that
is the difference between line rate and roughly 100–200 Mb/s.

That settles the design without any preference being involved: **LAN belongs on
the chip the uplink is already on**, so LAN↔uplink stays hardware-switched. IoT
belongs on the slow chip, where eleven sensors and plugs will never notice.

## Current state

```
ether1-4    pvid=30  IOT   horizon=1     <- gigabit, wasted on IoT
ether5      pvid=10  LAN untagged + VLAN 30 tagged   <- uplink trunk
ether6-10   pvid=30  IOT   horizon=1     <- 100 Mb
wlan1       pvid=30  IOT   (ssid=iot)
sfp1        pvid=30  IOT
bridge1     pvid=10                      <- management, 10.10.0.3
```

The firewall side matches: `vlan01` is VLAN 30 on parent `vtnet0`, so the single
link carries untagged VLAN 10 plus tagged VLAN 30. The MikroTik uplink must stay
a hybrid trunk exactly as it is.

## Target state

```
ether1-3    pvid=10  LAN   horizon=none  <- the three gigabit LAN sockets
ether4      pvid=30  IOT   horizon=1     <- gigabit spare, left as-is
ether5      unchanged                    <- uplink trunk
ether6-10   pvid=30  IOT   horizon=1     <- 100 Mb, where IoT belongs
wlan1, sfp1 pvid=30  IOT                 <- unchanged
```

**Three ports: `ether1`, `ether2`, `ether3`.** They are on the AR8327, the same
gigabit chip as the `ether5` uplink, so LAN-to-uplink stays hardware-switched
rather than crossing the CPU. Contiguous at one end of the case, which makes them
trivial to label: three LAN, one spare, then the uplink, then the slow block.

`ether4` stays on IoT rather than becoming a fourth LAN port. It is the smallest
change that delivers what was asked, and it leaves a gigabit port free for a
wired IoT device that would choke on 100 Mb — a camera, mostly.

## The script

Run **safe mode first** (`Ctrl+X` in the terminal). It auto-reverts everything
if the session drops, which is the whole risk here: this edits the VLAN
membership of the bridge that carries management.

```
/interface bridge port
set [find interface=ether1] pvid=10 horizon=none
set [find interface=ether2] pvid=10 horizon=none
set [find interface=ether3] pvid=10 horizon=none

/interface bridge vlan
set [find vlan-ids=10] untagged=ether1,ether2,ether3,ether5,bridge1
set [find vlan-ids=30] tagged=ether5 untagged=ether4,ether6,ether7,ether8,ether9,ether10,wlan1,sfp1
```

`frame-types=admit-only-untagged-and-priority-tagged` stays on the access ports.
`ether5` keeps no frame-types restriction, because it is the hybrid trunk.

**`horizon=none` is not cosmetic.** `horizon=1` is the IoT split-horizon that
stops devices reaching each other. Carry it onto LAN ports and trusted machines
silently cannot see each other — a laptop would reach the internet fine and the
NAS not at all, with nothing in the config looking wrong.

## Verify the effect, not the save

```
/interface bridge vlan print
/interface bridge port print          # look for the H flag
/interface ethernet print             # link speed per port
```

**The `H` flag is the one that decides whether any of this was worth doing.**
Hardware offload plus VLAN filtering is what keeps `ether1-4` at line rate. If
`ether1-5` come back without `H`, the bridge has fallen back to CPU switching
and these are gigabit sockets running at CPU speed. That is a real outcome on
RouterOS 6 and it will not announce itself — throughput is the only symptom.

Then measure it, from a machine on `ether1` to something on the LAN. A port that
negotiates 1000 Mb/s and forwards at 150 is exactly the kind of green tick this
network keeps producing.

## Check before running

Two facts are unknown until someone is logged in:

1. **What is plugged into `ether1-3` today.** All eleven IoT devices are on
   VLAN 30, but most are probably wireless on `wlan1`. If nothing is wired into
   `ether1-3`, this is a pure config change. If something is, it moves to
   `ether6-10` or it drops off the network. `/interface ethernet print` shows
   link status per port.
2. **Whether the LAN has a separate switch.** Proxmox `nic2` negotiates
   2500 Mb/s, which the RB2011 cannot do, so `nic2` is not plugged into this
   router. Something else carries LAN between Proxmox, the Pis and the MikroTik.
   Worth knowing what, because it is currently undocumented.

## Blocked on

Router login. `id_rsa_mikrotik` (RSA 2048, which 6.49.20 accepts) is generated
and waiting:

```
scp -O ~/.ssh/id_rsa_mikrotik.pub admin@10.10.0.3:
ssh admin@10.10.0.3 '/user ssh-keys import public-key-file=id_rsa_mikrotik.pub user=admin'
```

`-O` is required: OpenSSH 9+ defaults `scp` to SFTP and RouterOS 6 has no SFTP
subsystem. Without it the failure reads like an auth problem rather than a
protocol one.

---

# Execution record — 23 Aug 2026

Applied. `ether1`, `ether2`, `ether3` are LAN. Nothing was re-cabled and no device
dropped off.

## Getting in was the whole problem, and it was never the key

Access had been blocked for days behind `Permission denied (publickey,password)`,
which reads unambiguously as "no key installed". Both keys were installed the
entire time — `homelab-network-backup` from the Mac and `proxmox-nethealth` from
Proxmox, visible in Winbox under System → Users → SSH Keys.

OpenSSH 8.8 disabled SHA-1 RSA signatures by default. RouterOS 6.49 can only sign
with `ssh-rsa`. So a modern client offers the key, refuses to sign, and the server
reports the same error it would for a key it has never seen.

```
ssh -o PubkeyAcceptedAlgorithms=+ssh-rsa -o HostKeyAlgorithms=+ssh-rsa ...
```

That is the entire fix, now in `~/.ssh/config` under `Host mikrotik`. `backup.sh`
already had it, under the older option name `PubkeyAcceptedKeyTypes`, which
OpenSSH 10.4 still honours — so the backup was never broken for this reason.

There was no need to reset anything. The reset plan, the lost wireless PSK, the
11 devices to re-onboard: all of it was contingency for a lockout that did not
exist.

## What the router actually looks like

Discovered on first login, and it changes the plan's assumptions:

```
ether1-3   no link                          <- empty, so the change was free
ether4     8 IoT devices behind it          <- a downlink to another AP/switch
ether5     uplink trunk, VLAN 10 + tagged 30
wlan1      2 IoT devices (water pump, washing machine)
```

`ether4` was left on IoT in the plan for a spare-capacity reason. That turned out
to be necessary for a different one: eight devices sit behind it — dispenser,
deep freezer, TV, home system, Google TV and three more. Moving it would have
taken most of the IoT estate off the network.

Note what this means for topology: only **two** IoT devices are on the MikroTik's
own radio. The rest arrive through `ether4`, and the LAN arrives through `ether5`
from a switch that is still not documented anywhere.

## Applied

```
ether1-3   pvid 30 -> 10,  horizon 1 -> none
VLAN 10    untagged=ether1,ether2,ether3,ether5,bridge1
VLAN 30    untagged=ether4,ether6..10,wlan1,sfp1   (tagged=ether5)
```

Verified in the same session: all 11 IoT hosts still learning on `ether4`/`wlan1`
under VID 30, LAN hosts under VID 10, and the config diff contains the intended
change and nothing else.

## Two readings that were wrong, and one that was not

**`cpu-load: 93%` was me.** Alarming on a router that forwards 67 kbps. The
profiler disagreed — 5.5% total — and the truth is that RSA key exchange on a
600 MHz MIPS core is expensive, and every command was opening a fresh SSH
session. Sampled inside one session after 15s idle: **3%**. The measurement was
the load.

**"Zero drift between two backup runs" was also me.** The runs had produced no
output at all, because `set -euo pipefail` plus an `awk` over a checksum ledger
that did not exist yet killed the script at the first `seal`. A comparison of two
identical failures reports perfect stability.

**Hardware offload really is off.** `hw=yes` on every port, no `H` flag on any of
them. RouterOS 6 disables bridge hardware offloading when `vlan-filtering=yes` on
this chipset, so the bridge forwards in software. Irrelevant at current traffic
levels, and it will matter the first time something pushes a large file through
`ether1-3`. Worth measuring with a real transfer before assuming these ports do
a gigabit; the negotiated link speed will say 1000 Mb/s either way.
