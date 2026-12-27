# Home Assistant configuration

Home Assistant's UI writes automations into the appliance and nowhere else,
captured by nothing but HA's own backup. These files are the versioned copy: a
rebuilt instance can be brought back to the same behaviour, and a change shows
up in a diff.

## Why this exists in this shape

The first set of power automations was built one at a time, and looked at
together had a structural fault: **not one of them could reach anybody.**

```
mobile_app integrations                                  0
automation.power_battery_running_low  last_triggered =   2026-08-15T00:59 UTC
automation.power_grid_outage_restore  last_triggered =   None
```

The battery crossed 50% at 04:00 during a real outage. The automation fired
exactly as written, created a `persistent_notification`, and that rendered into
a browser tab nobody was looking at. The grid automation had never fired at all
— it used a `numeric_state` trigger and was created while the grid was already
down, so there was no crossing to detect. It was born inert.

Both faults are design faults, not bugs. Hence the rewrite.

## Files

**All of these are applied and live.** The two flawed originals are gone.

| File | What | Where it lands |
|---|---|---|
| `helpers.yaml` | episode state (booleans, datetime, number) | split per domain into `homelab/` + `!include` |
| `templates.yaml` | usable kWh, runtime remaining, grid status | `homelab/templates.yaml` + `!include` |
| `scripts-notify.yaml` | `script.power_notify` — the single delivery path | `scripts.yaml` |
| `rest-command.yaml` | the push to ntfy, critical alerts only | `homelab/rest_command.yaml` + `!include` |
| `automations-power.yaml` | 4 automations: episode, tiers, shedding, startup | merged into `automations.yaml` |
| `automations-solar.yaml` | 3 automations: surplus, stale inverter, daily summary | same |
| `automations-zigbee.yaml` | 1 automation: unusual usage on the Zigbee plugs | same |
| `recorder.yaml` | history retention: 365 days | `homelab/recorder.yaml` + `recorder: !include` |
| `exposed-entities.md` | what Assist and MCP can see | `.storage/homeassistant.exposed_entities` |

Order matters when reapplying: helpers and templates first, then the notify
script, then the automations that call them.

These were installed by writing the files through the VM's guest agent and
validating with `ha core check` before any reload — no browser needed. A backup
of what was there first sits in `.claude-backup-<timestamp>/` inside the config
directory.

## The delivery path

Everything alerts through `script.power_notify`, so how alerts are delivered is
one file rather than seven.

That indirection earned itself. The automations were written while no companion
app existed, and every alert landed only in the UI. When the app was installed
the script found `notify.mobile_app_sm_s918b` through `notify.notify` and all
seven started reaching the phone with **no change to any of them**.

Since 2026-12-27 only `critical` leaves Home Assistant, and it goes to the
**ntfy app**, not the companion app. Before that everything was pushed: 2,621
alerts in 30 days, 44 of them critical.

- `critical` — pushed to ntfy at urgent priority. Outage start, battery at 20%
  in an outage, the water pump running for 40 minutes, and Alertmanager alerts
  labelled `critical` while firing.
- `warning`, `info` — recorded in Home Assistant's notification list only.
  Outage end, 50%/30%, load shedding, plugs switched off, a quiet
  phone, and every cluster warning or "resolved".

To move an alert onto the phone, raise its severity where it is raised, not in
the script.

It publishes to ntfy.sh on nethealth's topic, not to our own `ntfy.eduuh.com`:
that server runs in the cluster and goes down with it. The topic is in the
appliance's `secrets.yaml` as `ntfy_critical_url`. If ntfy.sh does not accept
the message, it falls back to `notify.notify`, every companion app. The
`persistent_notification` always runs, so the UI keeps a record either way.

Whether an ntfy alert sounds during Do Not Disturb is up to the phone: allow
the ntfy app through in Android's Do Not Disturb settings.

## The battery constants

`templates.yaml` holds all three in one place, named rather than buried in
arithmetic:

| | | |
|---|---|---|
| `nameplate` | 5.1 kWh | two 2.56 kWh SRNE packs (see "Solar hardware") |
| `dod` | 0.81 | fraction the manufacturer rates as safely extractable |
| `cutoff` | 15% | the inverter's own `shutdown_battery_capacity` |

`power_guard.py` on the hypervisor does **not** duplicate these — it acts on
state of charge alone and never computes kilowatt-hours. What the two share is
only the meaning of the 15% cutoff and the 20% margin the guard leaves above it.

Applying both `dod` and `cutoff` is deliberately conservative: if the BMS
already reports SoC across the usable range, this under-states what is
available. Under-stating is the right direction to be wrong when the number
informs a decision about shutting servers down.

## Solar hardware

Read off the labels (Immich: inverter 2025-11-20, panel 2026-08-12), not
assumed. Solar Assistant's forecast was configured for a ~5 kW array; the real
array is half that.

| Part | What |
|---|---|
| Panels | 4 x Jinko **JKM625N-66HL4M-BDV**, bifacial N-type, 2382 x 1134 x 30 mm |
| Per panel (STC) | Pmax 625 W, Vmp 40.88 V, Imp 15.29 A, Voc 49.28 V, Isc 16.14 A |
| Wiring | 2S2P: two pairs of 2 in series, pairs paralleled by an MC4 Y-branch |
| Array (STC) | 2.5 kW, Vmp 81.8 V, Imp 30.6 A, Voc 98.6 V, Isc 32.3 A |
| Inverter | Growatt **SPF 3000TL HVM-24**, off-grid, 3000 VA / 3000 W, 24 V battery |
| Inverter PV input | **1 string**, MPPT 30-80 V DC, **max Voc 102 V DC**, max charge 50 A |
| Battery | 2 x SRNE **SR-EOS0EB-24** in parallel: each 25.6 V LiFePO4, 100 Ah, 2.56 kWh, max charge 100 A. Bank: 200 Ah, **5.12 kWh**, 200 A |

Online datasheets for the SPF 3000TL HVM-24 disagree with this unit's label
(one gives MPPT 60-115 V and Voc 145 V); this model has had revisions, so the
label is the authority.

- **Never put more than 2 panels in series.** A pair's STC Voc is 98.6 V
  against the 102 V limit, and Voc rises as panels cool (Jinko family sheet:
  -0.25 %/degC). 3S is ~148 V and 4S ~197 V: either destroys the PV input.
  Highest PV voltage Solar Assistant has sampled: 94.5 V (2026-07).
- **Solar Assistant's "Rated power (W)" is 2500** (was 5100 until
  2026-12-19). It drives `pv_power_predicted` and `pv_energy_remaining_today`.
  To change it: Configuration -> Devices -> Disconnect, edit, **press Enter**
  (the form saves on submit; Tab or clicking Connect discards the edit), then
  Connect and reload to confirm. Disconnecting pauses monitoring; the status
  shows "No response" for a few seconds after reconnecting.
- **Home Assistant's elevation is 0** (the default; never set).
- **`pv_*_2` is not a second input.** Solar Assistant creates PV2 sensors for
  the SPF family; this model has one string, so they read 0 forever.
- **The inverter's solar charger caps PV at ~1.15-1.2 kW; both pairs work.**
  Settled from Solar Assistant's raw data (2026-07-08 to 2026-12-19):
  - PV current held above one pair's Isc (16.1 A, 17.8 A bifacial) for
    20 minutes at a time: 20.4 A average at 52 V on 2026-07-29, 19.9 A on
    2026-07-30; 30.2 A at 40 V on 2026-12-06. Only both pairs can do that.
  - In 1,399 minutes with load above 1 kW and the battery *discharging*,
    PV never exceeded 1,165 W and sat at a median 84 V, above the 80 V MPPT
    ceiling. The inverter was short of power and still did not take more.
  - The limit is the 50 A solar charger (label): ~50 A x 27 V. The battery
    is not the limit: it charged at 20-26 A at any SoC, at ~27 V, well below
    28.4 V, and has accepted up to ~48 A. Program 02 (max charging current,
    10-80 A on the 24 V model) cannot be set while program 05 is "LI".
  - More PV needs a second MPPT charge controller on the battery (150 V
    input; a pair's Voc is 98.6 V), not more panels, rewiring or battery.
- **Solar Assistant's clock was ~12 h off for part of Oct-Nov 2026.** PV in
  that window is recorded at 16:00-02:00 UTC instead of 04:00-14:00. Filter
  its history by PV > 0, not by clock hour, across that period.

## Zigbee

ZHA on a Home Assistant Connect ZBT-1. Three Tuya TS011F metering plugs
(`_TZ3000_qeuvnohg`), paired 2026-12-18. Each reports power, current, voltage
and a lifetime kWh counter (`*_summation_delivered`, already `total_increasing`,
so no template is needed).

| Device | Entities | Carries | Energy dashboard |
|---|---|---|---|
| Water pump | `*.water_pump*` | the pump, straight off the grid | grid source + device |
| Inverter grid feed | `*.inverter_grid_feed*` | the inverter's AC input | not counted (see below) |
| Inverter bypass | `*.inverter_bypass*` | the whole house when the inverter is out of the loop | grid source |

The inverter feed was identified by forcing `Utility first`: it read 299-336 W
while `sensor.growatt_spf_spe_grid_power` read 284-304 W, and the other two
stayed at 0. The Zigbee water pump replaced a tuya_local Wi-Fi breaker
(STY-63TM), deleted the same day; `water_pump_energy_total` went with it.

Grid import is the sum of four sources: the inverter's own
`growatt_spf_spe_grid_energy_in`, the water pump, the bypass, and
`sensor.inverter_losses_energy`. The feed plug is not a source itself — the
inverter counter plus losses already equal it, so adding it would double count.

Losses are two UI helpers (in `.storage`, not YAML):

- `sensor.inverter_losses_power` (template): feed plug W minus inverter grid W,
  floored at 0, and 0 when either is unavailable.
- `sensor.inverter_losses_energy` (integration, left Riemann, kWh, 1 min max
  sub-interval) of the above. Also listed as the device "Inverter losses".

**Never turn on child lock on the feed or bypass plug.** On this firmware,
enabling it switched the relay off, and while it is on the plug ignores Zigbee
"on" commands too, not only the button. HA then shows `on` for a relay that is
off. On 2026-12-18 that cut the inverter's grid for ~5 minutes (and fired a
false outage alert) until the lock was cleared and the relay re-sent `on`.
To check a relay, read the device rather than trusting the entity: ZHA cluster
0x0006 attribute 0x0000 (on/off) and 0x8000 (child lock).

This sees only losses on grid energy. DC-side losses on solar and battery are
invisible to a plug. The plug reports a few seconds ahead of the inverter, so a
source switch leaves a brief spike.

## Known gaps

- **Nine writable inverter controls that will fail.** HA exposes
  `select.growatt_spf_spe_*` as writable, but Solar Assistant has *Allow
  setting changes* disabled, so any write — a dashboard mis-tap, a future
  automation — fails. They are excluded from MCP, but still tappable in the UI.
  Hide them, or enable writes deliberately.
- **One controllable load.** Shedding can only reach the TV. The water pump is
  now on a switchable Zigbee plug (`switch.water_pump`) but no automation uses it.
- **Two plugs that must not be switched off.** `switch.inverter_grid_feed` and
  `switch.inverter_bypass` are hidden in the UI and not exposed to Assist/MCP,
  but the button on each plug still works. Child lock cannot fix that: see the
  Zigbee section. `load_zigbee_always_on` switches either back on within an
  hour, so an accidental press costs at most that.
- **Presence is untested.** The companion app should provide a device_tracker,
  which would make "only when away" and quiet hours possible. Nothing uses it
  yet.

## Testing

Test through the triggers, not "Run actions". Run actions bypasses triggers and
conditions entirely, which is exactly the layer that was wrong in the originals
— both of them "passed" that way while one could never fire and the other fired
when it should not.

The specific things worth proving:

1. With `input_boolean.grid_outage` **off**, drive the battery template below 50
   and confirm **nothing** fires.
2. With it on, confirm one alert per tier, and that re-crossing produces no
   second alert.
3. Restart Home Assistant mid-outage and confirm the helpers reflect reality
   rather than their defaults.
4. For shedding, confirm the five minute window is honoured and that the
   re-check aborts if the grid returns during it.

## MCP

Home Assistant runs an MCP server so Claude can read the house. `.mcp.json` in
the repo root points at it:

```
http://10.10.0.52/mcp_server/sse    Authorization: Bearer ${HA_MCP_TOKEN}
```

The token is referenced from the environment, never written to a file here.
Create one at **Profile → Security → Long-lived access tokens**, then:

```bash
export HA_MCP_TOKEN="…"
```

Two things about these tokens worth remembering: they are valid for **ten
years**, and they grant **full API access** — not the restricted view MCP
itself exposes. Treat one like a password for the house. If it is ever pasted
somewhere it should not be, revoke it on that same page and issue a new one;
revoking is instant and nothing else depends on it.

What Claude can actually see through MCP is a separate, narrower question,
answered in `exposed-entities.md`.
