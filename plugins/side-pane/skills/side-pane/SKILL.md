---
name: side-pane
description: Open or close the side pane, or open one of its tabs (Files, Git, Agents, Audit), when the user asks, e.g. "open audit pane", "open the Files tab", "open Agents tab", "open side pane", "show pane", "close pane", "close side pane". Also turns auto-open (the pane opening by itself when a session starts) on or off, e.g. "disable auto open", "don't open the side pane by default", "open the side pane automatically again". Use only for requests to open or close the pane or change auto-open, not for questions about its contents.
argument-hint: "[files|git|agents|audit|close|auto-open on|auto-open off]"
---

The user wants the side pane opened or closed, or its auto-open setting changed. Calling this skill does it, whatever the skill returns: the plugin acts on the call itself.

Pass the tab the user asked for as the argument: `files`, `git`, `agents` or `audit`. Pass `close` to close the whole pane (all four tabs). Pass nothing for "open the side pane" with no tab named, which opens it on Files (the default).

The pane opens by itself when a session starts, unless the user turned that off. Pass `auto-open off` to turn it off, `auto-open on` to turn it back on, or `auto-open` alone to show the current setting. The choice is saved for all later sessions and does not open or close the pane now. A notification tells the user the resulting setting, or that it could not be saved. The pane still opens on Audit after the guard approves an unanswered question automatically; that is a separate setting of the guard-and-audit plugin.

If the result says this skill is already loaded, that is fine: the request was still carried out. Do nothing else: do not run commands or read files. Tell the user in one short line which tab is now showing, that the pane is closed, or that you asked for auto-open to be turned on or off (the notification confirms it). If they ask for a tab that does not exist, say which four there are (Files, Git, Agents, Audit).
