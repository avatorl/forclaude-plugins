# forclaude-plugins

Small plugins that make [Claude Code](https://claude.com/claude-code) nicer to use on Windows, by avatorl.

This is one marketplace, named `avatorl`. Add it once, then install whichever plugins you want:

```
/plugin marketplace add avatorl/forclaude-plugins
```

All six plugins are for Windows. Each has its own README with the full details and an MIT license.

## Plugins in this marketplace

| Plugin | What it does | Install |
|---|---|---|
| [guard-and-audit](#guard-and-audit) | A safety check before Claude's actions (secrets, private folders, risky commands) and a per-session log of what it did. | `/plugin install guard-and-audit@avatorl` |
| [image-viewer](#image-viewer) | Shows the images Claude is working with in a Windows Terminal side pane, next to your chat. | `/plugin install image-viewer@avatorl` |
| [side-pane](#side-pane) | A live pane with the session's files, Git changes, subagents, and failed or blocked actions. | `/plugin install side-pane@avatorl` |
| [sound-and-toast](#sound-and-toast) | Short movie-quote sounds when Claude finishes, needs you or fails, plus Windows pop-ups when it is waiting. | `/plugin install sound-and-toast@avatorl` |
| [status-line](#status-line) | A four-row status bar with context, cost, Git state and usage limits at a glance. | `/plugin install status-line@avatorl` |
| [terminal-tab-color](#terminal-tab-color) | Gives each project its own tab colour, so you can see which session you are typing into. | `/plugin install terminal-tab-color@avatorl` |

**Two of them work together:** guard-and-audit writes the log of blocked, asked-about and failed actions, and side-pane's Audit tab shows that log live, next to your chat. Without guard-and-audit, the Audit tab stays empty. Without side-pane, you can still read the log with `/guard-log-review`.

Full details: [guard-and-audit](plugins/guard-and-audit) · [image-viewer](plugins/image-viewer) · [side-pane](plugins/side-pane) · [sound-and-toast](plugins/sound-and-toast) · [status-line](plugins/status-line) · [terminal-tab-color](plugins/terminal-tab-color)

---

## guard-and-audit

**A safety net for Claude Code, and a diary of what it did.**

- **The guard** looks at every shell command and file action *before* it happens. It blocks the risky ones: reading password and key files, touching folders you've marked private, deleting whole folders outside your project, wiping a disk, or committing a secret to git. It asks you first before anything that could switch it off, such as changing Claude's settings or disabling a plugin. Less serious questions are approved for you if you don't answer within a minute, and marked in the log. You choose which ones and how long it waits, or switch that off.
- **The audit log** writes down what Claude ran, what failed, and what the guard blocked or asked about, in one file per session.
- **`/guard-log-review`** explains in plain language what the guard blocked, which blocks were real catches and which were false alarms, and what to change.

You choose what's private in a config file. The default protects the common cases, and its private folders are only examples until you add yours.

**Why you might want it:** Claude can make mistakes or be tricked by text it reads. The guard is a second pair of eyes that is not an AI, and it works in auto mode too. It's a safety net, not a locked door: a command that hides what it does can get past it.

**Requirements**
- Windows 10 or 11
- Python 3.10 or newer, run as `python`
- Git, only for the commit check

**Install**

```
/plugin install guard-and-audit@avatorl
```

Then restart Claude Code, or run `/reload-plugins`. If you already have your own guard or audit hooks in `settings.json`, remove them first, so nothing runs twice.

**See it live:** install [side-pane](#side-pane) too. Its Audit tab shows this session's blocked, asked-about and failed actions as they happen.

Nothing leaves your computer. The plugin has no network access and sends no telemetry.

[Full details and the config file →](plugins/guard-and-audit)

---

## image-viewer

**See the images Claude is working with, right next to your chat.**

![image-viewer: a side pane in Windows Terminal showing three photos beside the Claude Code conversation](plugins/image-viewer/docs/screenshot.png)

Claude Code can read images, but it can't show them to you in the terminal. This plugin adds a narrow pane to Windows Terminal where the images appear, beside your conversation.

- **Paste an image** into Claude Code and it shows up in the pane.
- **Claude shows you its work** when it wants your opinion: a chart it made, a page it rendered, a picture it edited.
- **Ask to see any file**: "show me `screenshot.png`".
- **Point at an image** and ask about it: select it in the pane, then ask about "the selected image".

Each image has a number and a name under it, like `[1] photo.png`. The colour tells you where it came from: **green** for images you pasted, **blue** for images Claude showed you. The pane keeps the last 100 images, newest on top. Your typing stays in Claude's pane.

**Why you might want it:** you're asking Claude to design, chart or edit something visual, and you'd rather look at the result than describe it in words.

**Requirements**
- Windows 10 or 11
- [Windows Terminal](https://aka.ms/terminal) 1.22 or newer (it needs to draw images)
- Python 3.10 or newer, run as `python`, with the Pillow library: `pip install pillow`

**Install**

```
/plugin install image-viewer@avatorl
```

Then restart Claude Code, or run `/reload-plugins`.

Nothing leaves your computer. The plugin has no network access and sends no telemetry.

[Full details and keyboard shortcuts →](plugins/image-viewer)

---

## side-pane

**A live pane beside your chat that keeps track of what Claude is doing.**

It opens when a session starts and updates as Claude works, with four tabs:

- **Files**: an Explorer view of the session folder, and a Session view with the folders Claude works in and the files the session keeps, switched with buttons. Press Enter to open one.
- **Git**: whether your work is committed, pushed and released, and the changed files or newest commits, with one key for each step: check the changes with AI (`s`), commit (`c`), push (`p`), release (`z`), undo the last commit (`u`), or try something on a separate branch (`b`). `s`, `c` and `z` run agents that come with the plugin ([details](plugins/side-pane/README.md#the-agents-behind-s-c-and-z)).
- **Agents**: every subagent Claude launched, whether it's still running, and how long it took.
- **Audit**: the tool calls that failed, were blocked, made the guard ask you first, or were approved automatically because you didn't answer, as logged by [guard-and-audit](#guard-and-audit). The pane opens here by itself after an automatic approval. Click a checkbox, or press `d`, `f`, `a` or `u`, to choose which of those you see.

You can ask Claude to "open the Agents tab" or "close pane", or type `/side-pane`. If you'd rather it didn't open by itself at the start, type `/side-pane auto-open off`.

**Why you might want it:** in a long session, the important things (a blocked command, a file that changed, an agent still running) scroll out of sight. This keeps them in view.

**Requirements**
- Windows
- Claude Code (a recent version)
- For the Audit tab only: the [guard-and-audit](#guard-and-audit) plugin. The Audit tab only shows what guard-and-audit logs; without it the tab stays empty. (Your own hooks work too, if they write the same log format to `~/.claude/audit/YYYY-MM/<session id>.log`.) The other three tabs need nothing (Git needs git installed).

**Install**

```
/plugin install side-pane@avatorl
```

Then restart Claude Code, or run `/reload-plugins`.

Nothing leaves your computer. The plugin has no network access and sends no telemetry.

[Full details →](plugins/side-pane)

---

## sound-and-toast

**Know what Claude is doing without watching the terminal.**

A short movie line plays when Claude finishes, needs your approval, asks a question or hits an error, and a Windows pop-up appears if it is still waiting for you. `/sound on|alerts|off` and `/notifications on|off` control it.

**Requirements:** Windows, [PowerShell 7](https://aka.ms/powershell), Claude Code.

**Install**

```
/plugin install sound-and-toast@avatorl
/sound on
```

Full details: [plugins/sound-and-toast](plugins/sound-and-toast)

---

## status-line

**A status bar at the bottom of Claude Code that tells you what's going on at a glance.**

![status-line: a multi-line status bar in Windows Terminal showing the model, context bar, tokens, cost, Git state and usage limits](plugins/status-line/assets/statusline.png)

It replaces the plain status line with four rows:

1. **The model and this session**: which model and effort level you're using, how full the conversation's context is, tokens used, how long you've waited, and the estimated cost.
2. **Where you are**: the folder, the session name, and how many lines were added and removed.
3. **Git**: the repository, whether it's in step with GitHub, the branch, and changed files.
4. **Your usage limits**: your 5-hour and weekly limits, drawn as a calendar, with a colour that shows whether you're using them faster than an even pace (green is fine, red means you may hit the limit early).

**Why you might want it:** you want to know how much context is left, what a session costs, and whether you're close to a usage limit, without typing a command to check.

**Requirements**
- Windows
- [PowerShell 7](https://aka.ms/powershell)
- Claude Code

**Install**

```
/plugin install status-line@avatorl
/status-line:install
```

The status line appears on the next refresh. Plugin updates reach it automatically at the start of each session.

You can choose what it shows by creating `~/.claude/claude-status-line.json`. For example, to show your plan name and exact reset times:

```json
{
  "ShowPlanName": true,
  "ShowResetTime": true
}
```

[Full details, all settings and how to uninstall →](plugins/status-line)

---

## terminal-tab-color

**Give each project its own tab colour, so you always know which Claude you are typing into.**

![terminal-tab-color: three Windows Terminal tabs in blue, orange and purple, and a pane with 14 colours to choose from](plugins/terminal-tab-color/docs/screenshot.png)

When a session starts, its tab gets the project's colour. A new project gets a random one, and a small pane opens where you can choose another of the 14 colours with the arrow keys. The colour is remembered, so every session in that project looks the same. Type `/tab-color`, or say "make this tab blue", to change it later.

**Why you might want it:** with several sessions open, it's easy to type a request into the wrong one.

**Requirements**
- Windows 10 or 11
- [Windows Terminal](https://aka.ms/terminal)
- Python 3.10 or newer, run as `python`

**Install**

```
/plugin install terminal-tab-color@avatorl
```

Then start a new session.

The colour is saved in a small file in each project, `.claude\tab-color.txt`. Nothing leaves your computer, and your terminal settings are not changed.

[Full details, and how to hide the file from Git →](plugins/terminal-tab-color)

---

Each plugin is MIT licensed. Feedback and issues are welcome on the [GitHub repository](https://github.com/avatorl/forclaude-plugins).
