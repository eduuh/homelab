# What Home Assistant exposes to Assist (and therefore to MCP)

The MCP Server integration can only see entities exposed to Assist. On a fresh
install that was **5 entities** — a shopping list and three temperatures. None of
the battery, solar, grid or network data. MCP would have worked and been useless.

This is the deliberate list, set in `.storage/homeassistant.exposed_entities`.
Recorded here because that file is Home Assistant state, captured by nothing but
HA's own backup, and the choice of what a language model can see in your house
deserves to be reviewable in a diff.

## Exposed

**What the house is doing**
- `sensor.growatt_spf_spe_battery_state_of_charge`
- `sensor.battery_runtime_remaining`
- `sensor.battery_usable_energy`
- `sensor.grid_status`
- `sensor.growatt_spf_spe_grid_voltage`
- `sensor.growatt_spf_spe_load_power`
- `sensor.growatt_spf_spe_pv_power`
- `sensor.growatt_spf_spe_battery_power`
- `input_boolean.grid_outage`

**Whether the shutdown guard is alive and what it thinks**
- `sensor.power_guard_status`
- `sensor.power_guard_confirmations`
- `binary_sensor.power_guard_armed`
- `binary_sensor.power_guard_on_battery`

**Network**
- `binary_sensor.home_network_wan_up`
- `binary_sensor.home_network_vpn_up`
- `sensor.home_network_wan_latency`
- `sensor.home_network_vpn_latency`
- `sensor.home_network_data_used_today`
- `sensor.home_network_dns_block_rate`

## Deliberately NOT exposed

**The nine `select.growatt_spf_spe_*` inverter controls.** Home Assistant offers
them as writable — charger source priority, float voltage, shutdown capacity —
but Solar Assistant has *Allow setting changes* disabled, so every write fails.
Exposing them would hand a language model controls that look real and do
nothing. Worse than absent.

If inverter control is ever wanted, enable it in Solar Assistant first and
expose them deliberately, knowing that a bad write reaches a lithium bank.

**The TV** is exposed by default (media_player), which means it is controllable
over MCP. That is intentional and matches the load-shedding automation, but it
is the one exposed entity that can *do* something rather than report something.

## Restoring

`.storage/homeassistant.exposed_entities.pre-mcp` holds the state before this
change. The file records overrides only — HA exposes some domains by default, so
an empty file does not mean nothing is exposed.
