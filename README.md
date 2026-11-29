# Home Lab

Two generations of the same house, kept side by side.

The repo is called `kube-homelab` because it started as a Kubernetes cluster.
That cluster is gone. What runs the house now is a single Proxmox box, a
segmented network, and a solar system that Home Assistant can see and act on.
Both are in here: the current one because it is live, the old one because it
happened and the notes are worth keeping.

Nothing has been deleted to make room. If you are looking for the Talos and Flux
setup, it is exactly where it was.

---

## What is actually running

One Glovary mini PC running Proxmox, and the network around it.

```
                internet
                   │
            OPNsense (VM 100)  10.10.0.1
                   │
    ┌──────────┬───┴──────┬─────────────┐
 TRUSTED     IOT       OFFICE         VPN
 10.10.0/24  10.30.0/24  10.20.0/24   WireGuard slice
```

| Host | Where | What |
|---|---|---|
| Proxmox | `10.10.0.2` | the one physical machine |
| OPNsense | VM 100, `10.10.0.1` | routing, four segments, DHCP, DNS |
| Home Assistant | VM 102, `10.10.0.52` | automations, dashboards, the house |
| Pi-hole | LXC 101, `10.10.0.106` | DNS filtering |
| Solar Assistant | Pi 5, `10.10.0.105` | Growatt SPF/SPE inverter over USB, MQTT out |
| MikroTik RB2011 | `10.10.0.3` | switching, VLANs, WiFi |

The segments are enforced, not assumed. `network/verify-isolation.sh` runs from
inside a segment — a network namespace with a real DHCP lease and no second
route out — and asserts on exit codes rather than on the shape of command
output. Both directions are checked: that the segment works, and that it can
reach nothing else.

### Where things live

| Path | What |
|---|---|
| `network/` | everything that runs the house today |
| `network/homeassistant/` | automations, templates, scripts, dashboard — the versioned copy of what is on the appliance |
| `network/plain/` | config snapshots per device (SOPS-encrypted, readable via `git diff`) |
| `network/secrets/` | raw device configs, SOPS-encrypted (OPNsense carries password hashes and API tokens; the MikroTik export carries the wireless PSK) |
| `network/*.sh` | the collectors and guards, and their deploy scripts |
| `docs/network-plan.md` | how the segments are designed |

The Home Assistant directory exists because the appliance is the only place that
config lives otherwise, and its UI is the only thing that can read it. A rebuilt
instance restores from here.

`power-guard.sh` deliberately runs on the hypervisor rather than in Home
Assistant: Home Assistant is a VM on the machine being shut down, and a guard
that dies with the thing it guards is not a guard.

---

## The Kubernetes cluster (archived, not deleted)

Three mini PCs running Talos Linux, Kubernetes, and Flux, with Plex, Immich,
Nextcloud, Vaultwarden, Prometheus and the rest. It was real and it worked.

It came down for an unglamorous reason: the AMD node was rebuilt as a desktop
and the ACEMAGIC died, which left one machine. A single-node Kubernetes cluster
is a great deal of moving parts to justify, so Talos, Flux, Longhorn, MetalLB
and Cilium came down with it.

The manifests are unchanged and still readable:

| Path | What |
|---|---|
| `cluster/` | Flux-managed manifests — apps, monitoring, networking, security, storage |
| `provisioning/` | Talos machine configuration |
| `tailscale/`, `tailscale-acl.hujson` | tailnet ACLs, still in use |
| `docs/` | the cluster-era write-ups, indexed in `docs/README.md` |
| `setup-*.sh`, `export-kubeconfig.sh` | the bootstrap scripts, left at the root where the docs reference them |

Treat it as a record rather than a recommendation. Nothing in `cluster/` is
reconciling against anything today.

Tailscale is the exception that outlived the cluster — it is still how the house
is reached from outside, with OPNsense as the subnet router.

---

## Secrets

SOPS with age. `.sops.yaml` covers Talos configs, kubeconfig/talosconfig,
Kubernetes secrets under `cluster/`, and everything under `network/secrets/`.

The encryption is whole-file for the network configs, because they are not YAML
and there is no useful structure to preserve — an OPNsense `config.xml` is
sensitive more or less throughout.

Never commit `keys.txt`. It is in `.gitignore`, and it is the one file that
makes all of the above readable.
