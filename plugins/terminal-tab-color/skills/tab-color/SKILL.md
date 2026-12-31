---
name: tab-color
description: Change the Windows Terminal tab colour of this session's project, or show all the colours to choose from. Use when the user types /tab-color or says things like "make this tab blue", "change the tab colour", "show me the tab colours". Not for Claude Code's own theme or prompt bar (/theme, /color).
argument-hint: "[colour]"
allowed-tools: Bash(python -I -S "${CLAUDE_PLUGIN_ROOT}/scripts/tab_color.py":*)
---

# Tab colour

Each project keeps its tab colour in `<project>\.claude\tab-color.txt`. The commands below change that file and the tab.

Run them with the Bash tool (PowerShell if there is no Bash tool), exactly as written: no pipes, no other commands
around them, or the script can't find its tab. Use the session's primary working directory as `<project>`, in double
quotes and with forward slashes (`D:/GITHUB/website`).

| The user | Command |
|---|---|
| names no colour (just `/tab-color`), or wants to see the colours: open the chooser pane, where they pick with the arrow keys and Enter | `python -I -S "${CLAUDE_PLUGIN_ROOT}/scripts/tab_color.py" choose --project "<project>"` |
| names a colour: set it directly | `python -I -S "${CLAUDE_PLUGIN_ROOT}/scripts/tab_color.py" set blue --project "<project>"` |

Colours: red, orange, yellow, lime, green, teal, cyan, blue, navy, purple, magenta, pink, brown, gray. For any other
colour, use the closest one and say so.

Then reply in one short sentence based on what the script printed.
