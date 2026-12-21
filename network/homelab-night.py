#!/usr/bin/env python3
import argparse
import base64
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import time
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

DIRECTORY = Path("/etc/homelab-night")
STATE = Path("/var/lib/homelab-night/state.json")
ZONE = ZoneInfo("Africa/Nairobi")
NODES = ("10.10.0.201", "10.10.0.200")
MACS = ("a4:ae:12:27:fb:c3", "b0:41:6f:0f:31:ae")


def run(args, timeout=30):
    result = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        # Command arguments or stderr may contain credentials.
        raise RuntimeError(f"{args[0]} failed (exit {result.returncode})")
    return result.stdout


def station(action):
    return json.loads(run([
        "ssh", "-i", str(DIRECTORY / "station-key"),
        "-o", "BatchMode=yes", "-o", "ConnectTimeout=8",
        "-o", "StrictHostKeyChecking=yes",
        "-o", f"UserKnownHostsFile={DIRECTORY / 'known_hosts'}",
        "root@10.10.0.204", action,
    ]))


def request(url, headers=None, context=None):
    try:
        with urllib.request.urlopen(
            urllib.request.Request(url, headers=headers or {}),
            context=context, timeout=15,
        ) as response:
            return json.load(response)
    except Exception:
        raise RuntimeError("API unavailable or invalid response") from None


def cluster(config, path):
    context = ssl.create_default_context(
        cadata=base64.b64decode(config["ca"]).decode()
    )
    return request(config["server"] + path,
                   {"Authorization": "Bearer " + config["token"]}, context)


def busy_reasons(config):
    reasons = []
    sab = request("https://sabnzbd.eduuh.com/api?" + urllib.parse.urlencode({
        "apikey": config["sab"], "output": "json", "mode": "queue",
    }))["queue"]
    # A paused or stalled download is still unfinished work.
    if int(sab["noofslots"]) or sab["slots"]:
        reasons.append("SABnzbd has unfinished downloads")
    history = request("https://sabnzbd.eduuh.com/api?" + urllib.parse.urlencode({
        "apikey": config["sab"], "output": "json", "mode": "history",
    }))["history"]
    if any(slot["status"] not in ("Completed", "Failed", "Deleted")
           for slot in history["slots"]):
        reasons.append("SABnzbd is processing media")
    for app in ("sonarr", "radarr"):
        headers = {"X-Api-Key": config[app]}
        base = f"https://{app}.eduuh.com/api/v3"
        if request(base + "/queue", headers)["totalRecords"]:
            reasons.append(f"{app} has downloads or imports queued")
        commands = request(base + "/command", headers)
        if any(command["status"] in ("queued", "started") for command in commands):
            reasons.append(f"{app} is processing media")
    headers = {"X-Emby-Token": config["jellyfin"]}
    sessions = request("https://jellyfin.eduuh.com/Sessions", headers)
    if any(session.get("NowPlayingItem") for session in sessions):
        reasons.append("Jellyfin playback is active")
    tasks = request("https://jellyfin.eduuh.com/ScheduledTasks", headers)
    if any(task["State"] == "Running" for task in tasks):
        reasons.append("Jellyfin background work is active")
    jobs = cluster(config, "/apis/batch/v1/jobs")["items"]
    if any(job.get("status", {}).get("active", 0) for job in jobs):
        reasons.append("Kubernetes jobs or backups are active")
    volumes = cluster(
        config, "/apis/longhorn.io/v1beta2/namespaces/longhorn-system/volumes"
    )["items"]
    for volume in volumes:
        status = volume["status"]
        if (status["state"] not in ("attached", "detached")
                or status["robustness"] not in ("healthy", "unknown")
                or status.get("restoreRequired")
                or status.get("restoreInitiated")):
            reasons.append("Longhorn has unhealthy or transitioning storage")
            break
    backups = cluster(
        config, "/apis/longhorn.io/v1beta2/namespaces/longhorn-system/backups"
    )["items"]
    if any(backup.get("status", {}).get("state", "") not in
           ("Completed", "Error", "Unknown") for backup in backups):
        reasons.append("Longhorn backups are pending or running")
    reasons.extend(station("status")["busy"])
    return reasons


def save(state):
    STATE.parent.mkdir(parents=True, exist_ok=True)
    temporary = STATE.with_suffix(".tmp")
    temporary.write_text(json.dumps(state) + "\n")
    temporary.replace(STATE)


def talos(ip, command):
    return run([
        "talosctl", "--talosconfig", "/etc/power-guard/talosconfig",
        "-e", ip, "-n", ip, *command,
    ], timeout=90)


def reachable(ip, port):
    try:
        with socket.create_connection((ip, port), timeout=3):
            return True
    except OSError:
        return False


def stop_node(ip):
    talos(ip, ["shutdown", "--wait=false"])
    deadline = time.monotonic() + 300
    while time.monotonic() < deadline:
        if ip == NODES[0]:
            if not station("status")["guest_running"]:
                return
        elif not reachable(ip, 50000) and not reachable(ip, 6443):
            return
        time.sleep(5)
    raise RuntimeError(f"node {ip} did not shut down; stopping the sequence")


def shutdown(config, now):
    today = now.date().isoformat()
    if now.hour != 2 or now.minute >= 5:
        return {"decision": "outside shutdown window"}
    previous = json.loads(STATE.read_text()) if STATE.exists() else {}
    if previous.get("date") == today or previous.get("wake_required"):
        return previous
    # Claim this night's decision before polling: failures and restarts must
    # never turn "skip the entire night" into a late shutdown.
    state = {"date": today, "decision": "skipped", "wake_required": False}
    save(state)
    if not (DIRECTORY / "enabled").exists():
        state["reason"] = "disabled until wake has been verified"
        save(state)
        return state
    try:
        reasons = busy_reasons(config)
        if reasons:
            state["reason"] = "; ".join(reasons)
        else:
            for ip in NODES:
                talos(ip, ["version", "--short"])
            wake_at = now.replace(hour=9, minute=0, second=0, microsecond=0)
            prepared = station(f"prepare {int(wake_at.timestamp())}")
            if prepared["wake_at"] != int(wake_at.timestamp()):
                raise RuntimeError("station RTC wake was not confirmed")
            # A fresh check catches work that started while preparing the RTC.
            reasons = busy_reasons(config)
            if reasons:
                state["reason"] = "; ".join(reasons)
            else:
                state.update(decision="shutting_down", wake_required=True)
                save(state)
                for ip in NODES:
                    stop_node(ip)
                station("poweroff")
                state["decision"] = "sleeping"
    except Exception as error:
        state["reason"] = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        if state["wake_required"]:
            state["decision"] = "shutdown_incomplete"
    save(state)
    return state


def wake(config, now):
    if now.hour != 9 or now.minute > 15:
        return {"decision": "outside wake window"}
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    if not state.get("wake_required"):
        return state
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as connection:
        connection.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        for mac in MACS:
            packet = bytes.fromhex("ff" * 6 + mac.replace(":", "") * 16)
            connection.sendto(packet, ("10.10.0.255", 9))
    try:
        nodes = cluster(config, "/api/v1/nodes")["items"]
        ready = {node["metadata"]["name"] for node in nodes if any(
            condition["type"] == "Ready" and condition["status"] == "True"
            for condition in node["status"].get("conditions", [])
        )}
        if ({"amd-w-minipc", "intel-w-laptopvm"} <= ready
                and station("status")["guest_running"]):
            state.update(decision="awake", wake_required=False)
        else:
            state["decision"] = "waking"
    except Exception:
        state["decision"] = "waking"
    save(state)
    return state


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("status", "shutdown", "wake"))
    args = parser.parse_args()
    config = json.loads((DIRECTORY / "config.json").read_text())
    STATE.parent.mkdir(parents=True, exist_ok=True)
    with (STATE.parent / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        now = dt.datetime.now(ZONE)
        if args.action == "status":
            result = {"busy": busy_reasons(config),
                      "enabled": (DIRECTORY / "enabled").exists()}
        elif args.action == "shutdown":
            result = shutdown(config, now)
        else:
            result = wake(config, now)
        print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"error": str(error) if isinstance(error, RuntimeError)
                          else type(error).__name__}))
        raise SystemExit(1)
