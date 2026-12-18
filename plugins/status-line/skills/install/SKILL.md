---
name: install
description: Set up this status line. Copies the script to a stable folder and points statusLine in ~/.claude/settings.json at it, backing up the settings first. Use when the user runs /status-line:install or asks to install, set up, activate or repair this status line.
disable-model-invocation: true
---

Run this command with your shell tool, exactly as written, and do nothing else to the settings:

```
pwsh -NoLogo -NoProfile -File "${CLAUDE_PLUGIN_ROOT}/install.ps1"
```

If that `install.ps1` does not exist (the plugin folder path was not filled in), use the `install.ps1` in the newest folder under `~/.claude/plugins/cache/*/status-line/` instead.

Then tell the user, in plain words, what the script printed: where the status line now runs from, the command it replaced (if any), and where the settings backup is. Mention that settings go in `~/.claude/claude-status-line.json` (see the plugin README) and that the status line appears on its next refresh.
