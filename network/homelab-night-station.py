#!/usr/bin/env python3
import datetime as dt
import json
import os
from pathlib import Path
import subprocess
from zoneinfo import ZoneInfo

ALARM = Path("/sys/class/rtc/rtc0/wakealarm")
PREPARED = Path("/run/homelab-night-prepared")


def run(args):
    return subprocess.check_output(args, text=True, timeout=20).strip()


def status():
    busy = []
    agents = json.loads(run([
        "runuser", "-u", "dush", "--", "/home/dush/.bin/workspan",
        "agent", "live", "--json",
    ]))
    if not agents["ok"]:
        raise RuntimeError("cannot read agent activity")
    if any(agent.get("state") != "done" for agent in agents["data"]["agents"]):
        busy.append("desktop agents are active or waiting")
    processes = run(["ps", "-eo", "comm="]).splitlines()
    work = {"claude", "copilot", "ffmpeg", "HandBrakeCLI", "rsync", "rclone",
            "borg", "restic", "make", "ninja", "cargo", "rustc", "cc1",
            "cc1plus", "gcc", "clang", "go", "npm", "node"}
    if work.intersection(process.strip() for process in processes):
        busy.append("desktop builds, transfers or media processing are active")
    sessions = run(["loginctl", "list-sessions", "--no-legend", "--no-pager"])
    for session in sessions.splitlines():
        properties = dict(line.split("=", 1) for line in run([
            "loginctl", "show-session", session.split()[0],
            "-p", "Type", "-p", "Class", "-p", "IdleHint",
        ]).splitlines())
        if (properties["Class"] == "user"
                and properties["Type"] in ("wayland", "x11", "tty")
                and properties["IdleHint"] != "yes"):
            busy.append("a desktop or local console session is active")
    guest = run(["virsh", "domstate", "intel-w-laptopvm"])
    if guest not in ("running", "shut off"):
        raise RuntimeError("worker VM is not in a stable state")
    return {"busy": busy, "guest_running": guest == "running"}


def main():
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    if command == "status":
        print(json.dumps(status()))
        return
    if command.startswith("prepare "):
        wake_at = int(command.split()[1])
        now = dt.datetime.now(ZoneInfo("Africa/Nairobi"))
        morning = now.replace(hour=9, minute=0, second=0, microsecond=0)
        if now.hour != 2 or wake_at != int(morning.timestamp()):
            raise RuntimeError("only today's 09:00 RTC wake can be prepared at 02:00")
        if status()["busy"]:
            raise RuntimeError("station is busy")
        run(["rtcwake", "-m", "no", "-t", str(wake_at)])
        if int(ALARM.read_text()) != wake_at:
            raise RuntimeError("RTC alarm does not match the requested wake")
        PREPARED.write_text(str(wake_at))
        print(json.dumps({"wake_at": wake_at}))
        return
    if command == "poweroff":
        now = dt.datetime.now(ZoneInfo("Africa/Nairobi"))
        if now.hour != 2 or not PREPARED.exists():
            raise RuntimeError("shutdown was not prepared")
        if int(ALARM.read_text()) != int(PREPARED.read_text()):
            raise RuntimeError("RTC alarm has changed")
        current = status()
        if current["busy"] or current["guest_running"]:
            raise RuntimeError("station or worker VM is still busy")
        print('{"poweroff":true}', flush=True)
        subprocess.check_call(["systemctl", "poweroff"], timeout=20)
        return
    raise RuntimeError("unsupported command")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"error": type(error).__name__}))
        raise SystemExit(1)
