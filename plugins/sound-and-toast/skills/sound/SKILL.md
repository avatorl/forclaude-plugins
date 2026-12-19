---
name: sound
description: Set Claude CLI hook sounds to on, off, or critical alerts only (User env var CLI_SOUND). Use when the user says "sound on", "sound off", "sound alerts", "mute", "unmute", or "/sound".
argument-hint: on | off | alerts
allowed-tools: PowerShell([Environment]::SetEnvironmentVariable('CLI_SOUND'*), PowerShell([Environment]::GetEnvironmentVariable('CLI_SOUND'*)
---

Hooks read User env var `CLI_SOUND` on each run, so changes take effect immediately.

- `on` / unmute: all sounds. `[Environment]::SetEnvironmentVariable('CLI_SOUND','on','User')`
- `alerts`: only critical sounds (Claude needs permission, an MCP server asks something, Claude stopped because of an error, Claude finished and no reply within a minute). `[Environment]::SetEnvironmentVariable('CLI_SOUND','alerts','User')`
- `off` / mute: no sounds. `[Environment]::SetEnvironmentVariable('CLI_SOUND','off','User')`
- no argument: read `[Environment]::GetEnvironmentVariable('CLI_SOUND','User')` and cycle on → alerts → off → on (anything else → on).

Run with the PowerShell tool, then reply in one line: "Sound on", "Sound alerts only" or "Sound off".
