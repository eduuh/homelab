"""network/solar_backfill.py: where weeks start, how counters are rebuilt, how it resumes."""

import contextlib
import io
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import solar_backfill as sb  # noqa: E402

NAIROBI = timezone(timedelta(hours=3))


def at(text):
    return int(datetime.fromisoformat(text).replace(tzinfo=NAIROBI).timestamp())


class Counter(unittest.TestCase):
    def test_week_starts_on_monday_in_nairobi(self):
        monday = at("2026-12-21T00:00")
        for moment in (monday, at("2026-12-24T13:00"), at("2026-12-27T23:59")):
            self.assertEqual(sb.week_start(moment), monday)
        self.assertEqual(sb.week_start(monday - 1), at("2026-12-14T00:00"))

    def test_adds_up_and_restarts_each_week(self):
        sunday, monday = at("2026-12-20T23:00"), at("2026-12-21T00:00")
        hours = [(sunday, 600), (monday, 1200), (monday + sb.HOUR, 0)]
        got = dict(sb.counter(hours, monday + 9 * sb.HOUR, monday + 9 * sb.HOUR, 99))
        self.assertAlmostEqual(got[sunday + 1800], 0.3)
        self.assertEqual(got[monday], 0)
        self.assertAlmostEqual(got[monday + 1800], 0.6)
        self.assertAlmostEqual(got[monday + sb.HOUR], 1.2)

    def test_never_passes_the_live_value_or_time(self):
        monday = at("2026-12-21T00:00")
        until = monday + 5400
        got = sb.counter([(monday, 1000), (monday + sb.HOUR, 1000)], until, monday + 9 * sb.HOUR, 1.1)
        self.assertLess(max(t for t, _ in got), until)
        self.assertEqual(max(v for _, v in got), 1.1)

    def test_unfinished_hour_is_left_out(self):
        monday = at("2026-12-21T00:00")
        got = sb.counter([(monday, 1000), (monday + sb.HOUR, 200)], monday + 9999, monday + 5000, 99)
        self.assertLess(max(t for t, _ in got), monday + sb.HOUR)


class Resume(unittest.TestCase):
    def test_windows_cover_everything_once_newest_first(self):
        until = at("2026-12-27T03:35") + 0.5
        got = list(sb.windows(until))
        self.assertEqual(got[0][1], until)
        self.assertEqual(got[-1][0], sb.START)
        for newer, older in zip(got, got[1:]):
            self.assertEqual(newer[0], older[1])

    def test_fills_only_before_the_oldest_sample(self):
        first, asked, written = at("2026-12-01T00:00"), [], []

        class Influx:
            def points(self, measurement, field, begin, end):
                asked.append((begin, end))
                return []

        class Store:
            def oldest(self, metric, topic):
                return None if metric == "solar_cpu_usage" else (first, 5.0)

            def write(self, metric, topic, points):
                written.extend(points)

        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(sb.backfill(Influx(), Store(), first + 60), 1)
        self.assertEqual(max(end for _, end in asked), first)
        self.assertIn("solar_cpu_usage: no live sample yet", out.getvalue())
        self.assertEqual(written, [])


if __name__ == "__main__":
    unittest.main()