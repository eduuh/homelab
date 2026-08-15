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

| File | What | How to apply |
|---|---|---|
| `helpers.yaml` | episode state (booleans, datetime, number) | Settings → Devices & Services → Helpers, or `!include` |
| `templates.yaml` | usable kWh, runtime remaining, grid status | `template: !include` in `configuration.yaml` |
| `scripts-notify.yaml` | `script.power_notify` — the single delivery path | paste into Scripts → Edit in YAML |
| `automations-power.yaml` | 4 automations: episode, tiers, shedding, startup | paste each block into a new automation |
| `automations-solar.yaml` | 3 automations: surplus, stale inverter, daily summary | same |

Order matters: helpers and templates first, then the notify script, then the
automations that call them.

After applying, **delete the two originals** (`Power — grid outage and
restore`, `Power — battery running low`). They are superseded and would double
up.

## The delivery path

Everything alerts through `script.power_notify`. That is the point: the
companion app is not installed yet, so today every alert lands only in the UI.
When the app is installed, one file changes and every automation starts
reaching the phone.

`notify.notify` fans out to whatever notify platforms exist. With no companion
app that is none, the call fails, and `continue_on_error` swallows it. The
`persistent_notification` always runs, so nothing is silently lost either way.

Severity maps to how hard the phone is allowed to interrupt:

- `critical` — breaks through silent/DND. Reserved for "act now or the servers
  go down": battery at 20%.
- `warning` — normal push. Outage start, 50%/30%, TV shed.
- `info` — silent. Outage over, startup reconciliation.

## Duplicated constants, on purpose

`5.1` kWh and the `15%` cutoff appear in **two** places:

- `templates.yaml` — for everything inside Home Assistant
- `network/power-guard.sh` — the shutdown guard on the hypervisor

That is deliberate. The guard runs on Proxmox precisely so it does not depend on
Home Assistant, which is a guest on the machine it shuts down. It cannot read an
entity defined here.

**If the battery bank changes, edit both.** This paragraph exists so that is a
decision rather than a surprise.

## Known gaps

- **No presence.** `person.edwin_muraya` has zero device_trackers, so "only
  when away" and quiet hours are not possible. Installing the companion app
  fixes this as a side effect.
- **Nine writable inverter controls that will fail.** HA exposes
  `select.growatt_spf_spe_*` as writable, but Solar Assistant has *Allow
  setting changes* disabled, so any write — a dashboard mis-tap, a future
  automation — fails. Hide them, or enable writes deliberately.
- **One controllable load.** Shedding can only reach the TV. Zigbee smart plugs
  would widen this considerably, and the coordinator is installed and idle.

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
