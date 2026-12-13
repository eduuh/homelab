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
    ┌──────────────┬───┴──────────┬──────────────┐
 TRUSTED         IOT            OFFICE          VPN
 10.10.0.0/24    10.30.0.0/24   10.20.0.0/24    WireGuard slice
    │
    ├── Kubernetes: amd-w-minipc 10.10.0.200 (worker intel-w-laptopvm is on OFFICE, 10.20.0.50)
    └── Proxmox 10.10.0.2: OPNsense, Pi-hole, Home Assistant
```

| Host | Where | What |
|---|---|---|
| `amd-w-minipc` | `10.10.0.200` | Talos control plane, schedulable |
| `intel-w-laptopvm` | `10.20.0.50` (OFFICE) | Talos worker, a libvirt VM on the Omarchy desktop |
| Proxmox | `10.10.0.2` | hypervisor for the network VMs |
| OPNsense | VM 100, `10.10.0.1` | routing, four segments, DHCP, DNS forwarding |
| Home Assistant | VM 102, `10.10.0.52` | automations, dashboards, the house |
| Pi-hole 1 | Raspberry Pi, `10.10.0.105` | DNS filtering; also runs Solar Assistant (Growatt inverter over USB, MQTT out) |
| Pi-hole 2 | LXC 101, `10.10.0.106` | DNS filtering |
| MikroTik hEX | `10.10.0.100` | LAN/IoT switching, VLAN 30 |

Every app is served as `*.eduuh.com` through the cluster's ingress, including
the boxes outside it (Proxmox, Pi-holes, Home Assistant, OPNsense) via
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
| `tailscale/`, `tailscale-acl.hujson` | tailnet ACLs |
| `docs/` | design and operations notes, indexed in `docs/README.md` |
| `setup-*.sh`, `export-kubeconfig.sh` | bootstrap and access scripts |

The Home Assistant directory exists because the appliance is the only place that
config lives otherwise, and its UI is the only thing that can read it. A rebuilt
instance restores from here.

`power-guard.sh` deliberately runs on the hypervisor rather than in Home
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
- [Homelab Hardware](https://eduuh.com/blog/homelab-hardware) — The three mini PCs I bought for a Kubernetes homelab, what they cost, and what is left of them now.
- [Longhorn: distributed storage for my homelab](https://eduuh.com/blog/longhorn-distributed-storage) — How I use Longhorn for distributed block storage across my Kubernetes homelab. Replication, disk tags, GitOps management, and what happens when a node disappears for nine days.
- [My Home Lab](https://eduuh.com/blog/my-home-lab) — A tour of my Kubernetes homelab on Talos Linux with GitOps and full observability.
<!-- workspan:blog:end -->
