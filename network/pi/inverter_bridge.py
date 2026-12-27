#!/usr/bin/env python3
"""Read the Growatt SPF inverter over USB and publish it like Solar Assistant.

The inverter has one serial port and two readers corrupt each other, so this runs
in place of Solar Assistant, in one of two spots:

  on its Pi          network/deploy-inverter-bridge.sh, MQTT only
  Proxmox LXC 104    network/deploy-inverter-lxc.sh, MQTT and Prometheus

Same MQTT topics and value formats, so Home Assistant and power_guard.py read it
unchanged. --metrics-port serves the same readings to Prometheus as inverter_*.

READ ONLY. It sends Modbus functions 3 and 4 and has no code for any other, so
it cannot change an inverter setting. Neither can Home Assistant while it runs:
nothing listens on the /set topics.

  inverter_bridge.py --dump   print every raw register once and exit
  inverter_bridge.py --once   print the decoded topics once and exit
  inverter_bridge.py          publish forever

Not published, because the inverter does not report them or their register is not
confirmed yet: weather and forecast, Pi health, generator charge current, power
saving, remote switch.

The kWh totals (total/*_energy) are left out on purpose. Solar Assistant sums them
itself and the broker does not retain them, so there is nothing to carry on from:
a count of our own would show up in Home Assistant as a false jump when Solar
Assistant takes over again. They pause while this runs. /metrics has the inverter's
own lifetime counters instead.

Home Assistant's discovery documents are left as Solar Assistant announced them;
a broker restart loses them until Solar Assistant runs again.

Standard library only. Protocol: "Growatt OffGrid SPF5000 Modbus RS485 RTU
Protocol" V0.11, a copy of which is in github.com/eduuh/growatt_exporter.
"""

import argparse
import os
import select
import signal
import socket
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

READ_HOLDING, READ_INPUT = 3, 4
BLOCK = 45  # a read may not cross a multiple of 45 registers


class ModbusError(Exception):
    pass


def crc16(data):
    crc = 0xFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return struct.pack("<H", crc)


def request(function, start, count, unit=1):
    if function not in (READ_HOLDING, READ_INPUT):
        raise ValueError(f"function {function} is not a read")
    if not 1 <= count <= BLOCK or start // BLOCK != (start + count - 1) // BLOCK:
        raise ValueError(f"cannot read {count} registers at {start} in one request")
    body = struct.pack(">BBHH", unit, function, start, count)
    return body + crc16(body)


def parse_response(frame, function, count, unit=1):
    if len(frame) < 5:
        raise ModbusError(f"short answer ({len(frame)} bytes)")
    if crc16(frame[:-2]) != frame[-2:]:
        raise ModbusError("bad checksum")
    if frame[0] != unit or frame[1] & 0x7F != function:
        raise ModbusError("answer to another request")
    if frame[1] & 0x80:
        raise ModbusError(f"inverter refused, code {frame[2]}")
    if frame[2] != count * 2 or len(frame) != count * 2 + 5:
        raise ModbusError("wrong length")
    return struct.unpack(f">{count}H", frame[3:-2])


class Port:
    """The serial line: 9600 baud, 8N1, raw."""

    GAP = 0.85  # seconds the protocol wants between commands

    def __init__(self, path):
        import termios  # Linux only; imported here so the tests load anywhere

        self.termios = termios
        self.last = 0.0
        self.fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        attrs = termios.tcgetattr(self.fd)
        attrs[0] = attrs[1] = attrs[3] = 0
        attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
        attrs[4] = attrs[5] = termios.B9600
        attrs[6][termios.VMIN] = attrs[6][termios.VTIME] = 0
        termios.tcsetattr(self.fd, termios.TCSANOW, attrs)

    def close(self):
        os.close(self.fd)

    def exchange(self, message, length):
        time.sleep(max(0.0, self.last + self.GAP - time.monotonic()))
        try:
            self.termios.tcflush(self.fd, self.termios.TCIOFLUSH)
        except self.termios.error as exc:  # not an OSError
            raise OSError(*exc.args) from exc
        os.write(self.fd, message)
        frame = b""
        deadline = time.monotonic() + 1.0
        while len(frame) < length and (left := deadline - time.monotonic()) > 0:
            if select.select([self.fd], [], [], left)[0]:
                frame += os.read(self.fd, 256)
                if len(frame) >= 5 and frame[1] & 0x80:
                    break  # an error answer is only 5 bytes
        self.last = time.monotonic()
        return frame


def read(port, function, start, count, tries=3):
    for attempt in range(tries):
        try:
            return parse_response(port.exchange(request(function, start, count), count * 2 + 5), function, count)
        except ModbusError:
            if attempt == tries - 1:
                raise


def dump(port):
    for name, function, starts in (("input", READ_INPUT, (0, 45, 90)), ("holding", READ_HOLDING, (0, 45, 90))):
        for start in starts:
            try:
                values = read(port, function, start, BLOCK, tries=2)
            except ModbusError as exc:
                print(f"{name} {start}: {exc}", flush=True)
                continue
            for i in range(0, BLOCK, 15):
                print(f"{name} {start + i:3}: " + " ".join(map(str, values[i:i + 15])), flush=True)


# ---------------------------------------------------------------- decoding --

# Checked against Solar Assistant on 2026-12-27: battery type 3, charger 1 and
# output 0 and 2. The rest follow the option lists it offers and the protocol
# document. A number missing here is not published, rather than guessed.
OUTPUT_PRIORITY = {0: "Solar/Battery/Utility", 1: "Solar first", 2: "Utility first", 3: "Solar/Utility/Battery"}
CHARGER_PRIORITY = {0: "Solar first", 1: "Solar and utility simultaneously", 2: "Solar only"}
BATTERY_TYPE = {0: "AGM", 1: "Flooded", 2: "User", 3: "Lithium BMS", 4: "User 2"}
# Solar Assistant's names other than "Grid" are unknown; nothing reads this.
DEVICE_MODE = {
    0: "Standby", 2: "Battery", 3: "Fault", 4: "Flash", 5: "Solar charging", 6: "Grid charging",
    7: "Solar and grid charging", 8: "Grid", 9: "Grid", 10: "Grid", 11: "Grid", 12: "Solar/Battery",
}


def u32(regs, i):
    return regs[i] << 16 | regs[i + 1]


def s32(regs, i):
    value = u32(regs, i)
    return value - (1 << 32) if value >> 31 else value


def decode_readings(regs):
    """Topic suffix -> number, from input registers 0-89."""
    volts = regs[17] / 100
    # The inverter counts discharge as positive; Solar Assistant counts charge.
    battery = -s32(regs, 77) / 10
    pv = [u32(regs, 3) / 10, u32(regs, 5) / 10]
    pv_volts = [regs[1] / 10, regs[2] / 10]
    soc = regs[18]
    if not 0 <= soc <= 100:
        raise ModbusError(f"battery at {soc}% makes no sense")
    current = battery / volts if volts else 0.0
    return {
        "battery_1/current": round(current, 1),
        "battery_1/power": round(battery),
        "battery_1/state_of_charge": soc,
        "battery_1/voltage": round(volts, 1),
        "inverter_1/ac_output_frequency": regs[23] / 100,
        "inverter_1/ac_output_voltage": regs[22] / 10,
        "inverter_1/battery_current": round(current, 1),
        "inverter_1/battery_power_from_ac": round(u32(regs, 13) / 10),
        "inverter_1/battery_voltage": round(volts, 1),
        "inverter_1/grid_frequency": regs[21] / 100,
        "inverter_1/grid_power": round(u32(regs, 36) / 10),
        "inverter_1/grid_voltage": regs[20] / 10,
        "inverter_1/load_apparent_power": round(u32(regs, 11) / 10),
        "inverter_1/load_percentage": round(regs[27] / 10),
        "inverter_1/load_power": round(u32(regs, 9) / 10),
        "inverter_1/pv_current_1": round(pv[0] / pv_volts[0], 1) if pv_volts[0] else 0,
        "inverter_1/pv_current_2": round(pv[1] / pv_volts[1], 1) if pv_volts[1] else 0,
        "inverter_1/pv_power": round(sum(pv)),
        "inverter_1/pv_power_1": round(pv[0]),
        "inverter_1/pv_power_2": round(pv[1]),
        "inverter_1/pv_voltage_1": pv_volts[0],
        "inverter_1/pv_voltage_2": pv_volts[1],
        "inverter_1/temperature": regs[25] / 10,
        "total/battery_power": round(battery),
        "total/battery_state_of_charge": soc,
        "total/bus_voltage": regs[19] / 10,
        **named("inverter_1/device_mode", DEVICE_MODE, regs[0]),
    }


def decode_counters(regs):
    """Metric -> lifetime kWh as the inverter counted them, from input registers 0-89."""
    return {
        "pv_energy_kwh_total": (u32(regs, 50) + u32(regs, 54)) / 10,
        "battery_charge_from_ac_energy_kwh_total": u32(regs, 58) / 10,
        "battery_discharge_energy_kwh_total": u32(regs, 62) / 10,
        "ac_discharge_energy_kwh_total": u32(regs, 66) / 10,
    }


def named(topic, names, value):
    return {topic: names[value]} if value in names else {}


def decode_settings(regs):
    """Topic suffix -> value, from holding registers 0-134."""
    return {
        **named("inverter_1/output_source_priority", OUTPUT_PRIORITY, regs[1]),
        **named("inverter_1/charger_source_priority", CHARGER_PRIORITY, regs[2]),
        **named("inverter_1/battery_type", BATTERY_TYPE, regs[39]),
        "inverter_1/serial_number": struct.pack(">5H", *regs[23:28]).decode("ascii", "replace"),
        "inverter_1/max_charge_current": regs[34],
        "inverter_1/battery_absorption_charge_voltage": regs[35] / 10,
        "inverter_1/battery_float_charge_voltage": regs[36] / 10,
        "inverter_1/to_grid_battery_capacity": round(regs[37] / 10),
        "inverter_1/max_grid_charge_current": regs[38],
        "inverter_1/shutdown_battery_capacity": round(regs[82] / 10),
        "inverter_1/back_to_battery_capacity": round(regs[95] / 10),
    }


# -------------------------------------------------------------------- mqtt --


class Mqtt:
    """As much of MQTT 3.1.1 as this needs: a will and retained QoS 0."""

    KEEPALIVE = 30

    def __init__(self, host, port, user, password, prefix):
        self.prefix = prefix
        self.sock = socket.create_connection((host, port), timeout=10)
        self.buffer = b""
        status = self.text(f"{prefix}/status")
        payload = (self.text("MQTT") + bytes([4, 0b11100110]) + struct.pack(">H", self.KEEPALIVE)
                   + self.text(f"inverter-bridge-{os.getpid()}") + status + self.text("offline")
                   + self.text(user) + self.text(password))
        self.send(0x10, payload)
        kind, body = self.receive(10)
        if kind != 0x20 or body[1:2] != b"\0":
            self.sock.close()
            raise ConnectionError(f"broker refused the login ({body.hex()})")

    @staticmethod
    def text(value):
        data = value.encode()
        return struct.pack(">H", len(data)) + data

    def send(self, header, body=b""):
        size, length = len(body), b""
        while True:
            size, digit = size >> 7, size & 0x7F
            length += bytes([digit | (0x80 if size else 0)])
            if not size:
                break
        self.sock.sendall(bytes([header]) + length + body)

    def packet(self):
        """Take one whole packet off the buffer, or None."""
        size = shift = 0
        for i in range(1, 5):
            if len(self.buffer) <= i:
                return None
            size |= (self.buffer[i] & 0x7F) << shift
            shift += 7
            if not self.buffer[i] & 0x80:
                break
        end = i + 1 + size
        if len(self.buffer) < end:
            return None
        result = self.buffer[0], self.buffer[i + 1:end]
        self.buffer = self.buffer[end:]
        return result

    def receive(self, timeout):
        """The next packet, or (None, b"") if none comes in time."""
        deadline = time.monotonic() + timeout
        while (found := self.packet()) is None:
            left = deadline - time.monotonic()
            if left <= 0 or not select.select([self.sock], [], [], left)[0]:
                return None, b""
            data = self.sock.recv(65536)
            if not data:
                raise ConnectionError("broker closed the connection")
            self.buffer += data
        return found

    def publish(self, suffix, value):
        self.send(0x31, self.text(f"{self.prefix}/{suffix}") + str(value).encode())

    def keep_alive(self):
        """Ping, and drop what the broker sent. Raises once it has gone."""
        self.send(0xC0)
        while self.receive(0)[0] is not None:
            pass

    def close(self):
        self.publish("status", "offline")
        self.send(0xE0)
        self.sock.close()


# -------------------------------------------------------------- prometheus --


class Metrics:
    """The last readings, served on /metrics.

    inverter_1/grid_voltage becomes inverter_grid_voltage{topic="solar_assistant_inverter_1"},
    next to the solar_grid_voltage with the same label that comes over MQTT.
    """

    STALE = 60  # seconds after which old readings are withheld, not repeated
    HIDDEN = ("inverter_1/serial_number",)

    def __init__(self, prefix="solar_assistant"):
        self.prefix = prefix
        self.lock = threading.Lock()
        self.values, self.counters, self.read_at = {}, {}, None

    def update(self, values, counters):
        with self.lock:
            self.values = {**self.values, **values}
            self.counters = counters
            self.read_at = time.monotonic()

    def render(self):
        with self.lock:
            values, counters, read_at = self.values, self.counters, self.read_at
        fresh = read_at is not None and time.monotonic() - read_at < self.STALE
        samples = {("inverter_up", "gauge"): [f" {int(fresh)}"]}
        if fresh:
            for name, value in counters.items():
                samples["inverter_" + name, "counter"] = [f" {value}"]
            for suffix, value in values.items():
                if suffix in self.HIDDEN:
                    continue
                device, name = suffix.split("/")
                label = f'topic="{self.prefix}_{device}"'
                if isinstance(value, str):
                    key, sample = f"inverter_{name}_info", f'{{{label},value="{value}"}} 1'
                else:
                    key, sample = f"inverter_{name}", f"{{{label}}} {value}"
                samples.setdefault((key, "gauge"), []).append(sample)
        return "".join(f"# TYPE {name} {kind}\n" + "".join(f"{name}{line}\n" for line in lines)
                       for (name, kind), lines in samples.items())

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


# --------------------------------------------------------------------- run --


def read_input(port):
    return read(port, READ_INPUT, 0, BLOCK) + read(port, READ_INPUT, 45, BLOCK)


def read_readings(port):
    return decode_readings(read_input(port))


def read_settings(port):
    return decode_settings(sum((read(port, READ_HOLDING, start, BLOCK) for start in (0, 45, 90)), ()))


class Bridge:
    INTERVAL = 5  # seconds between readings
    SETTINGS_EVERY = 6  # readings
    GIVE_UP = 60  # seconds without publishing a reading before it exits as failed

    def __init__(self, port, connect, capacity):
        self.port = port
        self.connect = connect
        self.capacity = capacity
        self.mqtt = None

    def publish(self, values):
        """Returns False when the broker is away; the next round reconnects."""
        try:
            if self.mqtt is None:
                self.mqtt = self.connect()
                self.mqtt.publish("status", "online")
                self.mqtt.publish("battery_1/capacity/state", self.capacity)
                print("connected to the broker", flush=True)
            for topic, value in values.items():
                self.mqtt.publish(f"{topic}/state", value)
            self.mqtt.keep_alive()
            return True
        except OSError as exc:
            print(f"broker: {exc}", flush=True)
            if self.mqtt is not None:
                self.mqtt.sock.close()
                self.mqtt = None
            return False

    def run(self):
        good, count = time.monotonic(), 0
        while True:
            started = time.monotonic()
            try:
                values = read_readings(self.port)
                if count % self.SETTINGS_EVERY == 0:
                    values.update(read_settings(self.port))
                if self.publish(values):
                    good, count = time.monotonic(), count + 1
                else:
                    count = 0  # so the settings go out again on reconnecting
            except ModbusError as exc:
                print(f"inverter: {exc}", flush=True)
            if time.monotonic() - good > self.GIVE_UP:
                print(f"nothing published for {self.GIVE_UP} s, giving up", flush=True)
                return 1
            time.sleep(max(0.0, started + self.INTERVAL - time.monotonic()))


class MetricsBridge(Bridge):
    """For the container, where there is nothing to hand the port back to: it never
    gives up, waits for a missing cable, and needs the broker for MQTT only."""

    def __init__(self, open_port, connect, capacity, metrics):
        super().__init__(None, connect, capacity)
        self.open_port = open_port
        self.metrics = metrics

    def step(self, count):
        """One round. Returns the count for the next one."""
        try:
            if self.port is None:
                self.port = self.open_port()
                print("serial port open", flush=True)
            regs = read_input(self.port)
            values = decode_readings(regs)
            if count % self.SETTINGS_EVERY == 0:
                values.update(read_settings(self.port))
        except ModbusError as exc:
            print(f"inverter: {exc}", flush=True)
            return count
        except OSError as exc:
            print(f"serial port: {exc}", flush=True)
            if self.port is not None:
                self.port.close()
                self.port = None
            return 0
        self.metrics.update(values, decode_counters(regs))
        if self.connect is None or self.publish(values):
            return count + 1
        return 0  # so the settings go out again on reconnecting

    def run(self):
        count = 0
        while True:
            started = time.monotonic()
            count = self.step(count)
            time.sleep(max(0.0, started + self.INTERVAL - time.monotonic()))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", default="/dev/ttyUSB0")
    parser.add_argument("--broker", default="127.0.0.1")
    parser.add_argument("--user", default="homeassistant")
    parser.add_argument("--password-file", type=Path)
    parser.add_argument("--prefix", default="solar_assistant", help="first element of every topic")
    parser.add_argument("--capacity", type=float, default=5.1, help="battery size in kWh")
    parser.add_argument("--metrics-port", type=int, help="serve Prometheus here; MQTT is then optional")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dump", action="store_true", help="print every raw register once and exit")
    mode.add_argument("--once", action="store_true", help="print the decoded topics once and exit")
    args = parser.parse_args(argv)
    if not (args.dump or args.once or args.password_file or args.metrics_port):
        parser.error("--password-file or --metrics-port is required to publish")

    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    connect = None
    if args.password_file:
        password = args.password_file.read_text(encoding="utf-8").strip()

        def connect():
            return Mqtt(args.broker, 1883, args.user, password, args.prefix)

    if args.metrics_port and not (args.dump or args.once):
        metrics = Metrics(args.prefix)
        metrics.serve(args.metrics_port)
        bridge = MetricsBridge(lambda: Port(args.port), connect, args.capacity, metrics)
        try:
            bridge.run()
        finally:
            if bridge.mqtt is not None:
                bridge.mqtt.close()

    port = Port(args.port)
    bridge = None
    try:
        if args.dump:
            dump(port)
        elif args.once:
            for topic, value in sorted({**read_readings(port), **read_settings(port)}.items()):
                print(topic, value)
        else:
            bridge = Bridge(port, connect, args.capacity)
            return bridge.run()
    finally:
        port.close()
        if bridge is not None and bridge.mqtt is not None:
            bridge.mqtt.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
