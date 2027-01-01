"""network/solar.toml, inverter-lxc/solar_config.py and inverter-lxc/inverter-attach.sh."""

import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

NETWORK = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(NETWORK / "inverter-lxc"))
sys.path.insert(0, str(NETWORK))
import power_guard  # noqa: E402
import solar_config as sc  # noqa: E402

REAL = (NETWORK / "solar.toml").read_text(encoding="utf-8")
ONE = re.sub(r"\[\[inverter\]\]\nnumber = 2\n.*?\n\n", "", REAL, flags=re.S)  # without the SRNE
SECOND = """
[[inverter]]
number = 2
usb = "serial:0f1e2d3c"
metrics_port = 9107
battery_kwh = 0
feeds_servers = false

[[battery]]
inverter = 2
usb = "port:pci-0000:00:14.0-usb-0:4:1.0"
packs = 1

[[battery]]
inverter = 1
usb = "port:pci-0000:00:14.0-usb-0:5:1.0"
packs = 3
"""


class TheList(unittest.TestCase):
    def test_the_cables_in_use_keep_their_names(self):
        inverters, batteries = sc.load(REAL)
        self.assertEqual(sc.names(inverters, batteries)[:2], ["inverter", "battery"])
        self.assertEqual(inverters[0]["unit"], "inverter-bridge")

    def test_prometheus_reads_every_inverter(self):
        manifest = (NETWORK.parent / "cluster/monitoring/inverter-bridge.yaml").read_text(encoding="utf-8")
        for inverter in sc.load(REAL)[0]:
            self.assertRegex(manifest, rf'targets: \[.*"[\d.]+:{inverter["metrics_port"]}"')

    def test_several(self):
        inverters, batteries = sc.load(ONE + SECOND)
        self.assertEqual(sc.names(inverters, batteries), ["inverter", "battery", "inverter-2", "battery-2", "battery-3"])
        self.assertEqual([i["unit"] for i in inverters], ["inverter-bridge", "inverter-bridge-2"])
        self.assertEqual(sc.env(inverters[1], sc.settings(REAL)[0]),
                         "BROKER=127.0.0.1\nBROKER_PORT=1883\nMQTT_USER=homeassistant\nPREFIX=solar_assistant\n"
                         "DISCOVERY=homeassistant\nPORT=/dev/inverter-2\nNUMBER=2\nMETRICS_PORT=9107\nCAPACITY=0\n"
                         "MODE=--make growatt-spf --control --password-file /run/credentials/inverter-bridge-2.service/mqtt\n")
        self.assertEqual(sc.battery_env(batteries, 9106),
                         "METRICS_PORT=9106\nCABLES=--cable /dev/battery 2 1 --cable /dev/battery-2 1 2 --cable /dev/battery-3 3 1\n")

    def test_mistakes(self):
        for old, new in (("number = 2", "number = 1"), ("number = 2", "number = true"), ("9107", "9105"), ("9107", "80"),
                         ("inverter = 2", "inverter = 3"), ("packs = 1", "packs = 0"), ("packs = 1", "pack = 1"),
                         ("serial:0f1e2d3c", "0f1e2d3c"), ("serial:0f1e2d3c", 'serial:x\\", RUN+=\\"y'),
                         ("0:5:1.0", "0:4:1.0"), ("[[inverter]]", "[[invertor]]"), ("number = 2", "number =")):
            with self.subTest(new), self.assertRaises(sc.Mistake):
                sc.load(ONE + SECOND.replace(old, new, 1))
        with self.assertRaises(sc.Mistake):
            sc.load("")


class Srne(unittest.TestCase):
    def test_the_guard_and_the_page_reach_it_over_mqtt(self):
        srne = sc.load(REAL)[0][1]
        self.assertIn("MODE=--make srne --control --password-file /run/credentials/inverter-bridge-2.service/mqtt\n",
                      sc.env(srne, sc.settings(REAL)[0]))
        self.assertIn("INVERTERS=1 2\n", sc.guard_env(sc.load(REAL)[0], *sc.settings(REAL)[:2]))

    def test_it_does_not_mix_with_the_growatts_history(self):
        """solar_* is the Growatt's: Grafana and the alerts take the most of it, without a topic."""
        number = sc.load(REAL)[0][1]["number"]
        monitoring = NETWORK.parent / "cluster/monitoring"
        for file, name in (("solar-mqtt-exporter.yaml", "sourceLabels: [topic]"), ("solar-history/scrape.yaml", "source_labels: [topic]")):
            self.assertIn(f"- {name}\n        regex: solar_assistant_(inverter|battery|total)_{number}\n        action: drop\n",
                          (monitoring / file).read_text(encoding="utf-8"))

    def test_the_page_reads_it(self):
        history = (NETWORK.parent / "cluster/monitoring/solar-history/scrape.yaml").read_text(encoding="utf-8")
        self.assertIn(f'"10.10.0.205:{sc.load(REAL)[0][1]["metrics_port"]}"', history)

    def test_mistakes(self):
        with self.assertRaises(sc.Mistake):
            sc.load(REAL.replace('"srne"', '"other"', 1))


class TheHouse(unittest.TestCase):
    def test_the_example_is_complete(self):
        example = (NETWORK / "solar.example.toml").read_text(encoding="utf-8")
        self.assertEqual([len(cables) for cables in sc.load(example)], [1, 1])
        self.assertEqual([set(part) for part in sc.settings(example)[:2]], [set(part) for part in sc.settings(REAL)[:2]])
        choices = re.sub(r"^# (?=\[\[|\w+ = )", "", example, flags=re.M)  # with the second ones switched on
        self.assertEqual([len(cables) for cables in sc.load(choices)], [2, 2])

    def test_the_guard_watches_what_the_servers_run_on(self):
        mqtt, container, _ = sc.settings(REAL)
        for second, watched in ((SECOND, "1"), (SECOND.replace("feeds_servers = false", "feeds_servers = true"), "1 2")):
            self.assertIn(f"INVERTERS={watched}\n", sc.guard_env(sc.load(ONE + second)[0], mqtt, container))
        self.assertIn("MQTT_HOST=broker.lan\n", sc.guard_env(sc.load(REAL)[0], {**mqtt, "broker": "broker.lan"}, container))
        for wrong in ("false", "1"):
            with self.assertRaises(sc.Mistake):
                sc.load(ONE.replace("feeds_servers = true", f"feeds_servers = {wrong}"))

    def test_the_main_grid_meter_reaches_the_page(self):
        """Home Assistant publishes it, the exporter names the series after the topic, the page asks for them."""
        mains = json.loads((NETWORK.parent / "cluster/monitoring/solar-view/config.json").read_text(encoding="utf-8"))["mains"]
        exporter = (NETWORK.parent / "cluster/monitoring/solar-mqtt-exporter.yaml").read_text(encoding="utf-8")
        automation = (NETWORK / "homeassistant/automations-meters.yaml").read_text(encoding="utf-8")
        topics = re.findall(r"^ +topic: (\S+)$", automation, flags=re.M)
        self.assertEqual([topic.replace("/", "_") for topic in topics], [mains["topic"], mains["part"]["topic"]])
        self.assertRegex(exporter, r"MQTT_TOPIC\n +value: \S+,meters/\+\n")
        self.assertFalse(any(topic.startswith("solar_assistant/") for topic in topics))

    def test_shell(self):
        lines = sc.shell(*sc.settings(REAL)).splitlines()
        for line in ("INVERTER_CTID=104", "INVERTER_HOST=10.10.0.205", "INVERTER_ADDRESS=10.10.0.205/24", "MQTT_USER=homeassistant"):
            self.assertIn(line, lines)

    def test_mistakes(self):
        for old, new in (("port = 1883", 'port = "1883"'), ('"homeassistant"', '"a b"'), ('"homeassistant"', '"$(reboot)"'),
                         ("10.10.0.205/24", "10.10.0.205"), ("10.10.0.205/24", "10.10.0.999/24"), ('"10.10.0.1"', '"192.168.1.1"'),
                         ("battery_metrics_port = 9106", "battery_metrics_port = 9105"), ("battery_metrics_port = 9106", ""),
                         ('storage = "local-lvm"', ""), ("[mqtt]", "[mqqt]")):
            with self.subTest(new), self.assertRaises(sc.Mistake):
                sc.settings(REAL.replace(old, new, 1))

    def test_the_rest_of_the_homelab_agrees(self):
        """The manifests cannot read solar.toml. The guard's own defaults, used when its settings
        file is missing, must be right as well: it shuts the servers down on what it hears."""
        mqtt, container, port = sc.settings(REAL)
        host = container["address"].partition("/")[0]
        env = dict(line.split("=", 1) for line in sc.guard_env(sc.load(REAL)[0], mqtt, container).splitlines())
        self.assertEqual(power_guard.Config.from_env(env), power_guard.Config())
        monitoring = NETWORK.parent / "cluster/monitoring"
        exporter = (monitoring / "solar-mqtt-exporter.yaml").read_text(encoding="utf-8")
        self.assertIn(f'value: {mqtt["prefix"]}/+/+/state', exporter)
        self.assertRegex(exporter, rf"MQTT_ADDRESS\n +value: {re.escape(host)}\n")
        for file in ("inverter-bridge.yaml", "solar-history/scrape.yaml"):
            self.assertIn(f'"{host}:{port}"', (monitoring / file).read_text(encoding="utf-8"))


class Udev(unittest.TestCase):
    def test_a_chip_never_takes_a_cable_that_is_asked_for(self):
        rules = sc.udev(*sc.load(ONE + SECOND)).splitlines()
        self.assertEqual(len(rules), 5)
        self.assertIn('ENV{ID_VENDOR_ID}=="1a86", ENV{ID_MODEL_ID}=="7523"', rules[-1])
        for rule in rules:
            self.assertTrue(rule.startswith('SUBSYSTEM=="tty", ENV{HOMELAB_CABLE}=="", '), rule)
        self.assertIn('ENV{ID_PATH}=="pci-0000:00:14.0-usb-0:4:1.0", ENV{HOMELAB_CABLE}="battery-2", SYMLINK+="battery-2"',
                      "\n".join(rules))


class Choices(unittest.TestCase):
    PLUGGED = """DEVNAME=/dev/ttyUSB0
DEVLINKS=/dev/serial/by-id/x /dev/inverter
ID_SERIAL_SHORT=ca59b787ce8eed11822f15f3b86ce6f8
ID_VENDOR_ID=10c4
ID_MODEL_ID=ea60
ID_PATH=pci-0000:00:14.0-usb-0:2:1.0

DEVNAME=/dev/ttyUSB1
ID_VENDOR_ID=1a86
ID_MODEL_ID=7523
ID_PATH=pci-0000:00:14.0-usb-0:4:1.0

DEVNAME=/dev/ttyUSB2
ID_SERIAL_SHORT=0001
ID_VENDOR_ID=10c4
ID_MODEL_ID=ea60
ID_PATH=pci-0000:00:14.0-usb-0:5:1.0

"""

    def test_what_to_write(self):
        text = sc.choices(*sc.load(REAL), self.PLUGGED)
        self.assertEqual(re.findall("now: (.*)", text), ["inverter", "not used", "not used"])
        found = re.findall('usb = "(.*)"', text)
        self.assertEqual(found, ["serial:ca59b787ce8eed11822f15f3b86ce6f8", "port:pci-0000:00:14.0-usb-0:4:1.0",
                                 "port:pci-0000:00:14.0-usb-0:5:1.0"])
        for usb in found[1:]:  # and it is accepted
            sc.load(REAL.replace("chip:1a86:7523", usb))

    def test_nothing_plugged_in(self):
        self.assertIn("no serial cable", sc.choices(*sc.load(REAL), "\n"))


@unittest.skipIf(os.name == "nt", "needs bash and character devices")
class Attach(unittest.TestCase):
    """inverter-attach.sh with a Proxmox made of files."""

    PCT = """#!/usr/bin/env bash
conf=ROOT/pve/lxc/104.conf
echo "$*" >>ROOT/log
case $1 in
  status) echo "status: $(cat ROOT/state)" ;;
  shutdown) echo stopped >ROOT/state ;;
  start) echo running >ROOT/state; cp "$conf" ROOT/started ;;
  set) if [ "$3" = --delete ]; then sed -i "/^$4:/d" "$conf"
       else
         for dev in $(grep -oE "^dev[0-9]+: [^,]+" "$conf" | cut -d" " -f2); do
           [ -e "$dev" ] || { echo "Device $dev does not exist" >&2; exit 2; }
         done
         sed -i "/^${3#--}:/d" "$conf"; echo "${3#--}: $4" >>"$conf"; fi ;;
  exec) shift 3; [ "$1" = true ] && exit
        name=${!#}; grep -q ": $name," ROOT/started && stat -Lc '%t:%T' "$name" ;;
esac
"""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for name in ("dev", "bin", "pve/lxc", "pve/qemu-server"):
            (self.root / name).mkdir(parents=True)
        self.conf = self.root / "pve/lxc/104.conf"
        self.conf.write_text("hostname: inverter\n")
        (self.root / "pve/qemu-server/102.conf").write_text("usb0: host=1-3\n")
        (self.root / "state").write_text("running\n")
        (self.root / "started").write_text("")
        self.tool("pct", self.PCT)
        self.tool("udevadm", "#!/bin/sh\necho ID_VENDOR_ID=0403\necho ID_MODEL_ID=6001\n")
        self.names("inverter", "battery", "inverter-2", "battery-2")
        script = (NETWORK / "inverter-lxc/inverter-attach.sh").read_text(encoding="utf-8")
        for real in ("/etc/pve", "/etc/inverter-cables", "/dev/"):
            self.assertIn(real, script)
        script = script.replace("/etc/pve", f"{self.root}/pve").replace("/etc/inverter-cables", f"{self.root}/cables")
        (self.root / "attach").write_text(re.sub(r"/dev/(?!null)", f"{self.root}/dev/", script))

    def tool(self, name, text):
        path = self.root / "bin" / name
        path.write_text(text.replace("ROOT", str(self.root)))
        path.chmod(0o755)

    def names(self, *names):
        (self.root / "cables").write_text("".join(f"{name}\n" for name in names))

    def plug(self, *names):
        for name in names:
            (self.root / "dev" / name).symlink_to("/dev/null")

    def run_it(self, *mode):
        env = {**os.environ, "PATH": f"{self.root}/bin:{os.environ['PATH']}"}
        return subprocess.run(["bash", str(self.root / "attach"), "104", *mode], env=env, capture_output=True, text=True)

    def devices(self):
        return dict(re.findall(rf"^(dev\d+): {self.root}/dev/([\w-]+),gid=20$", self.conf.read_text(), re.M))

    def restarts(self):
        log = self.root / "log"
        return log.read_text().count("start 104") if log.exists() else 0

    def test_those_plugged_in_are_attached_once(self):
        self.plug("inverter", "battery", "battery-2")
        for _ in range(2):  # the second time there is nothing to do
            done = self.run_it()
            self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.devices(), {"dev0": "inverter", "dev1": "battery", "dev3": "battery-2"})
        self.assertEqual(self.restarts(), 1)

        self.plug("inverter-2")
        self.assertEqual(self.run_it().returncode, 0)
        self.assertEqual(self.devices()["dev2"], "inverter-2")
        self.assertEqual(self.restarts(), 2)

    def test_boot_without_some_cables(self):
        """Proxmox does not start a container whose device is missing, and the broker is in it."""
        self.plug("inverter", "battery", "inverter-2", "battery-2")
        self.run_it()
        (self.root / "dev/battery").unlink()
        self.names("inverter", "battery")  # and the second pair was taken off the list
        self.assertEqual(self.run_it("drop-missing").returncode, 0)
        self.assertEqual(self.devices(), {"dev0": "inverter"})
        self.assertIn("hostname: inverter", self.conf.read_text())

    def test_a_cable_gets_another_name(self):
        """On 2027-01-01 the battery became inverter 2, and the container stayed off."""
        self.plug("inverter", "battery")
        self.run_it()
        (self.root / "dev/battery").unlink()
        self.plug("inverter-2")
        done = self.run_it()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.devices(), {"dev0": "inverter", "dev2": "inverter-2"})
        self.assertEqual((self.root / "state").read_text(), "running\n")

    def test_a_vm_that_could_take_a_cable_stops_it(self):
        self.plug("inverter-2")
        (self.root / "pve/qemu-server/102.conf").write_text("usb0: host=0403:6001\n")
        done = self.run_it()
        self.assertEqual(done.returncode, 1)
        self.assertIn("0403:6001", done.stderr)
        self.assertEqual(self.devices(), {})


if __name__ == "__main__":
    unittest.main()
