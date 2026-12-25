"""Publish the names of the devices the firewall knows, for the Activity page.

opnsense-exporter cannot read Kea's leases on OPNsense 26.1 (opnsense-exporter.yaml).
This runs beside it because the API key is root's: only names leave this pod.
"""
import base64
import json
import os
import pathlib
import ssl
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

API = "https://10.10.0.1/api/"
METRIC = "opnsense_device_name_updated_seconds"
# The web GUI's self-signed certificate, valid to 2027-05-28. When OPNsense gets a new one,
# export it from System -> Trust -> Certificates; until then every request here fails.
CERTIFICATE = pathlib.Path(__file__).with_name("opnsense.crt")


def pinned():
    context = ssl.create_default_context(cafile=CERTIFICATE)
    # It names OPNsense.internal, not the address. Only this one certificate is trusted, so the name adds nothing.
    context.check_hostname = False
    return context


def rows(path):
    login = f"{os.environ['OPNSENSE_EXPORTER_OPS_API_KEY']}:{os.environ['OPNSENSE_EXPORTER_OPS_API_SECRET']}"
    request = urllib.request.Request(API + path, headers={"Authorization": "Basic " + base64.b64encode(login.encode()).decode()})
    with urllib.request.urlopen(request, timeout=8, context=pinned()) as answer:
        body = json.load(answer)
    return body["rows"] if isinstance(body, dict) else body


def merge(arp, leases, reservations):
    """{mac: (name, maker)}. A reservation's name was chosen here, so it beats what the device calls itself."""
    found = {}
    for mac, name, maker in (
            [(r["mac"], "", r.get("manufacturer")) for r in arp]
            + [(r["hwaddr"], r.get("hostname"), r.get("mac_info")) for r in leases]
            + [(r["hw_address"], r.get("hostname"), "") for r in reservations]):
        old = found.get(mac.lower(), ("", ""))
        found[mac.lower()] = ((name or "").rstrip(".") or old[0], maker or old[1])
    return {mac: known for mac, known in found.items() if any(known)}


def metrics(devices, now):
    # Devices choose their own hostname, so it is untrusted text.
    quote = lambda s: s.replace("\\", r"\\").replace('"', r"\"").replace("\n", r"\n")
    lines = [f"# HELP {METRIC} When the firewall last gave this name and maker for a device.", f"# TYPE {METRIC} gauge"]
    lines += [f'{METRIC}{{mac="{quote(mac)}",name="{quote(name)}",maker="{quote(maker)}"}} {int(now)}'
              for mac, (name, maker) in sorted(devices.items())]
    return "\n".join(lines) + "\n"


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            devices = merge(rows("diagnostics/interface/search_arp"), rows("kea/leases4/search"), rows("kea/dhcpv4/searchReservation"))
            status, body = 200, metrics(devices, time.time())
        except (OSError, ValueError, KeyError) as error:
            print(f"OPNsense did not answer: {error!r}", flush=True)
            status, body = 502, "OPNsense did not answer\n"
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("", 8081), Handler).serve_forever()
