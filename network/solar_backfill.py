#!/usr/bin/env python3
"""Copy Solar Assistant's history into the solar-history store, once.

Solar Assistant keeps every reading since 2026-07-08 in an InfluxDB that only
listens on its Pi. This turns them into the solar_* series that
cluster/monitoring/solar-mqtt-exporter.yaml produces, up to the first live sample.

Each series is filled from its oldest sample in the store backwards, newest week
first, so a run that stopped halfway can simply be started again.

  ssh -L 8086:127.0.0.1:8086 solar-assistant@10.10.0.105
  kubectl -n monitoring port-forward svc/solar-history 8428:8428
  network/solar_backfill.py [--dry-run]

Not in that database: load in VA and percent, output frequency, charging from the
grid, and the inverter settings.
"""

import argparse
import json
import sys
import time
import urllib.parse
import urllib.request

START = 1783468800  # 2026-07-08 00:00 UTC, before the first reading
HOUR, WEEK = 3600, 7 * 86400
# Solar Assistant's kWh counters restart on Monday, 00:00 in Nairobi (UTC+3).
# 1970-01-05 was a Monday.
WEEK_OFFSET = 4 * 86400 - 3 * HOUR
STEP = 300  # seconds between the samples of a rebuilt counter

INVERTER, BATTERY = "solar_assistant_inverter_1", "solar_assistant_battery_1"
TOTAL, SYSTEM, WEATHER = "solar_assistant_total", "solar_assistant_system", "solar_assistant_weather"

# (measurement, field, [(metric, topic), ...])
GAUGES = [
    ("AC output voltage", "inverter_0", [("solar_ac_output_voltage", INVERTER)]),
    ("Battery current", "inverter_0", [("solar_battery_current", INVERTER), ("solar_current", BATTERY)]),
    ("Battery power", "combined", [("solar_battery_power", TOTAL), ("solar_power", BATTERY)]),
    ("Battery state of charge", "combined",
     [("solar_state_of_charge", BATTERY), ("solar_battery_state_of_charge", TOTAL)]),
    ("Battery voltage", "inverter_0", [("solar_battery_voltage", INVERTER), ("solar_voltage", BATTERY)]),
    ("Bus voltage", "combined", [("solar_bus_voltage", TOTAL)]),
    ("CPU temperature", "system", [("solar_cpu_temperature", SYSTEM)]),
    ("CPU usage", "system", [("solar_cpu_usage", SYSTEM)]),
    ("Cloud cover", "combined", [("solar_cloud_cover", WEATHER)]),
    ("Free memory", "system", [("solar_free_memory", SYSTEM)]),
    ("Free storage", "system", [("solar_free_storage", SYSTEM)]),
    ("Grid frequency", "inverter_0", [("solar_grid_frequency", INVERTER)]),
    ("Grid power", "combined", [("solar_grid_power", INVERTER)]),
    ("Grid voltage", "inverter_0", [("solar_grid_voltage", INVERTER)]),
    ("Inverter temperature", "inverter_0", [("solar_temperature", INVERTER)]),
    ("Load power", "combined", [("solar_load_power", INVERTER)]),
    ("Outside temperature", "combined", [("solar_outside_temperature", WEATHER)]),
    ("PV current 1", "inverter_0", [("solar_pv_current_1", INVERTER)]),
    ("PV current 2", "inverter_0", [("solar_pv_current_2", INVERTER)]),
    ("PV power", "combined", [("solar_pv_power", INVERTER)]),
    ("PV power 1", "inverter_0", [("solar_pv_power_1", INVERTER)]),
    ("PV power 2", "inverter_0", [("solar_pv_power_2", INVERTER)]),
    ("PV power predicted", "combined", [("solar_pv_power_predicted", WEATHER)]),
    ("PV voltage 1", "inverter_0", [("solar_pv_voltage_1", INVERTER)]),
    ("PV voltage 2", "inverter_0", [("solar_pv_voltage_2", INVERTER)]),
]
# Hourly Wh, stamped with the start of the hour. These are what its Totals page adds up.
COUNTERS = [
    ("Load power hourly", "solar_load_energy"),
    ("PV power hourly", "solar_pv_energy"),
    ("Grid power in hourly", "solar_grid_energy_in"),
    ("Grid power out hourly", "solar_grid_energy_out"),
    ("Battery power in hourly", "solar_battery_energy_in"),
    ("Battery power out hourly", "solar_battery_energy_out"),
]


def week_start(moment):
    return moment - (moment - WEEK_OFFSET) % WEEK


def counter(hours, until, now, live):
    """Hourly Wh -> [(second, kWh)], restarting each week like the live counter.

    Hours still being counted are left out. Nothing exceeds `live`, the first live
    value of the same week: a counter that steps down reads as a restart.
    """
    samples, total, week = [], 0.0, None
    for hour, energy in sorted(hours):
        if hour + HOUR > now:
            break
        if week_start(hour) != week:
            week, total = week_start(hour), 0.0
        for second in range(hour, hour + HOUR, STEP):
            if second < until:
                value = total + energy / 1000 * (second - hour) / HOUR
                samples.append((second, min(value, live) if week == week_start(until) else value))
        total += energy / 1000
    return [(second, round(value, 4)) for second, value in samples]


def windows(until):
    """Weeks before `until`, newest first."""
    end = until
    while end > START:
        begin = max(week_start(int(end) - 1), START)
        yield begin, end
        end = begin


class Influx:
    def __init__(self, url):
        self.url = url

    def points(self, measurement, field, begin, end):
        """[(milliseconds, value)] for begin <= time < end, in seconds."""
        query = (f'SELECT "{field}" FROM "{measurement}" '
                 f"WHERE time >= {round(begin * 1000)}ms AND time < {round(end * 1000)}ms")
        args = urllib.parse.urlencode({"db": "solar_assistant", "epoch": "ms", "q": query})
        with urllib.request.urlopen(f"{self.url}/query?{args}", timeout=120) as answer:
            result = json.load(answer)["results"][0]
        if "error" in result:
            raise RuntimeError(result["error"])
        return [(t, v) for t, v in result["series"][0]["values"] if v is not None] if "series" in result else []


class Store:
    def __init__(self, url, dry_run=False):
        self.url, self.dry_run = url, dry_run

    def oldest(self, metric, topic):
        """(second, value) of the oldest sample, or None."""
        found = []
        for function in ("tfirst_over_time", "first_over_time"):
            args = urllib.parse.urlencode(
                {"query": f'{function}({metric}{{topic="{topic}"}}[10y])', "nocache": 1})
            with urllib.request.urlopen(f"{self.url}/api/v1/query?{args}", timeout=120) as answer:
                result = json.load(answer)["data"]["result"]
            if not result:
                return None
            if len(result) > 1:
                raise RuntimeError(f"{metric}: {len(result)} series where one was expected")
            found.append(float(result[0]["value"][1]))
        return tuple(found)

    def write(self, metric, topic, points):
        if self.dry_run or not points:
            return
        line = json.dumps({"metric": {"__name__": metric, "topic": topic},
                           "timestamps": [t for t, _ in points], "values": [v for _, v in points]})
        request = urllib.request.Request(f"{self.url}/api/v1/import", line.encode(), method="POST")
        urllib.request.urlopen(request, timeout=120).close()


def backfill(influx, store, now):
    missing = 0
    for measurement, field, targets in GAUGES:
        for metric, topic in targets:
            first = store.oldest(metric, topic)
            if first is None:
                print(f"{metric}: no live sample yet, skipped")
                missing += 1
                continue
            count = 0
            for begin, end in windows(first[0]):
                points = influx.points(measurement, field, begin, end)
                store.write(metric, topic, points)
                count += len(points)
            print(f"{metric}: {count} samples", flush=True)
    for measurement, metric in COUNTERS:
        first = store.oldest(metric, TOTAL)
        if first is None:
            print(f"{metric}: no live sample yet, skipped")
            missing += 1
            continue
        until, live = first
        hours = [(t // 1000, v) for t, v in influx.points(measurement, "combined", START, until)]
        samples = counter(hours, until, now, live)
        this_week = [value for second, value in samples if second >= week_start(until)]
        print(f"{metric}: {len(samples)} samples, joins {this_week[-1] if this_week else 0:.2f} to {live:.2f} kWh",
              flush=True)
        for begin, end in windows(until):
            store.write(metric, TOTAL, [(t * 1000, v) for t, v in samples if begin <= t < end])
    return 1 if missing else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--influx", default="http://127.0.0.1:8086")
    parser.add_argument("--store", default="http://127.0.0.1:8428")
    parser.add_argument("--dry-run", action="store_true", help="read and count, write nothing")
    args = parser.parse_args()
    return backfill(Influx(args.influx), Store(args.store, args.dry_run), time.time())


if __name__ == "__main__":
    sys.exit(main())