#!/usr/bin/env python3
"""Graceful shutdown when the battery is nearly flat during a grid outage.

Runs ON the Proxmox host, every minute, from cron. It deliberately does NOT run
inside Home Assistant: HA is a guest on the machine being shut down, and a guard
that dies with the thing it is guarding is not a guard. It reads the inverter
straight off the MQTT broker instead.

  power-guard              # one poll, act if the conditions hold
  power-guard --dry-run    # decide and print; touches nothing the live guard uses
  power-guard --status     # print what it currently sees and exit

Disable without uninstalling:  touch /etc/power-guard.disabled
Standard library only. Deploy: ./network/deploy-power-guard.sh
"""

import argparse
import contextlib
import dataclasses
import json
import os
import re
import shutil
import subprocess
import sys
import time
import traceback
from pathlib import Path

SOC_TOPIC = "solar_assistant/battery_1/state_of_charge/state"
GRID_TOPIC = "solar_assistant/inverter_1/grid_voltage/state"
STATE_TOPIC = "homelab/power_guard/state"


@dataclasses.dataclass
class Config:
    mqtt_host: str = "10.10.0.205"
    mqtt_user: str = "homeassistant"
    mqtt_pass_file: Path = Path("/etc/power-guard.pass")

    # This guard deliberately knows nothing about kilowatt-hours. It acts on
    # state of charge alone, so the battery's nameplate and depth-of-discharge -
    # which do matter for the runtime estimate - live only in
    # network/homeassistant/templates.yaml and are not duplicated here.
    #
    # What IS shared is the meaning of the numbers: 15 is the inverter's own
    # shutdown threshold, and this fires at 20 to leave margin above it. It only
    # ever fires with the grid absent: on mains it never shuts anything down,
    # however low the battery. If the inverter's shutdown_battery_capacity is
    # ever changed, revisit both.
    soc_trigger: float = 20  # percent
    grid_absent_v: float = 50  # volts below which utility counts as gone
    confirmations: int = 3  # consecutive minutes before acting
    wake_after_s: int = 1800  # RTC alarm: power back on this long after shutting down

    # Kubernetes nodes, shut down first so Longhorn detaches cleanly (both dying
    # at once left every volume faulted on 2026-12-16). Worker before control
    # plane. The talosconfig is an os:operator credential
    # (deploy-power-guard-cluster.sh): it can shut nodes down but not change them.
    talosconfig: Path = Path("/etc/power-guard/talosconfig")
    cluster_nodes: tuple = ("10.10.0.201", "10.10.0.200")

    state_dir: Path = Path("/var/lib/power-guard")
    log_file: Path = Path("/var/log/power-guard.log")
    disabled_file: Path = Path("/etc/power-guard.disabled")

    @classmethod
    def from_env(cls, env):
        """Defaults, overridden by the same variables the shell version took."""
        readers = {
            "MQTT_HOST": ("mqtt_host", str),
            "MQTT_USER": ("mqtt_user", str),
            "MQTT_PASS_FILE": ("mqtt_pass_file", Path),
            "SOC_TRIGGER": ("soc_trigger", number),
            "GRID_ABSENT_V": ("grid_absent_v", number),
            "CONFIRMATIONS": ("confirmations", int),
            "WAKE_AFTER_S": ("wake_after_s", int),
            "TALOSCONFIG_FILE": ("talosconfig", Path),
            "CLUSTER_NODES": ("cluster_nodes", lambda v: tuple(v.split())),
        }
        return cls(**{field: read(env[name]) for name, (field, read) in readers.items() if env.get(name)})


@dataclasses.dataclass
class Reading:
    soc: float
    grid_v: float


def number(text):
    """A plain non-negative decimal, or ValueError. float() alone takes 'nan'."""
    if not re.fullmatch(r"[0-9]+(\.[0-9]+)?", text):
        raise ValueError(f"not a number: {text!r}")
    return float(text) if "." in text else int(text)


def run(cmd, timeout):
    """Run a command; return (exit code, stdout). Never raises.

    One stuck or missing tool must not stop the rest of a shutdown.
    """
    try:
        done = subprocess.run(
            cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout
        )
        code, out = done.returncode, done.stdout
    except subprocess.TimeoutExpired as exc:
        code, out = 124, exc.stdout
    except OSError:
        code, out = 127, b""
    return code, (out or b"").decode("utf-8", "replace")


class Guard:
    def __init__(self, cfg, dry_run=False, status_only=False, run=run, sleep=time.sleep):
        self.cfg = cfg
        self.dry_run = dry_run
        self.live = not (dry_run or status_only)
        self.run = run
        self.sleep = sleep
        # A dry run counts separately, so trying it on the host during an outage
        # can neither bring the live guard's shutdown forward nor reset it.
        self.counter = cfg.state_dir / ("consecutive.dry-run" if dry_run else "consecutive")

    # ------------------------------------------------------------- plumbing --

    def log(self, message):
        line = f"{time.strftime('%Y-%m-%d %H:%M:%S')}  {message}"
        print(line, flush=True)
        if self.live:
            # A full disk must not stop a shutdown.
            with contextlib.suppress(OSError), open(self.cfg.log_file, "a", encoding="utf-8") as f:
                f.write(line + "\n")

    def password(self):
        try:
            return self.cfg.mqtt_pass_file.read_text(encoding="utf-8").strip()
        except OSError:
            return None

    def mqtt_args(self, tool, password):
        return [tool, "-h", self.cfg.mqtt_host, "-u", self.cfg.mqtt_user, "-P", password]

    def publish_json(self, topic, payload):
        password = self.password()
        if password is None:
            return
        body = json.dumps(payload, separators=(",", ":"))
        self.run(self.mqtt_args("mosquitto_pub", password) + ["-t", topic, "-r", "-m", body], 10)

    def publish(self, payload):
        """Publish what the guard currently thinks, retained, on every poll.

        Not just when it acts. A guard that only speaks as it pulls the plug
        gives Home Assistant nothing to display and no way to show it is alive;
        the heartbeat is what makes "the guard stopped running" a visible state
        rather than silence.
        """
        if self.live:
            self.publish_json(STATE_TOPIC, payload)
        else:
            print(f"would publish {json.dumps(payload)}", flush=True)

    def announce(self):
        """Discovery documents, republished on every run.

        These four entities were originally announced by hand, exactly once.
        Discovery documents are retained messages and this broker does not
        persist retained messages across a restart, so when it restarted they
        were gone. Home Assistant kept the entities in its registry but had no
        config to rebuild them from: all four went `unavailable` and stayed
        there, while the guard carried on publishing a heartbeat to a topic
        nothing was subscribed to.

        The failure was completely silent. A heartbeat that exists to prove the
        guard is alive is worth nothing if the entity displaying it can
        evaporate without a word - so the announcement is repeated, not assumed
        durable. `expire_after` turns the entities Unavailable when it stops.
        """
        entities = (
            ("sensor", "status", "Status", "{{ value_json.status }}", "mdi:shield-flash"),
            ("sensor", "confirmations", "Confirmations", "{{ value_json.confirmations }}", "mdi:counter"),
            ("binary_sensor", "armed", "Armed", "{{ 'ON' if value_json.armed else 'OFF' }}", "mdi:shield-check"),
            ("binary_sensor", "on_battery", "On battery", "{{ 'ON' if value_json.on_battery else 'OFF' }}",
             "mdi:battery-alert"),
        )
        for component, slug, name, template, icon in entities:
            self.publish_json(f"homeassistant/{component}/power_guard/{slug}/config", {
                "name": name,
                "unique_id": f"power_guard_{slug}",
                "state_topic": STATE_TOPIC,
                "value_template": template,
                "icon": icon,
                "expire_after": 300,
                "device": {
                    "identifiers": ["power_guard"],
                    "name": "Power guard",
                    "manufacturer": "homelab",
                    "model": "Proxmox critical-battery shutdown",
                },
            })

    def count(self):
        try:
            return int(self.counter.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return 0

    def set_count(self, n):
        self.counter.parent.mkdir(parents=True, exist_ok=True)
        self.counter.write_text(f"{n}\n", encoding="utf-8")

    def armed(self):
        return not self.cfg.disabled_file.exists()

    # ----------------------------------------------------------- read state --

    def read_inverter(self):
        """Return a Reading, or None when there is no trustworthy one.

        One subscription for both topics. -W bounds the wait so a dead broker
        cannot wedge a cron job forever. -R drops retained messages: the broker
        keeps the bridge's last values, also across its own restart, and a
        bridge that has lost the inverter must read as no reading, not as the
        battery level it last saw. The bridge publishes every 5 seconds.
        """
        password = self.password()
        if password is None:
            return None
        _, out = self.run(
            self.mqtt_args("mosquitto_sub", password) + ["-t", SOC_TOPIC, "-t", GRID_TOPIC, "-v", "-R", "-W", "15"], 25
        )
        latest = {}
        for line in out.splitlines():
            topic, _, value = line.partition(" ")
            latest[topic] = value.strip()
        try:
            reading = Reading(number(latest[SOC_TOPIC]), number(latest[GRID_TOPIC]))
        except (KeyError, ValueError):
            return None
        return reading if 0 < reading.soc <= 100 else None

    def on_battery(self, reading):
        return reading.grid_v < self.cfg.grid_absent_v

    # --------------------------------------------------------------- decide --

    def status(self):
        reading = self.read_inverter()
        if reading is None:
            print(f"  no usable reading from {self.cfg.mqtt_host}")
            return 1
        where = "(absent - running on battery)" if self.on_battery(reading) else "(present)"
        print(f"  battery      {reading.soc}%")
        print(f"  grid         {reading.grid_v} V {where}")
        print(f"  trigger at   {self.cfg.soc_trigger}% and grid < {self.cfg.grid_absent_v} V, "
              f"after {self.cfg.confirmations} consecutive minutes")
        print(f"  consecutive  {self.count()}")
        print(f"  armed        {'yes' if self.armed() else f'NO - {self.cfg.disabled_file} exists'}")
        return 0

    def poll(self):
        if self.live:
            self.announce()
        reading = self.read_inverter()

        # A missing or nonsensical reading must never be treated as "battery
        # empty". Failing open here is correct: the worst case is the
        # pre-existing behaviour (a hard cut at 15%), whereas failing closed
        # would power the house's router off because a Raspberry Pi rebooted.
        if reading is None:
            self.log(f"no usable reading from {self.cfg.mqtt_host} - taking no action")
            self.publish({"status": "blind", "reason": "no inverter reading"})
            self.set_count(0)
            return 0

        def report(status, n):
            self.publish({
                "status": status,
                "soc": reading.soc,
                "grid_v": reading.grid_v,
                "on_battery": self.on_battery(reading),
                "confirmations": n,
                "trigger_soc": self.cfg.soc_trigger,
                "armed": self.armed(),
            })

        if reading.soc > self.cfg.soc_trigger or not self.on_battery(reading):
            if self.count():
                self.log(f"cleared (soc {reading.soc}%, grid {reading.grid_v} V)")
            self.set_count(0)
            report("on_battery" if self.on_battery(reading) else "ok", 0)
            return 0

        n = self.count() + 1
        self.set_count(n)
        self.log(f"battery {reading.soc}% with grid at {reading.grid_v} V - "
                 f"confirmation {n}/{self.cfg.confirmations}")
        report("counting", n)
        if n < self.cfg.confirmations:
            return 0

        if not self.armed():
            self.log(f"would shut down, but {self.cfg.disabled_file} exists - standing down")
            report("disabled", n)
            return 0

        self.log(f"CRITICAL: battery {reading.soc}% on battery power - beginning graceful shutdown")
        report("shutting_down", n)
        if self.dry_run:
            self.rehearse()
            self.set_count(0)
        else:
            self.shut_down()
        return 0

    # ------------------------------------------------------------------ act --

    def talosctl(self, ip, *args, timeout):
        return self.run(["talosctl", "--talosconfig", str(self.cfg.talosconfig), "-e", ip, "-n", ip, *args], timeout)[0]

    def can_reach_talos(self):
        with contextlib.suppress(OSError):
            return shutil.which("talosctl") is not None and self.cfg.talosconfig.stat().st_size > 0
        return False

    def rehearse(self):
        """Prove the cluster path would work: a read-only call, same credential."""
        for ip in self.cfg.cluster_nodes:
            if self.can_reach_talos() and self.talosctl(ip, "version", timeout=20) == 0:
                self.log(f"DRY RUN - cluster node {ip} reachable with the operator credential")
            else:
                self.log(f"DRY RUN - WARNING: cannot reach cluster node {ip} with {self.cfg.talosconfig}")
        self.log(f"DRY RUN - would shut down cluster nodes {' '.join(self.cfg.cluster_nodes)} (worker first), "
                 f"stop 102, 101, 100, set an RTC wake in {self.cfg.wake_after_s}s, then power off the host")

    def shut_down(self):
        # Order matters. Cluster nodes first: they hold Longhorn's replicas.
        # Then Home Assistant, because it holds the most recent unbacked-up
        # state. OPNsense last because stopping it takes the house's internet
        # and DNS with it, and because everything above may want the network on
        # the way down.
        steps = (
            (self.stop_cluster,),
            (self.stop_guest, "qm", 102, "Home Assistant", 120),
            (self.stop_guest, "pct", 101, "Pi-hole 2", 60),
            (self.stop_guest, "qm", 100, "OPNsense", 120),
            (self.set_wake_alarm,),
        )
        for step, *args in steps:
            try:
                step(*args)
            except Exception as exc:  # the host must still be powered off
                self.log(f"  WARNING: {step.__name__} {args} failed: {exc!r} - carrying on")
        self.log("shutdown steps finished - powering off the host")
        self.run(["sync"], 60)
        if self.run(["systemctl", "poweroff"], 60)[0] != 0:
            self.log("ERROR: systemctl poweroff failed - the host is still up")

    def stop_cluster(self):
        """A clean Talos shutdown cordons, drains and detaches volumes.

        NOTE: a cleanly shut-down bare-metal node stays OFF when power returns
        unless its BIOS says "power on after AC loss: always on" - set that on
        amd-w-minipc. The worker is a VM on station and comes back with station
        (autostart).
        """
        if not self.can_reach_talos():
            self.log(f"  WARNING: no talosctl or {self.cfg.talosconfig} - cluster nodes will lose power uncleanly")
            return
        for ip in self.cfg.cluster_nodes:
            if not self.pings(ip, wait=2):
                self.log(f"  cluster node {ip} already down")
                continue
            self.log(f"  shutting down cluster node {ip} (cordon, drain, power off)")
            if self.talosctl(ip, "shutdown", "--wait=false", timeout=60) != 0:
                self.log(f"  WARNING: talosctl shutdown {ip} failed")
            for _ in range(240):
                if not self.pings(ip, wait=1):
                    self.log(f"  cluster node {ip} is down")
                    break
                self.sleep(1)
            else:
                self.log(f"  WARNING: cluster node {ip} still answering after 240 checks - carrying on")

    def pings(self, ip, wait):
        return self.run(["ping", "-c1", f"-W{wait}", ip], wait + 5)[0] == 0

    def stop_guest(self, tool, guest, name, timeout):
        """Stop a VM (qm) or container (pct), by force if it will not go."""
        self.log(f"  stopping {name} ({tool} {guest})")
        self.run([tool, "shutdown", str(guest), "--timeout", str(timeout)], timeout + 30)
        for _ in range(timeout):
            if "stopped" in self.run([tool, "status", str(guest)], 15)[1]:
                self.log(f"  {name} stopped")
                return
            self.sleep(1)
        self.log(f"  {name} did not stop in {timeout}s - forcing")
        self.run([tool, "stop", str(guest)], 60)

    def set_wake_alarm(self):
        # A clean poweroff while the inverter still has charge leaves AC on, so
        # the BIOS "power on after AC loss" never fires and the host stays off
        # after the grid returns. The RTC alarm brings it back regardless. Woken
        # still on a low battery, this guard shuts it down again; woken on
        # mains, it stays up.
        if self.run(["rtcwake", "-m", "no", "-s", str(self.cfg.wake_after_s)], 30)[0] == 0:
            self.log(f"RTC wake alarm set for {self.cfg.wake_after_s}s from now")
        else:
            self.log("WARNING: could not set RTC wake alarm - host will need its power button")


@contextlib.contextmanager
def only_one(state_dir):
    """Yield True if no other live guard is running.

    A shutdown takes minutes and cron starts a new guard every minute. Without
    this, each one would find the counter already past the limit and begin its
    own shutdown on top of the first.
    """
    import fcntl  # Linux only; imported here so the tests load anywhere

    state_dir.mkdir(parents=True, exist_ok=True)
    with open(state_dir / "lock", "w", encoding="utf-8") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
        else:
            yield True


def main(argv=None, env=os.environ):
    parser = argparse.ArgumentParser(prog="power-guard", description=__doc__.splitlines()[0])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="decide and print, change nothing")
    mode.add_argument("--status", action="store_true", help="print what it currently sees")
    args = parser.parse_args(argv)

    guard = Guard(Config(), dry_run=args.dry_run, status_only=args.status)
    try:
        guard = Guard(Config.from_env(env), dry_run=args.dry_run, status_only=args.status)
        if args.status:
            return guard.status()
        if args.dry_run:
            return guard.poll()
        with only_one(guard.cfg.state_dir) as alone:
            return guard.poll() if alone else 0
    except Exception as exc:
        # Cron throws the output away, so a crash has to reach the log and Home
        # Assistant. No "armed" in the payload: HA then shows the guard as off.
        guard.log(f"ERROR: {exc!r} - NOT guarding\n{traceback.format_exc()}")
        guard.publish({"status": "blind", "reason": f"{type(exc).__name__}: see {guard.cfg.log_file}"})
        return 1


if __name__ == "__main__":
    sys.exit(main())
