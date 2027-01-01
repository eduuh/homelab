"""Run from the repo root: python3 -m unittest discover -s network/tests"""

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import power_guard as pg  # noqa: E402


SOC_TOPIC, GRID_TOPIC = pg.Config().topics(1)


class FakeHost:
    """Stands in for every command the guard runs, and records them."""

    def __init__(self, soc="10", grid="0"):
        self.soc, self.grid = soc, grid
        self.more = {}  # topic -> value, from other inverters
        self.calls = []
        self.published = []
        self.down = set()  # nodes and guests that have stopped
        self.stubborn = set()  # those that ignore a polite shutdown
        self.broken = set()  # tools that fail

    def __call__(self, cmd, timeout):
        self.calls.append(cmd)
        tool = cmd[0]
        if tool in self.broken:
            return 127, ""
        if tool == "mosquitto_pub":
            topic, body = cmd[cmd.index("-t") + 1], cmd[cmd.index("-m") + 1]
            self.published.append((topic, json.loads(body)))
        elif tool == "mosquitto_sub":
            lines = [(SOC_TOPIC, self.soc), (GRID_TOPIC, self.grid), *self.more.items()]
            lines = [(topic, value) for topic, value in lines if topic in cmd]
            return 27, "".join(f"{t} {v}\n" for t, v in lines if v is not None)
        elif tool == "ping":
            return (1 if cmd[-1] in self.down else 0), ""
        elif tool == "talosctl" and "shutdown" in cmd:
            self.stop(cmd[cmd.index("-n") + 1])
        elif tool in ("qm", "pct"):
            if cmd[1] == "shutdown":
                self.stop(cmd[2])
            elif cmd[1] == "stop":
                self.down.add(cmd[2])
            elif cmd[1] == "status":
                return 0, "status: stopped\n" if cmd[2] in self.down else "status: running\n"
        return 0, ""

    def stop(self, name):
        if name not in self.stubborn:
            self.down.add(name)

    def states(self):
        return [body for topic, body in self.published if topic == pg.STATE_TOPIC]

    def actions(self):
        """Every command that changes something, in order."""
        changing = {"shutdown", "stop", "poweroff", "-s"}
        return [c for c in self.calls if c[0] not in ("mosquitto_pub", "mosquitto_sub") and changing & set(c)]


class GuardTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        (self.dir / "pass").write_text("secret\n", encoding="utf-8")
        (self.dir / "talosconfig").write_text("x", encoding="utf-8")
        self.cfg = pg.Config(
            inverters=(1,),
            mqtt_pass_file=self.dir / "pass",
            talosconfig=self.dir / "talosconfig",
            state_dir=self.dir / "state",
            log_file=self.dir / "log",
            disabled_file=self.dir / "disabled",
        )
        self.host = FakeHost()
        which = mock.patch.object(pg.shutil, "which", return_value="/usr/local/bin/talosctl")
        which.start()
        self.addCleanup(which.stop)

    def guard(self, **mode):
        return pg.Guard(self.cfg, run=self.host, sleep=lambda s: None, **mode)

    def poll(self, times=1, **mode):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            for _ in range(times):
                code = self.guard(**mode).poll()
        self.out = out.getvalue()
        return code

    def count(self):
        return int((self.dir / "state/consecutive").read_text(encoding="utf-8"))

    # -- readings that must never shut anything down --

    def test_unusable_readings_are_blind_and_reset_the_count(self):
        for soc, grid in [(None, "0"), ("10", None), ("", "0"), ("nan", "0"), ("-5", "0"), ("0", "0"),
                          ("101", "0"), ("unavailable", "0"), ("10", "unknown"), ("1e1", "0")]:
            with self.subTest(soc=soc, grid=grid):
                self.host = FakeHost()
                self.poll(2)
                self.host.soc, self.host.grid = soc, grid
                self.poll()
                self.assertEqual(self.host.states()[-1], {"status": "blind", "reason": "no inverter reading"})
                self.assertEqual(self.count(), 0)
                self.assertEqual(self.host.actions(), [])

    def test_missing_mosquitto_or_password_is_not_a_flat_battery(self):
        self.host.broken = {"mosquitto_sub"}
        self.poll(5)
        self.assertEqual(self.host.states()[-1]["status"], "blind")
        (self.dir / "pass").unlink()
        self.host.broken = set()
        self.poll(5)
        self.assertEqual(self.host.actions(), [])

    def test_grid_present_never_fires_however_low_the_battery(self):
        self.host = FakeHost(soc="1", grid="230.4")
        self.poll(10)
        self.assertEqual(self.host.states()[-1], {
            "status": "ok", "soc": 1, "grid_v": 230.4, "on_battery": False,
            "confirmations": 0, "trigger_soc": 20, "armed": True})
        self.assertEqual(self.host.actions(), [])

    def test_healthy_battery_on_outage_only_reports(self):
        self.host = FakeHost(soc="80", grid="0")
        self.poll(10)
        self.assertEqual(self.host.states()[-1]["status"], "on_battery")
        self.assertEqual(self.host.actions(), [])

    # -- thresholds and counting --

    def test_thresholds(self):
        for soc, grid, status in [("20", "0", "counting"), ("20.0", "49.9", "counting"),
                                  ("20.1", "0", "on_battery"), ("20", "50", "ok")]:
            with self.subTest(soc=soc, grid=grid):
                self.host = FakeHost(soc, grid)
                self.guard().set_count(0)
                self.poll()
                self.assertEqual(self.host.states()[-1]["status"], status)

    def test_two_confirmations_do_not_act_and_the_third_does(self):
        self.poll(2)
        self.assertEqual([s["confirmations"] for s in self.host.states()], [1, 2])
        self.assertEqual(self.host.actions(), [])
        self.poll()
        self.assertEqual(self.host.states()[-1]["status"], "shutting_down")
        self.assertIn(["systemctl", "poweroff"], self.host.calls)

    def test_confirmations_must_be_consecutive(self):
        self.poll(2)
        self.host.grid = "230"
        self.poll()
        self.assertIn("cleared", self.out)
        self.host.grid = "0"
        self.poll(2)
        self.assertEqual(self.host.actions(), [])

    def test_corrupt_counter_starts_over(self):
        (self.dir / "state").mkdir()
        (self.dir / "state/consecutive").write_text("\0\0", encoding="utf-8")
        self.poll()
        self.assertEqual(self.count(), 1)

    # -- standing down --

    def test_disabled_file_stands_down(self):
        (self.dir / "disabled").touch()
        self.poll(5)
        self.assertEqual(self.host.states()[-1]["status"], "disabled")
        self.assertFalse(self.host.states()[-1]["armed"])
        self.assertEqual(self.host.actions(), [])

    def test_dry_run_touches_nothing_the_live_guard_uses(self):
        self.poll(1)
        published, log = len(self.host.published), (self.dir / "log").read_text(encoding="utf-8")
        self.poll(3, dry_run=True)
        self.assertIn("DRY RUN - would shut down", self.out)
        self.assertIn('"status": "shutting_down"', self.out)
        self.assertEqual(self.host.actions(), [])
        self.assertEqual(self.count(), 1)
        self.assertEqual(len(self.host.published), published)
        self.assertEqual((self.dir / "log").read_text(encoding="utf-8"), log)

    def test_status_reads_only(self):
        self.poll(2)
        published = len(self.host.published)
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(self.guard(status_only=True).status(), 0)
            self.host.soc = None
            self.assertEqual(self.guard(status_only=True).status(), 1)
        self.assertIn("consecutive  2", out.getvalue())
        self.assertEqual(self.count(), 2)
        self.assertEqual(len(self.host.published), published)

    # -- the shutdown itself --

    def test_shutdown_order(self):
        self.poll(3)
        talos = ["talosctl", "--talosconfig", str(self.dir / "talosconfig")]
        self.assertEqual(self.host.actions(), [
            talos + ["-e", "10.10.0.201", "-n", "10.10.0.201", "shutdown", "--wait=false"],
            talos + ["-e", "10.10.0.200", "-n", "10.10.0.200", "shutdown", "--wait=false"],
            ["qm", "shutdown", "102", "--timeout", "120"],
            ["pct", "shutdown", "101", "--timeout", "60"],
            ["qm", "shutdown", "100", "--timeout", "120"],
            ["rtcwake", "-m", "no", "-s", "1800"],
            ["systemctl", "poweroff"],
        ])

    def test_stubborn_guest_is_forced_and_stubborn_node_is_left(self):
        self.host.stubborn = {"102", "10.10.0.201"}
        self.poll(3)
        self.assertIn(["qm", "stop", "102"], self.host.calls)
        self.assertNotIn(["pct", "stop", "101"], self.host.calls)
        self.assertIn("10.10.0.201 still answering", self.out)
        self.assertEqual(self.host.actions()[-1], ["systemctl", "poweroff"])

    def test_host_still_powers_off_when_everything_else_fails(self):
        self.host.broken = {"talosctl", "qm", "pct", "rtcwake", "sync"}
        self.poll(3)
        self.assertIn("could not set RTC wake alarm", self.out)
        self.assertEqual(self.host.calls[-1], ["systemctl", "poweroff"])

    def test_a_bug_in_one_step_does_not_skip_the_rest(self):
        with mock.patch.object(pg.Guard, "pings", side_effect=RuntimeError("boom")):
            self.poll(3)
        self.assertIn("boom", self.out)
        self.assertIn(["qm", "shutdown", "100", "--timeout", "120"], self.host.calls)
        self.assertEqual(self.host.calls[-1], ["systemctl", "poweroff"])

    def test_no_talosctl_still_stops_guests(self):
        pg.shutil.which.return_value = None
        self.poll(3)
        self.assertIn("will lose power uncleanly", self.out)
        self.assertEqual(self.host.actions()[0][:3], ["qm", "shutdown", "102"])

    # -- several inverters --

    def two(self, first, second):
        """(charge, grid voltage) of each. Both power the servers."""
        self.cfg.inverters = (1, 2)
        self.host = FakeHost(*first)
        self.host.more = dict(zip(self.cfg.topics(2), second))

    def test_either_battery_running_flat_shuts_down(self):
        for first, second, flat in [(("90", "0"), ("15", "0"), 2), (("15", "0"), ("90", "0"), 1),
                                    (("90", "230"), ("15", "0"), 2), (("10", "230"), ("15", "0"), 2)]:
            with self.subTest(first=first, second=second):
                self.two(first, second)
                self.guard().set_count(0)
                self.poll(3)
                self.assertEqual((self.host.states()[-1]["status"], self.host.states()[-1]["inverter"]), ("shutting_down", flat))
                self.assertIn(["systemctl", "poweroff"], self.host.calls)

    def test_one_flat_on_mains_and_the_other_full_without_is_no_reason(self):
        """Neither is both low and without a grid."""
        self.two(("10", "230"), ("90", "0"))
        self.poll(10)
        self.assertEqual(self.host.states()[-1]["status"], "on_battery")
        self.assertEqual(self.host.actions(), [])

    def test_a_silent_one_is_reported_and_does_not_hide_a_flat_one(self):
        self.two(("90", "0"), (None, None))
        self.poll(5)
        self.assertEqual(self.host.states()[-1], {"status": "blind", "reason": "no reading of inverter 2"})
        self.assertEqual(self.host.actions(), [])
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self.guard(status_only=True).status(), 1)
        self.host.soc = "15"
        self.poll(3)
        self.assertIn(["systemctl", "poweroff"], self.host.calls)

    def test_a_flat_one_the_servers_have_left_is_no_reason(self):
        """They would be shut down again each time they start."""
        load = self.cfg.load_topic
        for loads, acts in ((("400", "0"), False), (("0", "400"), True), (("400", "350"), True),
                            (("0", "0"), True), (("400", None), True), ((None, "0"), True)):
            with self.subTest(loads=loads):
                self.two(("90", "230"), ("15", "0"))
                self.host.more.update(zip((load(1), load(2)), loads))
                self.guard().set_count(0)
                self.poll(3)
                self.assertEqual(["systemctl", "poweroff"] in self.host.calls, acts)
                self.assertEqual(self.host.states()[-1]["status"], "shutting_down" if acts else "ok")

    def test_the_one_in_use_can_be_silent(self):
        self.two((None, None), ("15", "0"))
        self.host.more[self.cfg.load_topic(2)] = "0"
        self.poll(3)
        self.assertIn(["systemctl", "poweroff"], self.host.calls)

    def test_one_that_does_not_power_the_servers_is_not_read(self):
        self.two(("90", "0"), ("5", "0"))
        self.cfg.inverters = (1,)
        self.poll(5)
        self.assertEqual(self.host.states()[-1]["status"], "on_battery")
        self.assertEqual(self.host.actions(), [])

    # -- Home Assistant --

    def test_discovery_is_announced_on_every_live_poll(self):
        self.poll(2)
        topics = [t for t, _ in self.host.published if t.startswith("homeassistant/")]
        self.assertEqual(len(topics), 8)
        self.assertIn("homeassistant/binary_sensor/power_guard/armed/config", topics)
        for topic, body in self.host.published:
            if topic.startswith("homeassistant/"):
                self.assertEqual((body["state_topic"], body["expire_after"]), (pg.STATE_TOPIC, 300))


class MainTest(unittest.TestCase):
    def test_unknown_argument_is_refused_not_run_live(self):
        with mock.patch.object(pg.Guard, "poll") as poll, contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):
                pg.main(["--dryrun"], {})
        poll.assert_not_called()

    def test_crash_is_reported_as_blind(self):
        for env, patch in [({"SOC_TRIGGER": "twenty"}, None), ({}, RuntimeError("boom"))]:
            with self.subTest(env=env), \
                    mock.patch.object(pg.Guard, "poll", side_effect=patch), \
                    mock.patch.object(pg.Guard, "publish") as publish, \
                    contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(pg.main(["--dry-run"], env), 1)
                self.assertEqual(publish.call_args.args[0]["status"], "blind")
                self.assertNotIn("armed", publish.call_args.args[0])
                self.assertIn("NOT guarding", out.getvalue())

    def test_environment_overrides(self):
        cfg = pg.Config.from_env({"SOC_TRIGGER": "25.5", "CONFIRMATIONS": "2", "CLUSTER_NODES": "a b", "MQTT_HOST": ""})
        self.assertEqual((cfg.soc_trigger, cfg.confirmations, cfg.cluster_nodes, cfg.mqtt_host),
                         (25.5, 2, ("a", "b"), "10.10.0.205"))

    def test_settings_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "env"
            self.assertEqual(pg.read_env(file), {})
            file.write_text("# made by a script\nMQTT_HOST=10.0.0.9\nMQTT_PORT=1884\nPREFIX=pv\nINVERTERS=1 3\n", encoding="utf-8")
            seen = []
            with mock.patch.object(pg.Guard, "poll", autospec=True, side_effect=lambda guard: seen.append(guard.cfg) or 0):
                self.assertEqual(pg.main(["--dry-run"], {"POWER_GUARD_ENV": str(file), "MQTT_HOST": "10.0.0.8"}), 0)
        cfg = seen[0]
        self.assertEqual((cfg.mqtt_host, cfg.mqtt_port, cfg.inverters), ("10.0.0.8", 1884, (1, 3)))
        self.assertEqual(cfg.topics(3), ("pv/battery_3/state_of_charge/state", "pv/inverter_3/grid_voltage/state"))

    @unittest.skipUnless(sys.platform == "linux", "flock is Linux-only")
    def test_second_live_guard_stands_aside(self):
        with tempfile.TemporaryDirectory() as tmp:
            with pg.only_one(Path(tmp)) as first, pg.only_one(Path(tmp)) as second:
                self.assertEqual((first, second), (True, False))
            with pg.only_one(Path(tmp)) as again:
                self.assertTrue(again)


class RunTest(unittest.TestCase):
    def test_never_raises(self):
        self.assertEqual(pg.run(["definitely-not-a-command"], 5), (127, ""))
        code, out = pg.run([sys.executable, "-c", "print('hi')"], 30)
        self.assertEqual((code, out.strip()), (0, "hi"))

    def test_timeout_keeps_partial_output(self):
        script = "import time; print('partial', flush=True); time.sleep(30)"
        code, out = pg.run([sys.executable, "-c", script], 3)
        self.assertEqual((code, out.strip()), (124, "partial"))


if __name__ == "__main__":
    unittest.main()
