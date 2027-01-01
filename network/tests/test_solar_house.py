"""This house's inverters: network/solar.toml, and what has to agree with it.

The programs, and the tests of solar.toml's format, are in eduuh/inverter-view."""

import json
import re
import sys
import tomllib
import unittest
from pathlib import Path

NETWORK = Path(__file__).resolve().parents[1]
MONITORING = NETWORK.parent / "cluster/monitoring"
sys.path.insert(0, str(NETWORK))
import power_guard  # noqa: E402

HOUSE = tomllib.loads((NETWORK / "solar.toml").read_text(encoding="utf-8"))
HOST = HOUSE["container"]["address"].partition("/")[0]
SRNE = next(i for i in HOUSE["inverter"] if i.get("make") == "srne")


def manifest(name):
    return (MONITORING / name).read_text(encoding="utf-8")


class TheHouse(unittest.TestCase):
    def test_prometheus_reads_every_inverter(self):
        for inverter in HOUSE["inverter"]:
            self.assertRegex(manifest("inverter-bridge.yaml"), rf'targets: \[.*"{re.escape(HOST)}:{inverter["metrics_port"]}"')

    def test_the_srne_does_not_mix_with_the_growatts_history(self):
        """solar_* is the Growatt's: Grafana and the alerts take the most of it, without a topic."""
        for file, name in (("solar-mqtt-exporter.yaml", "sourceLabels: [topic]"), ("solar-history/scrape.yaml", "source_labels: [topic]")):
            self.assertIn(f"- {name}\n        regex: solar_assistant_(inverter|battery|total)_{SRNE['number']}\n        action: drop\n", manifest(file))

    def test_the_page_reads_the_srne(self):
        self.assertIn(f'"{HOST}:{SRNE["metrics_port"]}"', manifest("solar-history/scrape.yaml"))

    def test_the_main_grid_meter_reaches_the_page(self):
        """Home Assistant publishes it, the exporter names the series after the topic, the page asks for them."""
        mains = json.loads(manifest("solar-view/config.json"))["mains"]
        automation = (NETWORK / "homeassistant/automations-meters.yaml").read_text(encoding="utf-8")
        topics = re.findall(r"^ +topic: (\S+)$", automation, flags=re.M)
        self.assertEqual([topic.replace("/", "_") for topic in topics], [mains["topic"], mains["part"]["topic"]])
        self.assertRegex(manifest("solar-mqtt-exporter.yaml"), r"MQTT_TOPIC\n +value: \S+,meters/\+\n")
        self.assertFalse(any(topic.startswith("solar_assistant/") for topic in topics))

    def test_the_guards_defaults(self):
        """Used when its settings file is missing. It shuts the servers down on what it hears."""
        mqtt, guard = HOUSE["mqtt"], power_guard.Config()
        self.assertEqual(mqtt["broker"], "127.0.0.1")  # the container's own, so at HOST for the guard
        self.assertEqual((guard.mqtt_host, guard.mqtt_port, guard.mqtt_user, guard.prefix, guard.mqtt_pass_file.as_posix()),
                         (HOST, mqtt["port"], mqtt["user"], mqtt["prefix"], mqtt["password_file"]))
        self.assertEqual(guard.inverters, tuple(i["number"] for i in HOUSE["inverter"] if i["feeds_servers"]))

    def test_the_manifests(self):
        """They cannot read solar.toml."""
        exporter = manifest("solar-mqtt-exporter.yaml")
        self.assertIn(f'value: {HOUSE["mqtt"]["prefix"]}/+/+/state', exporter)
        for text in (exporter, manifest("solar-settings.yaml")):
            self.assertRegex(text, rf"MQTT_ADDRESS\n +value: {re.escape(HOST)}\n")
        for file in ("inverter-bridge.yaml", "solar-history/scrape.yaml"):
            self.assertIn(f'"{HOST}:{HOUSE["battery_metrics_port"]}"', manifest(file))


class Settings(unittest.TestCase):
    TEXT = manifest("solar-settings.yaml")

    def test_only_the_open_path_goes_without_signing_in(self):
        ingresses = [part for part in self.TEXT.split("\n---\n") if "\nkind: Ingress\n" in part]
        self.assertEqual(len(ingresses), 2)
        for part in ingresses:
            self.assertEqual("auth-url:" in part, "path: /settings/change\n" in part)
            self.assertEqual("auth-response-headers: X-authentik-username" in part, "path: /settings/change\n" in part)
            self.assertEqual(part.count("pathType: Exact"), part.count("path: /"))

    def test_the_page_knows_where_it_is(self):
        self.assertEqual(json.loads(manifest("solar-view/config.json"))["control"]["url"], "settings")

    def test_the_pod_runs_the_pinned_commit(self):
        commit = re.search(r"^    commit: ([0-9a-f]{40})$", self.TEXT, flags=re.M)[1]
        self.assertIn(f"\n  nameSuffix: -{commit[:7]}\n", self.TEXT)
        self.assertEqual(re.findall(r"name: solar-control-(\w+)", self.TEXT), [commit[:7]])


if __name__ == "__main__":
    unittest.main()
