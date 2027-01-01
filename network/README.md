# Network configuration backups

Snapshots of every device that carries network state, committed to git so a
rebuild is a restore rather than an archaeology exercise.

The homelab spent a full day down because of *stale config nothing reported as
an error* — a DHCP reservation left over from a retired subnet, a Pi-hole
pointing upstream at a router that no longer existed, a DNS entry for a network
that had been renumbered. None of it showed up in a UI. All of it would have
shown up in a diff. That is what this directory is for.

## Layout

| Path | Contents | Committed as |
|---|---|---|
| `backup.sh` | the collector | script |
| `hosts.env` | device inventory — addresses and usernames only | plaintext |
| `plain/` | derived, human-readable views with secrets stripped | **SOPS-encrypted** |
| `secrets/` | raw device configs | **SOPS-encrypted** |

`plain/` is the part you read. `secrets/` is the part you restore from.

`plain/` is sealed too because the repo is public: on their own the views hold
no passwords, but together they are a complete map of the network - firewall
rules, every device's MAC and reservation. `git diff` still
shows them as text once `./network/install-hooks.sh` has registered the `sops`
diff driver and the age key is on the machine. Without the key the diff is
ciphertext, the same as `secrets/`.

## Usage

```bash
./network/backup.sh              # every reachable device
./network/backup.sh opnsense     # one device
./network/backup.sh proxmox pihole
```

Then review and commit:

```bash
git diff network/plain/          # what actually changed
git add network/ && git commit -m "chore(network): snapshot config"
```

Run it **before and after** any change you might need to undo. The diff between
two snapshots is the change record.

## Why secrets are encrypted

`/conf/config.xml` from OPNsense contains user password hashes, the web GUI TLS
private key, IPsec pre-shared keys and any API tokens. A MikroTik
`/export show-sensitive` contains the wireless PSK. These are encrypted with the
repo's existing age recipient (see `.sops.yaml`) before they are written into
the working tree — `backup.sh` pipes them straight through `sops`, so the
plaintext never touches disk.

Encryption needs only the public recipient, so backups run on any machine.
Decryption needs the age private key:

```bash
source scripts/homelab-env.sh
sops --decrypt --input-type binary --output-type binary \
  network/secrets/opnsense-config.xml > /tmp/config.xml
```

## Local setup

```bash
./network/install-hooks.sh      # idempotent; run once per clone
```

Installs the pre-commit hook that refreshes the snapshot on every commit, and
registers the `sops` merge driver that `.gitattributes` refers to. Neither can
be shipped by the repo alone — git will not run a hook straight out of a tracked
directory, and it deliberately refuses to take a merge driver from a cloned file
because the setting names a command to execute.

### Why sealed files need a merge driver

sops picks a fresh random nonce on every encryption, so sealing the *same*
plaintext twice produces byte-different ciphertext. Two branches whose
pre-commit hooks both snapshot the network after the same device change will
therefore always collide, and git — seeing two unrelated binary blobs — calls it
a conflict. That happened between #110 and #111.

It is also a conflict you must not resolve by eye. Both sides are ciphertext, so
"take ours" and "take theirs" look equally arbitrary, and one of them can quietly
throw away a real firewall or DNS change.

`network/sops-merge.sh` does the only honest thing: decrypts both sides and runs
the three-way merge on the plaintext.

| Situation | Result |
|---|---|
| both sides decrypt the same | nonce churn — keep ours, no conflict |
| only one side changed the config | take that side |
| both changed it, differently | a real conflict, handed back to you |
| either side will not decrypt | refuse, and say why |

That last row is the one that matters most. An earlier version of the driver
piped sops straight into `shasum`; a failed decrypt writes nothing, `shasum`
hashes the empty stream quite happily, and every failure then compared equal to
every other failure. It "merged" deliberately corrupted ciphertext and exited 0.
It now checks sops' own exit status, and a file it cannot read is a conflict
rather than a silent overwrite.

## Restoring

**OPNsense** — decrypt as above, then either upload via
*System → Configuration → Backups → Restore*, or from a shell on the box:

```bash
cp config.xml /conf/config.xml
configctl firmware restart   # or reboot
```

Restoring `config.xml` restores everything: interfaces, VLANs, firewall rules,
DHCP, DNS, users, certificates.

**Proxmox** — `plain/proxmox.txt` holds `/etc/network/interfaces` verbatim plus
every `qm config` / `pct config`. Re-create guests with `qm create` / `pct
create` from those, and paste the interfaces file back followed by `ifreload -a`.

Every `plain/` file is sealed, so decrypt it first, the same way as `secrets/`:
`sops -d --input-type binary --output-type binary network/plain/proxmox.txt`.

**MikroTik** — `plain/mikrotik.rsc` (decrypted) is a RouterOS script. Restore with:

```
/import file-name=mikrotik.rsc
```

Use the encrypted `secrets/mikrotik-full.rsc` instead if you need the wireless
PSK to come back with it.

## Authentication

SSH public key throughout — no passwords live in this repo or in the script.
One-time setup per device:

```bash
ssh-copy-id root@10.10.0.1     # OPNsense (enable SSH first, see below)
ssh-copy-id root@10.10.0.2     # Proxmox
```

OPNsense needs SSH switched on at *System → Settings → Administration → Secure
Shell*: enable the server, permit root login, permit password login (for the
initial key copy), and set **Listen Interfaces to LAN only** so the service is
never exposed on WAN or on an untrusted VLAN.

Having a shell on the firewall is not a convenience. Every long outage in this
lab traced back to debugging blind through a console that could not be read.

### Keys live in 1Password

Private keys belong in 1Password, not in `~/.ssh/` and never in this repo. The
1Password SSH agent (`~/.1password/agent.sock`, already the `IdentityAgent`
for `Host *`) signs on your behalf after you approve the prompt, so the private
half never reaches disk. The repo holds only **public** keys, in
`network/keys/`, which is what lets any machine with the agent reach a device.

The device items live in the `homelab-ops` vault, out of reach of the cluster
(see `cluster/README-SECRETS.md`). Agents and `backup.sh` sign through the tmpfs
agent `scripts/homelab-env.sh` loads, with no prompt. Interactively, the 1Password
agent only serves vaults
listed in `~/.config/1Password/ssh/agent.toml`, so each machine needs:

```toml
[[ssh-keys]]
vault = "Private"

[[ssh-keys]]
vault = "homelab-ops"
```

| 1Password item (vault `homelab-ops`) | What it is |
|---|---|
| `MikroTik Router SSH (homelab)` | SSH key for `admin` on the hEX - public half is `network/keys/mikrotik-hex.pub` |
| `MikroTik hEX (homelab)` | the hEX `admin` password (WebFig / Winbox only - SSH is key-only, `password-authentication=no`) |
| `MikroTik Router` | older login, kept for the RB2011 |
| `OPNsense SSH (homelab)` | SSH key for `root@10.10.0.1` - public half is `network/keys/opnsense.pub` |
| `Proxmox SSH (homelab)` | SSH key for `root@10.10.0.2` - public half is `network/keys/proxmox.pub` |
| `sops-age-key` | the SOPS age key the repo encrypts to (`age1sv5n…`), read by `scripts/homelab-env.sh` |
| `sops-age-key-old` | an **older, different** age key (`age123qz…`) - it does not decrypt this repo |

```bash
ssh -o IdentitiesOnly=yes -i network/keys/opnsense.pub root@10.10.0.1
ssh -o IdentitiesOnly=yes -i network/keys/proxmox.pub  root@10.10.0.2
```

**OPNsense: add keys through the Edit User dialog, not the API.**
`/api/auth/user/set` stores the key in `config.xml` and answers `saved`, but sshd
keeps refusing it - only the dialog's Save writes `/root/.ssh/authorized_keys`.

Still outside 1Password: the RB2011 key (`id_rsa_mikrotik`), and the older keys
already on OPNsense and Proxmox root (labelled `root@firewall` and with the
noreply address). The exception that has to stay a
file is Proxmox's own keys for the 07:00 `nethealth` cron - an unattended job
on a headless host has no agent and nobody to approve a prompt.

### Getting into the MikroTik hEX

The hEX (RB750Gr3) is the LAN/IoT switch behind OPNsense. One cable from
OPNsense carries both networks; the hEX splits them onto ports with VLAN
filtering on `bridgeLocal`. Its address, `10.10.0.100`, is static on the hEX since
2026-12-24 (gateway `10.10.0.1`, DNS `10.10.0.106`; its DHCP client is disabled).
Keep the Kea reservation: `.100` is inside the DHCP pool, and the reservation
stops Kea giving it to something else.

```
Huawei ONT ── OPNsense WAN (Proxmox nic1, passed through)
              OPNsense LAN vtnet0 (untagged) + IOT vlan01 (VLAN 30 tagged)
                 └─ Proxmox nic2 / vmbr0 ── unmanaged switch ── hEX ether1 (trunk)
```

The unmanaged switch between OPNsense and the hEX passes the VLAN 30 tags
through untouched, so both networks still arrive on one cable. It does not
enforce them: its other ports are plain LAN, and tagged IoT frames reach them
too (LAN devices ignore them). Isolation only holds on the hEX IoT ports.

| hEX port | Network | Bridge port |
|---|---|---|
| `ether1` | **trunk (uplink from the switch)**: LAN untagged + VLAN 30 tagged | `pvid=1`, admit-all |
| `ether3` | **trunk** (spare uplink): LAN untagged + VLAN 30 tagged | `pvid=1`, admit-all |
| `ether2` | LAN | `pvid=1`, untagged only |
| `ether4`, `ether5` | IoT `10.30.0.0/24` (Kea on OPNsense `vlan01`) | `pvid=30`, untagged only |

An uplink in a LAN-only port fails quietly: LAN works, but the port drops the
tagged VLAN 30 frames, so IoT devices get no lease. If IoT dies after recabling,
check which port the hEX learns OPNsense's MAC (`BC:24:11:BE:CA:1D`) on with
`vid=30` - that port must be in VLAN 30's `tagged` list.

All ports have `ingress-filtering=yes`, and the switch chip keeps hardware
offload with VLAN filtering on. Checked 2026-11-30: a VLAN 30 client on the
hEX took `10.30.0.100` from OPNsense. To move a port between networks change
its `pvid` and its membership in `/interface bridge vlan` (VLAN 30 `untagged`).

Never cable the ONT into the hEX while OPNsense's WAN also hangs off it: with
every port on one bridge, OPNsense's WAN DHCP request reaches its own LAN and
Kea answers it (it took `10.10.0.101`), so WAN and LAN share a subnet and
nothing routes.

```bash
ssh -o IdentitiesOnly=yes -i network/keys/mikrotik-hex.pub admin@10.10.0.100
```

If its address is unknown (after a reset it has none on the LAN until DHCP
answers), it still has an IPv6 link-local address derived from the bridge MAC
`04:f4:1c:db:b6:f2`: `ssh ... 'admin@fe80::6f4:1cff:fedb:b6f2%<iface>'` from any
host on the same wire.

Approve the 1Password prompt that appears. Two things in that command matter:

- **`-i` points at the `.pub` file.** With an agent, `-i` only selects *which*
  key to use; ssh asks the agent to sign with the matching private key.
- **`IdentitiesOnly=yes`.** Without it ssh offers every key in the agent in
  turn, and RouterOS can close the connection before it reaches the right one.
  It shows up as `Permission denied (publickey,password)` with no sign that
  the right key was never tried.

If nobody is at the machine to approve the prompt, the signature is never made
and the login fails the same way - with no error mentioning 1Password.

Optional, so plain `ssh hex` works - add to `~/.ssh/config`:

```
Host hex
  HostName 10.10.0.100
  User admin
  IdentityFile <repo>/network/keys/mikrotik-hex.pub
  IdentitiesOnly yes
```

**Installing the key on a reset router.** A reset hEX has `admin` with a blank,
expired password and no keys. The expired password still runs commands, so the
key can go in before a password is set:

```bash
ssh -o PubkeyAuthentication=no admin@<hex-ip> \
  "/user ssh-keys add user=admin key=\"$(cat network/keys/mikrotik-hex.pub)\""
```

Then set a password interactively (log in without the key and RouterOS
forces the change), generated in and saved to the `MikroTik Router` item.

A reset also regenerates the router's host key, so ssh refuses with
`REMOTE HOST IDENTIFICATION HAS CHANGED`. That is expected after a reset - clear
it with `ssh-keygen -R <ip>`. At any other time, stop and find out why.

### Image cache

Proxmox LXC 103 (`10.10.0.203`) runs zot as a pull-through cache for the cluster's
nodes. `deploy-image-cache.sh` creates and updates it from `image-cache/`; nothing
in it is backed up, because all of it can be downloaded again. Why, how to test it
and how to roll it out: `docs/reboot-resilience.md`, workstream 3.

Its nftables rules let in only the nodes and Proxmox. It serves private
`ghcr.io/eduuh` images without a login, so a new node must be added to
`image-cache/nftables.conf`, and nothing else should be.

### Inverter container

Proxmox LXC 104 (`10.10.0.205`) can read the inverter over USB instead of Solar
Assistant. `deploy-inverter-lxc.sh` creates and updates it. The programs that read the
inverter and the batteries are in [eduuh/inverter-view](https://github.com/eduuh/inverter-view/tree/master/reader);
`inverter-view.sh` says which commit of them is installed. It
serves Prometheus on `:9105/metrics` (`inverter_*`) and publishes Solar
Assistant's MQTT topics to the broker, mosquitto in the same container
(`10.10.0.205:1883`, user `homeassistant`, moved off the Pi on 2026-12-27).
Home Assistant, `power_guard.py`, `net-mqtt.sh` and the cluster's
`solar-mqtt-exporter` all use it.

Home Assistant can change **output source priority** and **charger source
priority** through it, with the same entities as before, so the automations in
`homeassistant/automations-inverter.yaml` need no edits. A change takes up to
about 10 seconds, and is read back from the inverter: the entity shows what it
really has. The other inverter controls in Home Assistant do nothing while it has
the cable.

The same settings can be changed on sun.eduuh.com, on each inverter's Inverter tab, after the
eduuh.com sign-in. `cluster/monitoring/solar-settings.yaml` asks over MQTT and answers once the
inverter reports the change. On the SRNE the charges at which it switches off (5 to 15%), moves
to the grid and goes back to the battery can be changed too. The limits are in
`inverter_bridge.py`. Home Assistant's automations also change the Growatt's output priority, so
a change there may not stay.

Without `--control` in the unit it is read-only. It announces its own
sensors and counts the kWh totals itself, from 0 at each start, so Home Assistant
and sun.eduuh.com need nothing from Solar Assistant. The solar forecast is gone.

Moving the cable from the Pi to Proxmox:

1. Once: Home Assistant's Zigbee stick has the cable's USB ID, and the VM claims
   its stick by that ID. Pin it to its port instead. Zigbee drops for a moment.

   ```bash
   lsusb -t                        # on Proxmox: the stick is Bus 001, Port 003
   qm set 102 --usb0 host=1-3      # keep the stick in that port from now on
   ```

2. Run `deploy-inverter-lxc.sh`. The container waits for the cable.
3. Check the inverter is on `Solar/Battery/Utility` and `Solar only`: whatever it is
   set to stays set.
4. On the Pi: `sudo systemctl stop influx-bridge`. Move the cable. udev finds it by
   serial number and hands it to the container within seconds.
5. `curl -s http://10.10.0.205:9105/metrics | grep inverter_up` says 1.

The container starts at boot with or without the cable: `inverter-detach.service`
drops the device from its config when the cable is absent, and plugging it in
puts it back.

Going back: put the cable back in the Pi, then `sudo systemctl start influx-bridge`
there.

**Changing output priority can cut the power.** On 2026-12-28 going from
`Utility first` back to `Solar/Battery/Utility` rebooted Proxmox, with the firewall
and Home Assistant on it, and the Pi. The cluster's nodes stayed up.

#### The batteries

`battery_reader.py` runs in the same container and reads each SRNE
SR-EOS02B-24 over the battery's own USB port: charge, current (positive is
charging), voltage, every cell, temperatures and cycles, as `battery_pack_*` on
`:9106/metrics`. One cable reads both, over the BAT-OUT to BAT-IN cable between
them. It can only ask for readings. They are not on MQTT, so that `power_guard.py`
cannot mistake them for the inverter's. The Batteries tab on sun.eduuh.com shows them
and compares them with the inverter.

1. Run `deploy-inverter-lxc.sh`. It restarts the broker and the bridge.
2. Plug the battery's USB cable into Proxmox. The container restarts once, a few
   seconds without the broker.
3. `curl -s http://10.10.0.205:9106/metrics | grep 'battery_pack_up{'` says 1 twice.

Its USB chip, a CH340 (`1a86:7523`), has no serial number, so it is found by its chip:
any other CH340 plugged into Proxmox that is not in `solar.toml` is taken for it.

The 280 Ah SR-EOS08B-24, battery 3, is on the SRNE inverter and is read on the Solar
Assistant Pi: `pi/battery-reader.service` runs the same program with `--protocol modbus`,
because that battery answers only Modbus. `deploy-pi.sh` installs it. It serves
`http://10.10.0.105:9106/metrics`. Keep its cable in the same USB port of the Pi. Whether
its current is positive while charging, like the others', is still to be checked under load.

The SRNE inverter itself, HF2440S130-H, is `srne` in `solar-view/config.json`.
Since 2027-01-01 it is inverter 2 in `solar.toml`, on `http://10.10.0.205:9107/metrics` and on MQTT
as `inverter_2`, `battery_2` and `total_2`. Prometheus and sun.eduuh.com take only its `inverter_*`:
the `solar_*` from MQTT are the Growatt's.
Its cable has the batteries' chip and no serial number, so keep it in the same USB port of
Proxmox: in any other it is taken for a battery. About one answer in five is damaged; the
reader asks again. It hears its battery over RS485: pins 7 and 8 at the inverter's end, with
`E21B` (BMS protocol) 7 and `E002` (Ah) 280. When that link fails it reports fault 58 and guesses
the charge, far too low, so none is published then, and `power_guard.py` says `blind`. Its output
priority reads 3, which SRNE's documents do not name.

#### More inverters and batteries

`solar.toml` holds what is particular to this house: the broker, the container's address,
and every USB cable. To set up a solar page without the rest of this repo, on Docker, Linux
or Proxmox, see [inverter-view's guide](https://github.com/eduuh/inverter-view/blob/master/install/README.md). For another house with this repo, copy `solar.example.toml`. It lists any number of inverters in the house, and any number
of battery cables on each. The rest follows from it. Only Growatt SPF inverters, SRNE
inverters of one phase (`make = "srne"`) and SRNE batteries can be set up in it.

1. **Before plugging in** a second battery, or anything else with a CH340: run
   `deploy-inverter-lxc.sh --list` and change the first battery's `usb` from `chip:` to the
   `port:` it shows. Deploy. From then on that cable stays in that port.
2. Plug the new cable in and run `--list` again. It shows each cable, what it is used as
   now, and the `usb` line for it.
3. Add it to `solar.toml`, at the end: batteries are numbered in this order, and their
   history goes by that number.
   - An `[[inverter]]` gets the next `number` and a free `metrics_port`. Add that port in
     `cluster/monitoring/inverter-bridge.yaml`, and for an SRNE in `solar-history/scrape.yaml`. `battery_kwh` is 0 when it shares the
     batteries of another. `feeds_servers` is true when the servers can be on it.
   - A `[[battery]]` says which `inverter` it is on, and how many `packs` its cable reads.
4. For another inverter, add an entry to `systems` in
   `cluster/monitoring/solar-view/config.json`: a copy of the house's with its own `id` and
   `name`, its number as `inverter`, and as `since` its first full day. sun.eduuh.com then
   shows each by itself, and all of them added up.
5. Run `deploy-inverter-lxc.sh`. The broker restarts.
6. If its `feeds_servers` is true, once it is read: `deploy-power-guard.sh --stage`, then
   without `--stage`. It does not switch unless it can read every inverter it watches.

A second Growatt is `inverter_2`, `battery_2` and `total_2` on MQTT, and a device of its own in
Home Assistant. `power_guard.py` watches each inverter with `feeds_servers`, and shuts the
servers down when any one of them has no grid and a nearly flat battery, except one that carries
under 30 W while another carries more: the servers are not on it. If inverter 2 stops,
`InverterReadingsStopped` fires, and sun.eduuh.com says so and leaves it out of the power now.

Its output may only be joined to the first one's when Growatt says both models can run in
parallel. Otherwise give each its own circuits.

### Known gaps

Every device in `hosts.env` is now collected. What is still *not* in here:

- **Proxmox is a derived view, not a restorable file.** `/etc/pve` — storage.cfg,
  user.cfg, firewall rules — is never sealed. Rebuilding the host means
  re-creating guests from `plain/proxmox.txt` by hand rather than restoring a
  config the way OPNsense and MikroTik can be restored.
- **The guest backups survive a disk, not the house.** Two vzdump jobs now run
  daily to two different machines — 10:00 to `local` on the Proxmox system NVMe,
  11:00 to `pve-dump-alt`, NFS on station's 2TB HDD (moved from 03:00/04:30 on
  2026-12-19 so they run on solar, not the battery; Longhorn's 10:00 backup
  shares that HDD, hence the hour apart) — so losing either disk or
  the Proxmox board still leaves a full copy of OPNsense, Pi-hole 2 and Home
  Assistant. Both are in the same house; there is no off-site copy.
- **Home Assistant has no sealed state.** No database, no `secrets.yaml`, no
  add-on state — `plain/homeassistant.txt` records the shape only. HA's own
  nightly backup is still the only thing that can actually restore it.

### Second backup disk

```
Proxmox
NVMe     1TB   pve-root (/) + pve-data thinpool: every VM disk
                 /var/lib/vz/dump        <- vzdump 10:00, keep-last=2
NVMe     1TB   (removed 2026-12-20 for another node, see "Shared disk" below)

station (10.10.0.204)
sda      2TB   /srv/k8s-bulk/longhorn-backup, bind-mounted at /srv/longhorn-backup
                 backupstore/            <- Longhorn, NFS-exported to the nodes
                 pve-dump/dump/          <- vzdump 11:00, keep-last=2
```

Moved from the second NVMe to the HDD on 2026-12-13 to free that NVMe, and
the HDD from Proxmox to station on 2026-12-14. Proxmox mounts the whole
`/srv/longhorn-backup` export as NFS storage `pve-dump-alt`
(`/mnt/pve/pve-dump-alt`) with `content-dirs backup=pve-dump/dump`, so the
dumps keep their old path and nethealth reads `backupstore/` through the same
mount. On station the fstab bind line carries
`x-systemd.requires-mounts-for=/srv/k8s-bulk` and every export
`mountpoint=`, so with the disk missing nothing is exported and an NFS
storage is offline rather than writing into an empty directory.

The rest of this section describes the dir storage this used to be, on
Proxmox's own disk; it still applies if the dumps ever move back.

Before this, every VM disk *and* every backup of those VMs sat on nvme0n1. One
NVMe failure would have taken OPNsense, Pi-hole 2 and Home Assistant along with
the backups that were supposed to bring them back, while the second disk sat at
4% used.

Two details in that storage definition are load-bearing:

- **`is_mountpoint /srv/longhorn-backup`.** Without it, a boot where the backup
  disk fails to mount would let Proxmox recreate `pve-dump/` on the root filesystem
  and write the "second copy" straight back onto the disk it exists to survive —
  reporting success the whole time. With it, the storage is simply offline.
- **`chmod o+x /srv/longhorn-backup`.** Backing up the *unprivileged* Pi-hole
  container runs `tar` inside a user namespace as uid 100000, which has none of
  root's ability to ignore directory permissions. The mount is
  `drwxrwx--- nobody:nogroup` for the NFS export, so the mapped uid could not
  even traverse it and the backup died with `Cannot open: Permission denied`.
  The traverse bit alone fixes it — no read, no write, and `backupstore/` stays
  `drwx------`. Only container backups hit this; the two QEMU guests back up as
  root and would have succeeded, which is exactly how you end up with a job that
  looks fine and is quietly missing a guest.

Found by running the job rather than by reading the config: it was configured
correctly and failed anyway, and the only notification target is mail to root.

### Cluster bulk disk

```
station: sda  2TB SATA HDD (ata-ST2000DM008-2FR102_WFL3CRMW)
       /srv/k8s-bulk   <- ext4, label k8s-bulk, NFS-exported to the nodes, 10.10.0.200-202
         longhorn-backup/  <- the backup store above (not an nfs-bulk PVC)
```

Set up on station by `station-nfs.sh` (fstab, exports, ufw 2049 from the
nodes and Proxmox); `proxmox-hdd-move.sh` is the Proxmox half of the move.
Station is static at `10.10.0.204` on `br0` (set by `provisioning/desktop-vm.sh`)
because every client names it by IP; the Kea reservation stays so nothing else
is handed the address. It was DHCP until 2026-12-23: the night before, the ISP
router's DHCP leaked onto the LAN, station renewed onto `192.168.100.22`, and
NFS went with it.

Added to Proxmox 2026-12-12, wiped from an old TrueNAS ZFS pool (`hddstorage`). The
cluster's `nfs-bulk` StorageClass (`cluster/storage/csi-driver-nfs.yaml`)
makes one subdirectory per PVC here. Unreplicated and not backed up: bulk,
re-downloadable data only.

The fstab line has `nofail`, so a dead disk cannot stop Proxmox booting, and
each export carries `mountpoint=/srv/k8s-bulk`, so an unmounted disk is not
exported and nothing writes into the empty directory on the root filesystem.
The NVMe names do not match the table above on every boot; go by mountpoint.

On station the files are local at `/srv/k8s-bulk`. From elsewhere, use sshfs
(station's ssh listens on Tailscale only). NFS does not work from a machine
that reaches the LAN over Tailscale: OPNsense's subnet router SNATs it to
`10.10.0.1`, and a per-host export never matches.

### Shared disk

Retired 2026-12-20. The second NVMe (Samsung 990 PRO, serial S7LANS0YB14594Z)
held the household SMB share `smb://files.eduuh.com/shared`, which never held
data. The share, the `family` user, Samba (`smbd`/`nmbd` disabled), the
`/srv/shared` fstab line and the Pi-hole `files.eduuh.com` override are gone,
and the disk was wiped (`wipefs`) to move to another node.

### ThinkPad worker address

`10.10.0.202` belongs to `intel-w-lenovothinkpad`, the ThinkPad that was `homenode`.
Talos has no Wi-Fi, so Kea must reserve it for the **wired** MAC
(`00:2b:67:30:46:b5`). `.202` was first reserved for the laptop's Wi-Fi MAC: if
that entry is still there, edit it rather than adding a second one for the same
address, because one bad reservation can make Kea refuse its whole config.

`homelab.eduuh.com` pointed here for SSH to `homenode`. Talos has no SSH, so the
name is retired: remove its two `address=/homelab.eduuh.com/...` lines from the
Pi-hole's `misc.dnsmasq_lines` and its DNS-only A record from Cloudflare.

### NFS exports

Both exports live on the HDD in station, and `/srv/longhorn-backup` is a bind mount of a
directory on it, so the two would share a filehandle: mountd logs
`same filehandle ... using first` and a client asking for the backup share
can be handed the bulk share's root. Each export needs its own `fsid`
(`101` backup, `102` bulk): with only one set, mountd still logged the
collision on 2026-12-14 and resolved `k8s-bulk/<pvc>` inside the backup
share, so every nfs-bulk mount failed with ENOENT. `mountpoint=` keeps an
unmounted disk from exporting anything. Both are exported to the node IPs,
`10.10.0.200` and `10.10.0.201`; `/srv/longhorn-backup` also to Proxmox,
`10.10.0.2`, for the second vzdump copy.

## macOS note

`backup.sh` routes SSH through `nc` via `ProxyCommand`. On this laptop `ssh`
intermittently reports `no route to host` for hosts that are plainly reachable
(`nc -z` to the same port succeeds). The ProxyCommand sidesteps it and is
harmless on other platforms. If you see that error running SSH by hand:

```bash
ssh -o "ProxyCommand=nc %h %p" root@10.10.0.1
```

## Daily health monitoring

The network checks itself every morning without being asked.

```
Proxmox 10.10.0.2   07:00 cron  →  /usr/local/bin/nethealth
  always on                          writes /var/log/nethealth/YYYY-MM-DD.json
                                     ssh → OPNsense, ssh → MikroTik
                                     checks the Longhorn backupstore (NFS from station)
        │  any failure
        ▼
ntfy.sh/<topic>  →  push to the ntfy app on the phone
```

**The check runs on Proxmox on purpose.** A monitor that only runs when a laptop
lid is open cannot see the outage that happened at 3am, which is the one you
want to know about. Proxmox is the only machine here that is always on and can
reach every device.

**Only failures are reported.** A monitor that files "everything is fine" every
morning gets muted within a week, and then the one morning it matters gets muted
too. A push only goes out when at least one check fails.

**Why a push, and why from Proxmox.** The laptop job that used to collect these
(a `bn` job) went away with `bn`, and for months the failures sat in JSON nobody
read: Pi-hole 1 was down and the cluster dead for 80 days without one alert.
In-cluster alerting cannot cover that - it dies with the cluster.

The ntfy topic is the only secret (anyone who knows it can read the alerts). It
lives in `/etc/nethealth/ntfy-topic` (mode 600) and in the 1Password item
`ntfy.sh homelab alerts topic`; subscribe to it in the ntfy app.

| | |
|---|---|
| `nethealth-daily.sh` | the check. Runs on Proxmox, emits JSON, pushes failures to ntfy |
| `deploy-nethealth.sh` | ships it there and installs the cron entry. Idempotent |
| `ssh root@10.10.0.2 /usr/local/bin/nethealth` | run it now (pushes if anything fails) |

nethealth runs once a day and lives on Proxmox, so it cannot see Proxmox die.
The Solar Assistant Pi (`10.10.0.105`) covers that with Gatus, the every-minute
outside watchdog (`network/pi/`, `deploy-pi.sh`, UI `http://10.10.0.105:8090`).
Until 2026-12-27 it also ran the MQTT broker and read the battery level
`power_guard.py` acts on; both are now in Proxmox LXC 104 ("Inverter container").

Gatus names the Pi by IP. Its reservation was missing, so it moved to
`.110` and was recorded as removed (2026-12-24) while still running; readings
and the guard were blind until it was reserved again on 2026-12-27.

`deploy-inverter-bridge.sh` installs `inverter_bridge.py` on the same Pi: a
stand-in for Solar Assistant that publishes the same readings on the same topics,
and lets Home Assistant change output and charger source priority. It installs, it does not switch:

```bash
sudo systemctl start inverter-bridge   # Solar Assistant stops, the bridge takes the port
sudo systemctl start influx-bridge     # back to Solar Assistant
# change a mode by hand, whichever of the two is running
sudo python3 /opt/homelab/inverter_bridge.py --password-file /etc/inverter-bridge.pass --ask output "Utility first"
```

While the bridge runs, the other inverter controls in Home Assistant do nothing, the
kWh totals count from 0 again and the solar forecast pauses. A reboot, or the bridge failing repeatedly,
brings Solar Assistant back.

`network/health-report.sh` reads the firewall, Proxmox and the Pi with the
`homelab-health` key (`~/.ssh/homelab-health`, deliberately not in 1Password),
so status is readable when 1Password is locked. That key can run only
`network/health/homelab-health` (forced command, `restrict`, LAN/tailnet
only): no shell, no other commands, no forwarding. `deploy-health-key.sh`
installs it.

Results live on Proxmox in `/var/log/nethealth/`, not in this repo - daily
machine output would bury real config diffs in noise. Proxmox keeps 90 days.

### What it checks

Reachability of the firewall, the hEX, the Pi, Pi-hole and the internet; that every resolver
*actually answers* (including the IOT one); that a real DHCP lease can be taken
on VLAN 30; that no cleartext DNS leaves the WAN and DoT is still configured;
that nothing answers on the WAN address; that every MikroTik IoT port still has
`pvid=30`, `horizon=1` and `ingress-filtering=yes`; that no address referenced
in Kea's config is dead; and capacity on both hosts.

### Setup notes that cost time

- **OPNsense's root shell is `csh`.** It does not understand `2>/dev/null` and
  fails with *"Ambiguous output redirect"*. Every remote command has to be
  handed to `/bin/sh -c` explicitly. Without that, checks fail silently and read
  as a broken network rather than a broken check.
- **`wc -l` counts an empty pipeline as 1.** The cleartext-DNS check reported a
  leak every run until it counted matching packet lines instead. A monitor that
  false-alarms daily is one you stop reading.
- **RouterOS multi-line `:foreach` over ssh returns mangled output** — the port
  audit once reported `161126152142152` drifted ports. Fetch the values and
  compare them in shell.
- **Proxmox needs its own keys**: `id_ed25519` for OPNsense, and a separate
  `id_rsa_mikrotik` because RouterOS 6 rejects ed25519.
- **A bn job must exit 0 even when the network is broken.** bn reads non-zero as
  *"this job is broken"* — `cron-health` mints a repair task and dispatches an
  autonomous agent at the script. Report the network's state through
  `bn attn ingest --replace`; reserve non-zero for the script itself failing.
- **`ProxyCommand=nc %h %p` cannot live in a shell variable.** A
  backslash-escaped space does not survive word splitting in POSIX `sh`, so the
  option arrives as three shredded arguments and every copy fails silently.
  Hold ssh options in positional params and pass `"$@"`.

## Intrusion watch (netguard)

`nethealth` asks "is it working"; `netguard` asks "is anyone here who should
not be, and is any way in open". It runs on Proxmox from cron and pushes to the
same ntfy topic, only on change: a new device, a check going red, a fix.

| | |
|---|---|
| `netguard.sh` | the check |
| `deploy-netguard.sh` | ships it, pins the firewall host key, installs the cron entry |
| `ssh root@10.10.0.2 netguard unknown` | what it sees that is not approved |
| `ssh root@10.10.0.2 netguard approve [<id> [note]]` | approve one, or everything unknown |

The approved list and the house-specific config (`/etc/netguard/known`,
`/etc/netguard/netguard.conf`) live only on the host; this repo is public.

## Internet usage and speed tracking

```
Proxmox   */15 * * * *   netstats sample   ← reads counters, costs nothing
          05 7,19 * * *  netstats speed    ← active test, costs ~15MB

Laptop    ./network/netreport.sh [cycle|today|month|speed|YYYY-MM]
```

**Two modes because they have very different costs.** Reading interface
counters transfers nothing, so usage is sampled every 15 minutes. An active
speed test downloads a payload — at 20MB a test, four a day is 2.4GB/month
spent measuring the thing you are trying to conserve. So the test runs twice
daily on 10MB down / 5MB up: roughly 900MB a month, enough to spot a degrading
line without becoming a line item on the bill.

Data lands in `/var/log/netstats/YYYY-MM.csv` on Proxmox — one file per month,
so "how much did I use in June" is a single read and a year of history is
twelve small files.

### Two views, different questions

```
./network/usage.sh            # right now: totals since boot, per-segment
./network/usage.sh history    # plus OPNsense's own daily RRD archive
./network/netreport.sh        # day-by-day history that survives reboots
```

`usage.sh` reads live interface counters and RRD — instant, costs no bandwidth,
but resets when the firewall reboots. `netreport.sh` sums stored deltas, so its
history survives restarts. Use the first for "what is happening", the second for
"what did we use in June".

### Reading it

```
./network/netreport.sh           # current 30-day billing cycle, by day
./network/netreport.sh month     # this calendar month, by day, with a bar chart
./network/netreport.sh today     # today, by hour
./network/netreport.sh speed     # speed-test history + min/avg/max
./network/netreport.sh 2026-07   # any past month
```

It reports download, upload and total.

### Why deltas rather than raw totals

Interface counters reset on reboot and on `ifconfig` reconfiguration, and this
network reconfigures interfaces often. Each sample stores the *delta* since the
previous one, and a reading smaller than the last is treated as a reset rather
than negative traffic. Summing deltas survives resets; reading the raw total
does not.

### Gotcha worth remembering

`printf '%s' "$data" | python3 - args <<'PY'` does not work — stdin is already
carrying the heredoc, so `sys.stdin.read()` swallows the script instead of the
data. Pass the data as a file path argument.
