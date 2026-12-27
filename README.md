# Home Lab

A Talos Kubernetes cluster managed by Flux, a Proxmox box that runs the
network, and a solar system that Home Assistant can see and act on.

---

## What is running

```
                    internet
                       │
                OPNsense (Proxmox VM 100)  10.10.0.1
                       │
    ┌──────────────┬───┴──────────┐
 TRUSTED         IOT            OFFICE
 10.10.0.0/24    10.30.0.0/24   10.20.0.0/24
    │
    ├── Kubernetes: amd-w-minipc 10.10.0.200
    │               + workers intel-w-desktop 10.10.0.201, intel-w-lenovothinkpad 10.10.0.202
    ├── station 10.10.0.204: hosts the worker VM, serves NFS
    └── Proxmox 10.10.0.2: OPNsense, Pi-hole, Home Assistant
```

| Host | Where | What |
|---|---|---|
| `amd-w-minipc` | `10.10.0.200` | Talos control plane, schedulable |
| `intel-w-desktop` | `10.10.0.201` | Talos worker, a libvirt VM on station |
| `intel-w-lenovothinkpad` | `10.10.0.202` | Talos worker on a ThinkPad; its disk is in Longhorn |
| Station | `10.10.0.204` | the Omarchy desktop: runs the worker VM, serves bulk storage and backups over NFS |
| Proxmox | `10.10.0.2` | hypervisor for the network VMs |
| OPNsense | VM 100, `10.10.0.1` | routing, segments, DHCP, DNS forwarding. OFFICE is empty and pending removal |
| Home Assistant | VM 102, `10.10.0.52` | automations, dashboards, the house |
| Solar Assistant | Raspberry Pi, `10.10.0.105` | Growatt inverter over USB, MQTT out |
| Pi-hole | LXC 101, `10.10.0.106` | DNS filtering, the only resolver handed out |
| Image cache | LXC 103, `10.10.0.203` | pull-through cache of every container image, for internet outages |
| MikroTik hEX | `10.10.0.100` | LAN/IoT switching, VLAN 30 |

Every app is served as `*.eduuh.com` through the cluster's ingress, including
the boxes outside it (Proxmox, Pi-hole, Home Assistant, OPNsense) via
reverse-proxy Services in `cluster/apps/external-hosts.yaml` and
`cluster/apps/firewall.yaml`. Tailscale is how the house is reached from
outside, with OPNsense as the subnet router.

The segments are enforced, not assumed. `network/verify-isolation.sh` runs from
inside a segment — a network namespace with a real DHCP lease and no second
route out — and asserts on exit codes rather than on the shape of command
output. Both directions are checked: that the segment works, and that it can
reach nothing else.

---

## Where things live

| Path | What |
|---|---|
| `cluster/` | Flux source of truth — apps, monitoring, networking, security, storage. Changes here deploy. |
| `provisioning/` | Talos machine configuration and per-node patches |
| `network/` | the devices outside the cluster: backup snapshots, collectors, guards and their deploy scripts |
| `network/homeassistant/` | automations, templates, scripts, dashboard — the versioned copy of what is on the appliance |
| `network/plain/`, `network/secrets/` | device config snapshots, SOPS-encrypted (`git diff` decrypts `plain/`) |
| `tailscale/policy.hujson` | tailnet ACLs, applied by `.github/workflows/tailscale.yml` on merge |
| `docs/` | design and operations notes, indexed in `docs/README.md` |
| `scripts/` | `homelab-env.sh` (credentials for `kubectl`, `talosctl`, `sops`) and check scripts |
| `setup-flux-secrets.sh` | one-time: gives Flux the age key |
| `export-kubeconfig.sh` | old name for `scripts/homelab-env.sh`, zsh only |

The Home Assistant directory exists because the appliance is the only place that
config lives otherwise, and its UI is the only thing that can read it. A rebuilt
instance restores from here.

`power_guard.py` deliberately runs on the hypervisor rather than in Home
Assistant: Home Assistant is a VM on the machine being shut down, and a guard
that dies with the thing it guards is not a guard.

---

## Secrets

App and cluster secrets live in 1Password (vault `homelab`) and reach the
cluster through External Secrets — see `cluster/README-SECRETS.md`.

SOPS with age covers the rest: the 1Password Connect bootstrap Secrets, Talos
configs, kubeconfig/talosconfig, and everything under `network/secrets/` and
`network/plain/`. The network configs are encrypted whole-file, because they are
not YAML and there is no useful structure to preserve — an OPNsense `config.xml`
is sensitive more or less throughout.

Never commit `keys.txt`. It is in `.gitignore`, and it is the one file that
makes all of the above readable.

## Docs

<!-- workspan:blog:start -->
- [Alerts That Wake the Right Person](https://eduuh.com/blog/who-gets-woken) — One notify call in Home Assistant reached every phone in the house, which was right for a dying battery and wrong for everything else. Routing by severity, a watchdog for a phone that goes quiet, and how the cluster's own alerts finally reach me.
- [Deploying From My Laptop Without Breaking GitOps](https://eduuh.com/blog/deploy-from-laptop-without-breaking-gitops) — My apps reached the homelab only through a pull request, CI and GHCR, which took anything from eight minutes to three hours. A local deploy script, a guard for database migrations, and a private registry inside the cluster got it down to under a minute, and every deploy is still a git commit.
- [Home Assistant on a Segmented Network](https://eduuh.com/blog/home-assistant-network) — Home Assistant lives on my trusted VLAN and the things it controls live on IoT. Getting a Zigbee stick, device discovery and the network's own health across that line took a USB id, an mDNS repeater I'm only half happy with, and fourteen MQTT entities.
- [Homelab Hardware](https://eduuh.com/blog/homelab-hardware) — The three mini PCs I bought for a Kubernetes homelab, what they cost, and what is left of them now.
- [Is My Homelab Busy?](https://eduuh.com/blog/homelab-activity-dashboard) — My dashboard was good at telling me every app was up. It was bad at telling me what the machines were doing. So I built four static pages behind nginx that read Prometheus, and switched Glance off eight minutes after they went live.
- [Letting the Grid Carry the Washing Machine](https://eduuh.com/blog/inverter-grid-assist) — I had Home Assistant switch my inverter to the grid whenever the house pulled hard, so the battery could sit out the washing machine. The inverter lied about one mode, another mode's name lied about what it did, and a thermostat flapped the transfer relay all day.
- [Longhorn: distributed storage for my homelab](https://eduuh.com/blog/longhorn-distributed-storage) — How I use Longhorn for distributed block storage across my Kubernetes homelab. Replication, disk tags, GitOps management, and what happens when a node disappears.
- [My Home Lab](https://eduuh.com/blog/my-home-lab) — A tour of my Kubernetes homelab on Talos Linux with GitOps and full observability.
- [Opnsense - Firewall](https://eduuh.com/blog/opnsense-firewall) — The rules that seal my IoT segment, in the order they have to be written, and the two that look redundant until you understand what they are for.
- [Pi-hole DNS on OPNsense with Kea and Unbound](https://eduuh.com/blog/pihole-opnsense-kea-unbound) — How DHCP points my LAN and IoT segments at one Pi-hole, which asks Unbound on OPNsense, which asks Quad9 over TLS. The Kea checkbox, the firewall rule order and the dnsmasq lines that make it work.
- [The Checks That Lied](https://eduuh.com/blog/checks-that-lied) — I segmented my network, wrote tests to prove it, and watched the tests pass while measuring nothing at all. Then the same disease turned up in my home automation, and left a freezer switched off for thirteen hours in a house full of green ticks.
- [What Pi-hole Does on My Network](https://eduuh.com/blog/my-pihole-config) — Every device on my LAN and IoT segments that takes DNS from DHCP asks one Pi-hole. In a day that was 67,716 lookups from 29 clients. It blocked 6,500, and only one ad server made its top ten. It also answers *.eduuh.com differently inside the house, and passes what it can't answer to Unbound, which asks Quad9 over TLS.
- [What the Model Can See](https://eduuh.com/blog/home-assistant-mcp) — Home Assistant's MCP server let Claude read my house, but only the entities exposed to Assist. On a fresh install that was five, none of them about power. So I picked nineteen by hand and put the list in git. Then the list drifted, and git didn't notice.
- [Wiring Home Assistant Into My Solar Inverter](https://eduuh.com/blog/home-assistant-solar-inverter) — A Growatt inverter, a Raspberry Pi running Solar Assistant, and Home Assistant on Proxmox. Bridging them took an MQTT broker, a form that silently discarded everything I typed, and a decision to keep the link read-only. Then it stopped watching the house and started switching it off.
<!-- workspan:blog:end -->
