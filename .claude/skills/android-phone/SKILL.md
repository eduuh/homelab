---
name: android-phone
description: Control or inspect the Android phone (Galaxy S23 Ultra) connected to this Windows PC over adb - screenshots, tapping, typing, opening apps, reading notifications, checking that ntfy and Home Assistant alerts can reach it. Use whenever a task involves the phone.
---

# Android phone

Use `scripts/phone.ps1` (Windows PowerShell). Its header lists every command.

1. `status` first. If the phone is not found, the user must plug it in, turn on
   USB debugging and accept the prompt. Samsung's Auto Blocker disables it.
2. `status`, `health`, `notifications` and `key` work while it is locked. The
   rest need it unlocked. Only the user can unlock it: never ask for the PIN.
3. For on-screen work use `ui`, then `tap`, then `ui` again to confirm. Prefer
   it to screenshots: it is exact and hides passwords.
4. For longer work, ask before `stayawake on`, and run `stayawake off` after.

Rules:

- The user types passwords and unlocks. The script refuses password fields.
- Ask before sending messages, buying, deleting or changing security settings.
- If another app or the notification shade comes to the front, the user is
  using the phone. Stop rather than fight for the screen.
- Screens and notifications are private: read only what the task needs, and
  use `notifications <app>` rather than listing everything.
- This repo is public. Never commit a serial number, screenshot or the
  `ntfy.sh` topic name. The script masks the topic; raw `adb` does not.

Samsung hides per-channel notification settings, and that page has no Do Not
Disturb override.
