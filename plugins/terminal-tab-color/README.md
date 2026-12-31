# terminal-tab-color

**Give each project its own tab colour, so you always know which Claude you are typing into.**

![Windows Terminal with three tabs in blue, orange and purple. Below the Claude session, a pane shows 14 colours to choose from](docs/screenshot.png)

With several Claude sessions open, the tabs all look the same, and it's easy to type a request into the wrong one. This plugin colours the tab of each session by project, and remembers the colour:

- **A project you've used before:** the tab gets its colour as soon as the session starts. Every session in the same project has the same colour.
- **A new project:** it gets a random colour, and a small pane opens below Claude with all 14 colours. Pick another one, or ignore the pane and keep the random one.

Nothing leaves your computer: no network access, no telemetry. Your Windows Terminal profiles and settings are not changed.

## What you need

- Windows 10 or 11 with **[Windows Terminal](https://aka.ms/terminal)** (tested with version 1.25)
- **Python 3.10+**, run as `python`
- Claude Code

## Install

In Claude Code, run:

```
/plugin marketplace add avatorl/forclaude-plugins
/plugin install terminal-tab-color@avatorl
```

Then start a new session. The first one in each project opens the colour pane.

## Using it

In the colour pane:

| Press | To |
|---|---|
| ← → ↑ ↓ | move to another colour; the tab shows it right away |
| Enter | use this colour and save it for the project |
| Esc | close the pane and keep the current colour |

The pane takes the keyboard when it opens, so pick a colour or press Esc before you type your first prompt. It closes by itself after 60 seconds without a key press.

To change the colour later:

- `/tab-color` opens the pane again.
- `/tab-color blue`, or just "make this tab blue", sets a colour directly.

(Claude Code may show the command as `/terminal-tab-color:tab-color`.)

The colours are red, orange, yellow, lime, green, teal, cyan, blue, navy, purple, magenta, pink, brown and gray.

## Where the colour is saved

In the project folder, in `.claude\tab-color.txt`. It holds one word, such as `green`. You can edit it yourself, or delete it to get a new random colour and the pane again.

If you use Git, the file shows up as a new file in each project. To hide it in all your projects at once, add this line to your global ignore file, `%USERPROFILE%\.config\git\ignore` (create it if it doesn't exist):

```
**/.claude/tab-color.txt
```

Or commit the file, if you want everyone on the project to have the same colour.

## When something doesn't work

| Problem | Fix |
|---|---|
| The tab has no colour | Run Claude Code inside Windows Terminal. The terminals in VS Code and the Claude desktop app have no tab to colour. |
| The colour is different from the project's | If you once chose a colour by right-clicking the tab, Windows Terminal keeps using that one. Right-click the tab and reset its colour. |
| The pane opened in another window or tab | It opens in the tab you used last. Its first line names the project, so you can still choose there. |
| An open session still has the old colour | Other sessions pick up a changed colour the next time they start. |
| A message says the file has an unknown colour | Correct the word in `.claude\tab-color.txt`, or delete the file. |
| Two projects have the same colour | The random choice can repeat. Pick another with `/tab-color`. |

To uninstall, run `/plugin uninstall terminal-tab-color@avatorl`. The small `tab-color.txt` files stay in your projects; you can delete them.

---

## Technical details

### How it works

1. A `SessionStart` hook runs `scripts/tab_color.py`, which reads the project's colour file (`CLAUDE_PROJECT_DIR`, or the session's `cwd`). Worktrees under `.claude\worktrees` use the colour of their main project.
2. Windows Terminal colours a tab when a program in it writes the control sequence DECAC, `ESC[2;15;<n>,|`, where `<n>` is a colour from the 256-colour palette. Microsoft's documentation says a tab's colour can't be set by an escape sequence, so this is undocumented and a future version could drop it.
3. Claude Code runs hooks without access to the visible terminal, and the hook output field `terminalSequence` accepts only titles and notifications. The script therefore walks up its parent processes to the one started by `WindowsTerminal.exe`, joins that console with `AttachConsole`, and writes the sequence to `CONOUT$`.
4. For a project without a colour, it picks one, saves it, and runs `wt -w 0 split-pane` with the colour pane. The pane previews colours by writing the same sequence to its own console, which is in the same tab.

The hook takes about 0.2 seconds. It is registered with `args`, so no shell is involved: Git Bash can break the chain of parent processes that leads to the tab.

### When it does nothing

- Outside Windows Terminal, and in `claude -p` and SDK runs (`CLAUDE_CODE_ENTRYPOINT` other than `cli`).
- In the temporary folder.
- After `/clear`, compaction or a fork, if the project has no colour yet. A pane in the middle of your work would be in the way. A saved colour is applied again.
- On an unexpected error. It never stops a session from starting.

### Files

| File | What it does |
|---|---|
| `hooks/hooks.json` | Registers the `SessionStart` hook |
| `scripts/tab_color.py` | The hook, the colour pane, and the commands `set`, `choose` and `list`. Python standard library only |
| `skills/tab-color/SKILL.md` | The `/tab-color` command |
| `tests/test_tab_color.py` | Tests with throw-away folders; no window or tab changes: `python -I -S tests/test_tab_color.py` |

## License

MIT
