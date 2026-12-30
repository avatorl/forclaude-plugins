# guard-and-audit

**A safety net for Claude Code, and a diary of what it did.**

When Claude works for you, it can read files, run commands and change things. This plugin adds:

- **The guard.** It looks at every action *before* it happens and blocks the risky ones: reading a file full of passwords, touching a folder you've marked private, opening a website you've put off limits, deleting a whole folder outside your project, wiping a disk, or saving a secret into git. It asks you first before anything that could switch the guard itself off, such as changing Claude's settings or disabling a plugin.
- **Questions don't hold Claude up forever.** If you don't answer one of the guard's questions within a minute, it's approved for you and marked `AUTO` in the log. The questions that matter most always wait for you, such as changes to Claude's settings, switching off plugins and force pushes. You can change that list and the waiting time, or [switch this off](#unanswered-questions).
- **The audit log.** It writes down what Claude ran, what failed, and every time the guard blocked or asked. Each Claude session gets its own log file, so you can look back at exactly what one session did.
- **A live view, if you also install [side-pane](../side-pane).** Its Audit tab shows this session's blocked, asked-about and failed actions as they happen, next to your chat. side-pane reads the log this plugin writes.
- **A review skill, `/guard-log-review`.** It reads those logs and explains in plain language what the guard blocked, which blocks were real catches and which were false alarms, and what to change.

**Why you might want it:** Claude is helpful, but it can make mistakes, or be tricked by text it reads. The guard is a second pair of eyes that is not an AI: plain rules that work the same way every time, even in auto mode.

**It is a safety net, not a locked door.** The guard reads the *text* of a command and the path of a file. A command that hides what it does (a path built from variables, encoded text, a helper script) can get past it. For real isolation, use file permissions or a separate machine.

Nothing leaves your computer: the plugin has no network access and sends no telemetry.

## What you need

- Windows 10 or 11
- Python 3.10 or newer, started as `python` (check with `python --version`; the Microsoft Store placeholder that opens the Store doesn't count)
- Claude Code
- Git, only for the commit check

## Install

```
/plugin marketplace add avatorl/forclaude-plugins
/plugin install guard-and-audit@avatorl
```

Then restart Claude Code, or run `/reload-plugins`. To see it working, ask Claude to read a file named `.env`: the guard should block it with a message that starts with "⛔ GUARD DENIED".

**If you already run your own guard or audit hooks** in `~/.claude/settings.json`, remove those entries first. Otherwise every action is checked and logged twice.

## Make it yours: the config file

The guard has no built-in lists. What it protects comes from `guard.config.json`. The plugin ships a default that covers the common cases: password and key files, cloud login folders, Claude's own settings and plugins, and git's safety hooks. Its two private-folder entries (`D:/Clients` and `~/Private Notes`) are **only examples**: nothing real is protected there until you put in your own folders.

To change anything:

1. Copy the plugin's `scripts/guard.config.json` to `~/.claude/guard-and-audit/guard.config.json`. (`/plugin` shows where the plugin is installed, or ask Claude to copy it.)
2. Edit your copy. It replaces the default completely, and plugin updates never touch it.

Every option is explained inside the file. Good first changes:

- Add your private folders to `private_folders`.
- Add websites Claude must not open to `blocked_sites` (the list starts empty), for example your bank: `"blocked_sites": ["mybank.com"]`. See [Blocked websites](#blocked-websites) for what this can't catch.
- Add your own secret file names to `secret_file_names`, for example `password.txt` or `*.kdbx`.
- If you use a global git hooks folder, add it to `self_protected_paths`.

If the config is missing or has a typo, the guard **asks about every action** until it's fixed, so a mistake never silently turns protection off. Until then it works with the last version of your config that had no mistakes. Changing your config file asks you first, so Claude can't quietly loosen it.

## Blocked websites

Claude can't open a site in `blocked_sites` through Claude in Chrome, or read it with its web fetch tool. `mybank.com` also covers everything under it, such as `www.mybank.com` and `login.mybank.com`. An address that only mentions the site, such as a web search for `mybank.com`, is blocked too.

The guard sees what Claude asks for, not what the browser ends up showing. It can't catch:

- a click or a redirect that leads to the site
- a tab that already shows the site
- a terminal command that opens or downloads it

For sites that really matter, also keep them out of Claude's reach in Chrome itself, for example by installing the Claude extension only in a Chrome profile that isn't signed in to them.

## Deleting folders

Claude often deletes folders it made itself, such as old build results. That's fine inside your project, but a wrong path elsewhere can cost you your files. So the guard looks at where the folder is:

| Folder | What the guard does |
|---|---|
| Something inside your project, or inside a folder you added to it | allows it |
| Claude's own temp folder (`%TEMP%\claude`) | allows it |
| Elsewhere in a temp folder (`%TEMP%`, `C:\Windows\Temp`, `C:\temp`, `C:\tmp`) | asks you |
| A place the guard can't work out, for example because it's in a variable | asks you |
| A whole project or added folder, its git history (`.git`), or a whole temp folder | blocks it |
| Anywhere else | blocks it |

An unanswered question about a deletion is [approved after a minute](#unanswered-questions). If you'd rather have these always wait for you, add `recursive_delete` to `auto_approve_never`.

**Folders you added** are the ones listed under `permissions` → `additionalDirectories` in your own Claude settings (`~/.claude/settings.json`) or in the project's `.claude/settings.local.json`. A folder you add with `/add-dir` for one session only isn't listed in a file, so the guard doesn't know it and blocks deletions there, unless Claude's current folder is in it.

## What a question tells you

```
🔶 GUARD ASKS: command may change an instruction file for Claude
File: D:\MyProject\CLAUDE.md
Found in: sed -i 's/old/new/' CLAUDE.md
Rule: instruction_file, from self_protected_file_names: "CLAUDE.md"
Auto-approve: no, because auto_approve_never contains "instruction_file"
Config: C:\Users\you\.claude\guard-and-audit\guard.config.json
```

- **First line**: what the guard found.
- **File** or **Folder**: what it's about and where it is. If the path is built from a variable, the guard shows the piece it recognized.
- **Found in**: the part of the command that caused the question. It's left out if that's the whole command.
- **Rule**: the kind of question, and the config field and value it comes from. `(built in)` means the rule has no entry in the config; you can still choose whether it waits for you.
- **Auto-approve**: whether the action goes ahead if you don't answer, and the setting that decides it.
- **Config**: the file to edit if you want to change one of these settings.

If there are several reasons, each has its own file, part and rule. When the guard blocks something, its message names the config field and value too.

## Unanswered questions

When the guard asks and you don't answer, the call is approved after 60 seconds, unless it's a kind of question that always waits. [The question itself](#what-a-question-tells-you) says which of the two applies. Actions the guard *blocks* stay blocked. Three options in the config file control this:

- `auto_approve_asks`: `true` (default) or `false`. With `false`, every question waits for you.
- `auto_approve_after_seconds`: how long to wait, from 10 to 540.
- `auto_approve_never`: the kinds of question that always wait. `[]` excludes nothing.

| Kind | The question is about | Waits by default |
|---|---|---|
| `settings_change` | changing Claude's own config: its settings, hook scripts, installed plugins, this guard, `~/.claude/CLAUDE.md` | yes |
| `settings_unclear` | a program the guard doesn't know gets one of those files, and may change it | yes |
| `plugin_disable` | switching a plugin off or removing it | yes |
| `instruction_file` | changing other instruction files, such as a project's `CLAUDE.md` or a `SKILL.md` | yes |
| `git_settings` | changing git's hooks or settings | yes |
| `force_push` | replacing history on a git server | yes |
| `unchecked` | a call the guard couldn't check completely | yes |
| `config_problem` | any call while your config file has a mistake | yes |
| `recursive_delete` | deleting a folder in a shared temp folder, or when the guard can't tell where it is | no |
| `key_file` | a certificate file that couldn't be checked for a private key | no |
| `commit_scan` | a commit that couldn't be scanned completely for secrets | no |

**To be interrupted as little as possible**, let only real changes to Claude's config and switched-off plugins wait:

```json
"auto_approve_after_seconds": 30,
"auto_approve_never": ["settings_change", "plugin_disable"]
```

This is less safe: for example, an unanswered force push then goes through after 30 seconds.

If you have your own config from an older version, automatic approval is on for you too. If your config has its own `auto_approve_never` list, that list counts, so add the new kinds you want to wait for.

Good to know:

- A question can have several reasons. The question shows up to four, the log shows all of them, and one reason that must wait makes the whole question wait.
- Only the guard's own questions are approved, not Claude Code's other permission prompts. But if one of your own "ask" rules covers the same call, the single prompt answers both, so it is approved too.
- Every automatic approval is logged first, with the reasons, the waiting time and the purpose Claude stated beforehand. If it can't be logged, even after several tries, it isn't approved. The stated purpose is Claude's own claim, not proof.
- If you approve a command yourself and it's still running when the time is up, it gets an `AUTO` line too. When it ends, a `MANUAL` line corrects that.

To review these calls, type `/guard-log-review auto`. With side-pane installed, its Audit tab opens by itself and shows them.

## The logs

Each session writes to `~/.claude/audit/YYYY-MM/<session id>.log`, one line per action: time, session id, what happened (`ok`, `FAIL`, `DENY`, `ASK`, `AUTO` or `MANUAL`), tool, folder, and the command or file name (never file contents). Lines from the guard end with the reason, including the file, the part of the command, the rule and the config entry. Secrets that look like keys, tokens or passwords are replaced by `[REDACTED]` first, but other formats can slip through, so treat the logs as private.

Only the four newest month folders are kept. When a fifth month starts, the oldest folder is deleted.

The log is for looking things up afterwards. It isn't complete (file reads, searches and what a script did inside aren't logged) and it isn't tamper-proof.

To watch the current session's log live, install the [side-pane](../side-pane) plugin from the same marketplace: its Audit tab reads this log (only the current session's file) and shows the DENY, ASK, AUTO and FAIL lines. side-pane needs this plugin for that tab; this plugin works fine without side-pane.

## Reviewing what the guard did

Type `/guard-log-review`, optionally with `deny` (default), `ask`, `auto` (questions approved because you didn't answer) or `both` (deny and ask), and a period: `today`, `7d`, `30d`, `this month`, `all`. It reads every session's log, including closed ones, and explains the results in plain language. It only suggests changes; it edits nothing unless you ask.

## If something goes wrong

- **Every action is blocked** with a message about `onFailure`: the guard couldn't start or crashed, usually because `python` isn't found. Fix Python, or switch the plugin off in `/plugin` (that menu isn't checked by the guard) until it's fixed.
- **Every action asks** with "guard.config.json can't be used": your config file has a typo. The message names the problem. Meanwhile, the last working version of your config applies (`last-working.config.json`, kept next to it).
- **Too many prompts**: run `/guard-log-review ask` to see which rule causes them and how to narrow it.

---

## Technical details

### The hooks

The plugin's `hooks/hooks.json` registers four hooks. Each runs `python -I -S` (isolated mode: no user site packages, no `PYTHONPATH`) on a script in `scripts/`, found through `${CLAUDE_PLUGIN_ROOT}`.

- **`guard.py`**, on `PreToolUse` for Bash, PowerShell, Read, Edit, Write, MultiEdit, NotebookEdit, Grep, Glob and WebFetch, and for the Claude in Chrome tools `navigate`, `javascript_tool` and `browser_batch`. It **blocks**: it answers deny, ask, or nothing. It uses a 10-second timeout and `onFailure: block`, so if it can't start, crashes or runs too long, the tool call is blocked (it fails closed). It stops looking through a very long command after 3 seconds, and through a commit after 5, and asks you instead. Errors it catches itself, including malformed input, become "ask" (kind `unchecked`). Other tools (other MCP servers, web search, the remaining browser tools) are not checked.
- **`auto_approve.py`**, on `PermissionRequest` for the same tools as the guard. For a question that may be approved automatically, `guard.py` leaves a small pending note in `~/.claude/guard-and-audit/pending` (a fingerprint of the call, its id, the reasons and their kinds; never the command). Without a note this script does nothing. With one, it waits next to the open prompt, checks that the call hasn't been answered and the config still allows it, writes the `AUTO` line, and approves. If the log is busy it tries again, up to 10 times. Any other error means no approval. Whether you answered is read from Claude Code's conversation file, whose format isn't documented and could change.
- **`audit.py`**, on `PostToolUse` and `PostToolUseFailure` for Bash, PowerShell, Edit, Write, MultiEdit and NotebookEdit. It runs in the background, never delays Claude, blocks nothing, and silently skips a line it can't write.
- **`hooklib.py`** is a library the scripts use: secret redaction, the pending notes, and the log writer. Hooks and subagents of one session can write at the same moment, so writers take turns through a lock file (`~/.claude/audit/.lock`). A writer waits at most 2 seconds, then skips its line, so a stuck lock never holds up the guard. The guard prints its answer before it writes the log line.

### The guard's checks

| Check | What it does |
|---|---|
| A. Private folders | Blocks reading, listing or changing the folders in `private_folders`, including through relative paths, junctions and symlinks |
| B. Secret files | Blocks password, key and login files and folders; certificate-style files only if they really contain a private key, and it asks if it can't look inside. A bare name in a command that is no file in the current folder (`k.key` in program code) is ignored |
| C. Self-protection | Asks before changing Claude's settings, installed plugins, the plugin's own folder, your guard config, `CLAUDE.md` files and git hooks. [How it tells a change from a mention](#how-self-protection-reads-a-command) |
| D. Folder deletion | Blocks deleting a whole folder outside the project, also inside `if`, `( )`, `{ }` or after `&`; asks in shared temp folders and when the target can't be worked out. [How it finds out where a folder is](#how-the-guard-finds-out-where-a-folder-is). Not recognized: `find -delete`, `xargs rm`, `robocopy /MIR` and deletes done by a script |
| E. Dangerous commands | Blocks skipping git's safety checks, running a download straight in a shell, and formatting a disk; asks about force pushes and about `claude plugin disable / uninstall / marketplace remove`, when the command really runs them and doesn't just mention them |
| F. Committing secrets | Scans what a `git commit` is about to save and blocks well-known key formats; asks if the scan can't finish. An early warning only: for every commit, also run a secret scanner such as gitleaks as a git hook |
| G. Blocked websites | Blocks `navigate` and WebFetch when a site in `blocked_sites` appears anywhere in the address (`%`-codes and similar spellings are undone first), and `javascript_tool` when the code names it, also inside `browser_batch`. `*` works as a wildcard: `*.example.com` covers only the names under example.com |

Where several checks fire, deny wins over ask. Each check is explained in the comments of `scripts/guard.py`.

### How the guard finds out where a folder is

- **The project** is the folder the session was started in (`CLAUDE_PROJECT_DIR`), with its git worktrees and the folders you added. The session's current folder counts too if it is somewhere else, or if it is a git repository of its own. The project's `.claude/settings.json` can't add folders, because it may come with a downloaded repository. A whole drive, or a folder that contains your home folder, is never accepted as an added folder.
- **`cd` doesn't change what the project is.** After `cd C:/Other`, deleting `x` means `C:/Other/x`, which is blocked. The guard follows `cd`, `pushd`, `popd`, `cd -` and Bash's `( ... )`. After a `cd` it can't work out, it asks about relative paths.
- **Everything in a folder** (`rm -rf x/*`) counts as the folder itself.
- **Pipes in PowerShell**: for `Get-ChildItem x -Filter a* | Remove-Item -Recurse` the guard looks at `x`, also through `Where-Object`, `Sort-Object` and `ForEach-Object { Remove-Item $_.FullName -Recurse }`. If it doesn't understand the part before the pipe, it asks.
- **Variables** set in the same command are looked up, but a target that depends on one only leads to a question, never to a block. Bash's `$TEMP`, `$TMP` and `$TMPDIR` stand for the temp folder unless the command changes them.
- **Texts** that are only written to a file or used as a message are checked for clearly outside paths only.

### How self-protection reads a command

A command that only reads Claude's settings, or mentions them in a text, isn't a change. So the guard looks at what each part of a command does:

- **Which program runs, and which of its words are files it changes.** `cp settings.json backup.json` only reads the settings; `cp new.json ~/.claude/settings.json` changes them.
- **Where the output goes**: `>`, `>>`, `tee`, `Set-Content`, `Out-File` and downloads.
- **What variables, loops, pipes and `cd` stand for**, when that can be seen in the command itself.
- **Texts** (here-documents and here-strings): a document or commit message is only text. A script is checked for what it does, and for Python, Node and similar code the guard looks for the files it writes to.

If a program the guard doesn't know gets a protected file, or a script uses one in an unclear way, the question has the kind `settings_unclear`. Files in the temp folder don't count, because no program uses the settings there, and neither do `README.md`, change logs and licence files. Running a script that belongs to an installed plugin, and staging an instruction file with `git add`, aren't changes either.

### Config lookup

1. `GUARD_AND_AUDIT_CONFIG` environment variable, for the tests. It is honored only for a file inside the plugin's own folder, so it can't point the guard at a weaker config elsewhere.
2. `~/.claude/guard-and-audit/guard.config.json`, your own copy.
3. The plugin's `scripts/guard.config.json`.

While your own copy works, the guard keeps a spare of it as `~/.claude/guard-and-audit/last-working.config.json`, and uses that when your copy has a mistake.

The plugin's folder and `~/.claude/guard-and-audit` are always self-protected, even if the config leaves them out.

### Files

| File | What it is |
|---|---|
| `scripts/guard.py` | The guard |
| `scripts/auto_approve.py` | Approves unanswered questions after the waiting time |
| `scripts/audit.py` | The activity logger |
| `scripts/hooklib.py` | Redaction, pending notes and the per-session log writer |
| `scripts/guard.config.json` | The default config |
| `hooks/hooks.json` | Registers the four hooks |
| `skills/guard-log-review/SKILL.md` | The review skill |
| `tests/test_guard.py`, `tests/test_hooklib.py`, `tests/test_auto_approve.py` | Regression tests; run each from the plugin's folder, e.g. `python -I -S tests/test_guard.py`. They use throw-away folders and `tests/test_config.json`, never your own config or logs |

## License

MIT
