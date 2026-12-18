---
name: side-pane
description: Open or close the side pane, or open one of its tabs (Audit, Changes, Agents), when the user asks, e.g. "open audit pane", "open the Changes tab", "open Agents tab", "open side pane", "close pane", "close side pane". Use only for requests to open or close the pane, not for questions about its contents.
argument-hint: "[audit|changes|agents|close]"
---

The user wants the side pane opened or closed.

Requested tab: $ARGUMENTS

The pane has three tabs: Audit (the default), Changes and Agents. Pass the tab the user asked for as the argument when you call this skill: `audit`, `changes` or `agents`; pass `close` to close the whole pane (all three tabs). Pass nothing for "open the side pane" with no tab named, which opens it on Audit.

Opening or closing the pane happens as this skill loads. Do nothing else: do not run commands or read files. Tell the user in one short line which tab is now showing, or that the pane is closed. If they ask for a tab that does not exist, say which three there are.
