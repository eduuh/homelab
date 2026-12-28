#!/usr/bin/env python3
"""Read each SRNE battery over USB and serve the readings to Prometheus.

Runs in Proxmox LXC 104 next to inverter_bridge.py; network/deploy-inverter-lxc.sh
installs it. The inverter sees the batteries as one. This sees each of them: its
share of the current, its cells and its temperatures.

Read only: request() can build one command, 0x42, "get analog data".

Not over MQTT, on purpose. power_guard.py shuts servers down on what it reads
there, so a second set of battery readings stays off the broker.

  battery_reader.py --once   print the readings once and exit
  battery_reader.py          serve them forever

One cable is enough for both SR-EOS02B-24: they are linked BAT-OUT to BAT-IN, and
the one with the cable answers for the other. Protocol: 9600 8N1, ASCII frames in
the style of Pace. The fields were worked out from the answers and checked against
the inverter on 2026-12-28: charge within a point, current within 4% discharging and
9% charging. Positive current is charging.

Standard library only.
"""

import argparse
import os
import select
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

GET_ANALOG = 0x42


class BatteryError(Exception):
    pass


def checksum(text):
    return -sum(text.encode()) & 0xFFFF


def length_field(count):
    """The number of characters that follow, behind a check digit of its own."""
    return (-sum(int(digit, 16) for digit in f"{count:03X}") & 0xF) << 12 | count


def request(pack):
    body = f"250046{GET_ANALOG:02X}{length_field(2):04X}{pack:02X}"
    return f"~{body}{checksum(body):04X}\r".encode()


def parse_response(frame, pack):
    """Metric name -> number, or a list of numbers for the cells and temperatures."""
    try:
        text = frame.decode("ascii")
        if text[:1] != "~" or text[-1:] != "\r" or len(text) < 18:
            raise BatteryError(f"incomplete answer ({len(frame)} bytes)")
        body, check = text[1:-5], int(text[-5:-1], 16)
        if checksum(body) != check:
            raise BatteryError("bad checksum")
        if body[6:8] != "00":
            raise BatteryError(f"refused, code {body[6:8]}")
        if int(body[8:12], 16) != length_field(len(body) - 12):
            raise BatteryError("wrong length")
        data = bytes.fromhex(body[12:])
    except ValueError as exc:  # UnicodeDecodeError is one too
        raise BatteryError("garbled answer") from exc

    at = 0

    def take(size, signed=False):
        nonlocal at
        if at + size > len(data):
            raise BatteryError("answer too short for its fields")
        at += size
        return int.from_bytes(data[at - size:at], "big", signed=signed)

    take(1)
    if (answered := take(1)) != pack:
        raise BatteryError(f"answer from battery {answered}")
    cells = [take(2) / 1000 for _ in range(take(1))]
    temperatures = [take(2, True) / 10 for _ in range(take(1))]
    current, voltage, remaining = take(2, True) / 100, take(2) / 100, take(2) / 100
    take(1)  # how many fields follow
    full, cycles, design, charge = take(2) / 100, take(2), take(2) / 100, take(2)
    if charge > 100 or not cells:
        raise BatteryError(f"{charge}% and {len(cells)} cells make no sense")
    return {
        "voltage": voltage,
        "current": current,
        "power": round(voltage * current, 1),
        "state_of_charge": charge,
        "remaining_ah": remaining,
        "full_ah": full,
        "design_ah": design,
        "cycles": cycles,
        "cell_voltage": cells,
        "temperature": temperatures,
    }


class Port:
    """The serial line: 9600 baud, 8N1, raw."""

    def __init__(self, path):
        import termios  # Linux only; imported here so the tests load anywhere

        self.termios = termios
        self.fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        try:
            attrs = termios.tcgetattr(self.fd)
            attrs[0] = attrs[1] = attrs[3] = 0
            attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
            attrs[4] = attrs[5] = termios.B9600
            attrs[6][termios.VMIN] = attrs[6][termios.VTIME] = 0
            termios.tcsetattr(self.fd, termios.TCSANOW, attrs)
        except termios.error as exc:  # not an OSError
            os.close(self.fd)
            raise OSError(*exc.args) from exc

    def close(self):
        os.close(self.fd)

    def exchange(self, message, timeout=1.5):
        try:
            self.termios.tcflush(self.fd, self.termios.TCIOFLUSH)
        except self.termios.error as exc:
            raise OSError(*exc.args) from exc
        os.write(self.fd, message)
        frame = b""
        deadline = time.monotonic() + timeout
        while not frame.endswith(b"\r") and (left := deadline - time.monotonic()) > 0:
            if select.select([self.fd], [], [], left)[0]:
                data = os.read(self.fd, 1024)
                if not data:
                    raise OSError("the cable is gone")
                frame += data
        return frame


def read(port, pack, tries=3):
    for attempt in range(tries):
        try:
            return parse_response(port.exchange(request(pack)), pack)
        except BatteryError:
            if attempt == tries - 1:
                raise


class Metrics:
    """The last readings of each battery, served on /metrics as battery_pack_*."""

    STALE = 60  # seconds after which old readings are withheld, not repeated
    LISTS = {"cell_voltage": "cell", "temperature": "sensor"}

    def __init__(self, packs):
        self.lock = threading.Lock()
        self.readings = dict.fromkeys(packs)  # pack -> (when, values)

    def update(self, pack, values):
        with self.lock:
            self.readings[pack] = time.monotonic(), values

    def render(self):
        with self.lock:
            readings = dict(self.readings)
        samples = {"up": []}
        for pack, reading in readings.items():
            fresh = reading is not None and time.monotonic() - reading[0] < self.STALE
            samples["up"].append(f'{{pack="{pack}"}} {int(fresh)}')
            for name, value in reading[1].items() if fresh else ():
                lines = samples.setdefault(name, [])
                if name in self.LISTS:
                    lines += [f'{{pack="{pack}",{self.LISTS[name]}="{i}"}} {v}' for i, v in enumerate(value, 1)]
                else:
                    lines.append(f'{{pack="{pack}"}} {value}')
        return "".join(f"# TYPE battery_pack_{name} gauge\n"
                       + "".join(f"battery_pack_{name}{line}\n" for line in lines)
                       for name, lines in samples.items())

    def serve(self, port, host="0.0.0.0"):
        metrics = self

        class Handler(BaseHTTPRequestHandler):
            timeout = 10

            def do_GET(self):
                found = self.path == "/metrics"
                body = metrics.render().encode() if found else b"try /metrics\n"
                self.send_response(200 if found else 404)
                self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        server = ThreadingHTTPServer((host, port), Handler)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return server


class Reader:
    """Never gives up: it waits for a missing cable and a silent battery."""

    INTERVAL = 10  # seconds between readings

    def __init__(self, open_port, packs, metrics):
        self.open_port, self.packs, self.metrics = open_port, packs, metrics
        self.port = None
        self.said = {}

    def say(self, about, message):
        """Log a change, not the same fault every ten seconds."""
        if self.said.get(about) != message:
            self.said[about] = message
            print(f"{about}: {message}", flush=True)

    def step(self):
        try:
            if self.port is None:
                self.port = self.open_port()
                self.say("serial port", "open")
            for pack in self.packs:
                try:
                    self.metrics.update(pack, read(self.port, pack))
                    self.say(f"battery {pack}", "reading")
                except BatteryError as exc:
                    self.say(f"battery {pack}", str(exc))
        except OSError as exc:
            self.say("serial port", str(exc))
            if self.port is not None:
                self.port.close()
                self.port = None

    def run(self):
        while True:
            started = time.monotonic()
            self.step()
            time.sleep(max(0.0, started + self.INTERVAL - time.monotonic()))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", default="/dev/battery")
    parser.add_argument("--packs", type=int, default=2, help="how many batteries are linked together")
    parser.add_argument("--metrics-port", type=int, default=9106)
    parser.add_argument("--once", action="store_true", help="print the readings once and exit")
    args = parser.parse_args(argv)
    packs = range(1, args.packs + 1)

    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    metrics = Metrics(packs)
    if args.once:
        port = Port(args.port)
        try:
            for pack in packs:
                metrics.update(pack, read(port, pack))
        finally:
            port.close()
        print(metrics.render(), end="")
        return 0
    metrics.serve(args.metrics_port)
    Reader(lambda: Port(args.port), packs, metrics).run()


if __name__ == "__main__":
    sys.exit(main())
