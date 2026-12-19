---
name: notifications
description: Turn Claude Code Windows toast notifications off or on for the current session only (next session starts with them on). Use when the user says "notifications off", "notifications on", "no toasts", or "/notifications".
argument-hint: on | off
allowed-tools: PowerShell(New-Item -ItemType File -Force "$env:TEMP\claude-notifications-off\$env:CLAUDE_CODE_SESSION_ID"*), PowerShell(Remove-Item "$env:TEMP\claude-notifications-off\$env:CLAUDE_CODE_SESSION_ID"*), PowerShell(Test-Path "$env:TEMP\claude-notifications-off\$env:CLAUDE_CODE_SESSION_ID"*)
---

The toast hook (`notifyToast.ps1` script of the sound-and-toast plugin) shows nothing for a session whose flag file
`%TEMP%\claude-notifications-off\<session id>` exists. Commands get this session's id in `$env:CLAUDE_CODE_SESSION_ID`.
A new session has a new id, so toasts are on again by default. Sounds are separate (`/sound`).

Run exactly one of these with the PowerShell tool:

- `off`: `New-Item -ItemType File -Force "$env:TEMP\claude-notifications-off\$env:CLAUDE_CODE_SESSION_ID" | Out-Null`
- `on`: `Remove-Item "$env:TEMP\claude-notifications-off\$env:CLAUDE_CODE_SESSION_ID" -ErrorAction SilentlyContinue`
- no argument: toggle; check with `Test-Path "$env:TEMP\claude-notifications-off\$env:CLAUDE_CODE_SESSION_ID"` (True means off now, so turn on).

Then reply in one line: "Notifications off for this session" or "Notifications on".
