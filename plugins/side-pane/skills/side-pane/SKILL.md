---
name: side-pane
description: Open or close the side pane, or open one of its tabs (Audit, Changes, Git, Agents), when the user asks, e.g. "open audit pane", "open the Changes tab", "open Agents tab", "open side pane", "show pane", "close pane", "close side pane". Use only for requests to open or close the pane, not for questions about its contents.
argument-hint: "[audit|changes|git|agents|close]"
---

The user wants the side pane opened or closed. Calling this skill does it, whatever the skill returns: the plugin acts on the call itself.

Pass the tab the user asked for as the argument: `audit`, `changes`, `git` or `agents`. Pass `close` to close the whole pane (all four tabs). Pass nothing for "open the side pane" with no tab named, which opens it on Audit (the default).

If the result says this skill is already loaded, that is fine: the pane was still opened or closed. Do nothing else: do not run commands or read files. Tell the user in one short line which tab is now showing, or that the pane is closed. If they ask for a tab that does not exist, say which four there are (Audit, Changes, Git, Agents).
