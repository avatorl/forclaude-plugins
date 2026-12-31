# side-pane

**A live side pane for Claude Code, so the things that matter never scroll away in a long session.**

It opens by itself when a session starts (you can [turn that off](#opening-and-closing-it)), and you can open or close it at any time with `/side-pane` or by asking Claude. It also opens when a question from the [guard](../guard-and-audit) was approved automatically because nobody answered. Once open, it updates as Claude works. It has four tabs:

- **Files**: two views, switched with buttons at the top. **Explorer** (the default) browses the session's folder and its subfolders; **Session** lists the folders Claude works in (the main one and any you added with `/add-dir`) and the files the session keeps, such as its transcript. Press `@` on a file to put its path into your prompt, `/` to narrow a long folder by typing, and `f` to find a file anywhere in the project by part of its name.
- **Git**: made for people who work alone and are new to Git. It says which branch you are on, whether your work is committed (saved as a version on your PC), pushed (copied to GitHub) and released, and which key to press next. An AI agent can check your changes for problems (`s`), commit them (`c`) or make a release (`z`). You can also push (`p`), undo the last commit (`u`) and try an idea on a separate branch (`b`).
- **Agents**: every subagent Claude launched, whether it's running or finished, and how long it took.
- **Audit**: the tool calls that failed, were blocked, or made the guard ask you first. This data comes from the [guard-and-audit](../guard-and-audit) plugin: install it too, or this tab stays empty.

The plugin has no network access of its own and sends no telemetry. The only data that leaves your computer is what you ask for: the Git tab's question to your repository's remote, the commits you push with `p`, the release you ask for with `z` (made by the `releaser` agent on your session's own model service), and what the agents behind the Git tab's `s` (check) and `c` (commit) keys read, which goes to your session's own model service. The check leaves out files whose names look like secrets (key files, password and token files, environment files), but a secret inside an ordinary file is sent with the rest of the changes.

## What you need

- Windows (opening a file from the pane uses Windows Explorer)
- Claude Code with plugin support for side panes (a recent version)
- For the **Audit** tab only: the [guard-and-audit](../guard-and-audit) plugin from this marketplace, which writes one log file per Claude session, `~/.claude/audit/YYYY-MM/<session id>.log`. Without it the Audit tab is simply empty. (Your own hooks work too, if they write the same log format.)

## Install

```
/plugin marketplace add avatorl/forclaude-plugins
/plugin install side-pane@avatorl
```

Then restart Claude Code, or run `/reload-plugins`.

## Opening and closing it

- `/side-pane` opens the pane on Files. `/side-pane git`, `/side-pane agents` or `/side-pane audit` opens it on another tab. `/side-pane close` closes it.
- Or just ask Claude: "open the Agents tab", "open side pane", "close pane". The plugin's `side-pane` skill does it for you.
- **Opening at start:** the pane opens on its own in every new session. To stop that, type `/side-pane auto-open off` or ask Claude to "disable side pane auto-open"; `/side-pane auto-open on` brings it back, and `/side-pane auto-open` shows the current setting. Your choice is saved for all later sessions. At start the tabs are in their usual order (Files, Git, Agents, Audit), the pane shows Audit, and it does not take the keyboard: click a tab to switch. It needs a wide window: Claude Code shows it only from 144 columns (110 if you have opened the pane yourself before and not closed it by hand since). In a narrower window it waits until you widen the window or type `/side-pane`.
- Closing any tab with its X button closes the whole pane.

Opening a tab asks for focus, and Claude Code refuses that while your prompt holds text. If you ask while typing, the pane opens but another tab may stay in front.

Click anywhere in the pane to give it the keyboard (`Esc` hands it back). Up, down, PageUp, PageDown, Home and End move the selection. Press `?` in any tab to see the keys that work there.

---

## Technical details

### Audit

Newest first. Each entry shows the status, the tool, the time, the guard's reason (for `DENY`, `ASK` and `AUTO`) and the command or file. Long reasons and commands wrap to at most 5 rows each.

| Status | Meaning | Color |
|---|---|---|
| `DENY` | your guard blocked the call | red |
| `FAIL` | the tool errored (the log has no error text, only that it failed) | orange |
| `ASK` | your guard asked you before allowing it | blue |
| `AUTO` | your guard asked, nobody answered in time, and the call was approved automatically; the entry also shows the purpose Claude stated. "(probably approved by you)" in front means the approval turned out to be yours | purple |

**The pane opens by itself for `AUTO`.** When a new `AUTO` entry appears, the pane opens on Audit within about 10 seconds, showing only `AUTO` entries, with a short notification. Press `d`, `f` or `a` to bring the others back. If Audit is already showing, only the filter changes. This happens even with auto-open at start turned off. To stop this, set `auto_approve_asks` to `false` in the guard's config.

The footer has a checkbox per status. Click one, or press `d`, `f`, `a` or `u` (for `AUTO`), to show or hide it. All four are on when you open the tab yourself. Toggling returns the list to the newest entry. The top right shows the record count, or `↑ N more` once you have scrolled. `↓ N more` appears under the last visible entry while more follow.

The tab reads only its own session's log file, `~/.claude/audit/YYYY-MM/<session id>.log` (and last month's folder, for a session that crosses into a new month), at most the last 256 KB of it, and shows up to 100 entries per status. Other sessions' logs are never opened. A log in the older one-file-per-month layout (`YYYY-MM.log`) is not read. It covers the tools your hooks log (Bash, PowerShell, Edit, Write, MultiEdit, NotebookEdit). It checks the log's size every 10 seconds and redraws when the log has grown. While another tab is showing or the pane is closed, it only looks for new `AUTO` entries.

The footer's last line suggests `/guard-log-review`, a skill that explains blocked calls. It comes with the [guard-and-audit](../guard-and-audit) plugin.

`?` shows the tab's keys and what each status means, in place of the list; any key or a click goes back.

### Keyboard

Press `Ctrl+X` then `Tab` to move the keyboard from the prompt to the pane; `Escape` gives it back to the prompt. Switch tabs by clicking them. In every tab, and over a file or report being viewed, `?` lists the keys that work there.

### Files

The tab has two views, shown as buttons in its top row: `Explorer` (the default) and `Session`. Click one, or press ←/→, to switch.

**Explorer.** The files and folders of the session's folder (the folder shown at the top of Claude Code), folders first, then files, A to Z; folders end in `/`. The full path of the folder you are looking at stands above the list, on more than one line when the pane is narrow. Enter (or a double click) on a folder goes into it, and a `..` row (or Backspace) goes back up, never above the session's folder (or the folder you opened from the Session view). Enter on a file opens it by the rule below, and `o` opens the selected folder in Total Commander (a new tab in the running window; the default install path is `C:\Program Files\totalcmd\TOTALCMD64.EXE`, or set `TOTALCMD_PATH` to another). On a file, `o` opens its folder with the cursor on that file. If Total Commander is not found, or the path has a character that could be misread as a command (such as `&` or `%`), `o` uses Windows Explorer. The first row, `▶ Open session folder in Total Commander`, opens the session's own folder, wherever you have browsed to (`▶ Open top folder…` when you came from the Session view). When the tab first opens, that row is selected. After you go into a folder, `..` is selected, so Enter goes straight back up; after you go up, the folder you just left is selected. The session-folder row is never selected for you after that. One folder is listed at a time, at most 500 items; when a folder has more, the footer says so (`500 of 1234 items`). A file name too long for the pane is shortened in the middle, so its extension stays readable.

- **Staying current.** `r` reads the folder again. While the Files tab is showing, the folder on screen is also listed every 5 seconds, and the tab is drawn again only when a file or folder appeared or disappeared. The selection stays on the same file when others appear above it. If the folder you are in is deleted, the Explorer goes back to the session's folder.
- **Junctions and links.** A junction or symbolic link ends in `→`. One that leads to a folder is listed with the folders, and Enter goes into it; what you then see may lie outside the session's folder. One that leads nowhere is grey and ends in `→ ?`. Only the first 50 links of a folder are looked up; any further ones are shown as files.
- **Hiding clutter.** What git ignores (such as `node_modules`) and names that start with a dot (such as `.git`) are hidden when a session starts. The footer says how many are hidden; `h` shows them, and `h` again hides them. Going to a hidden file that `f` found, such as `.gitignore`, shows them too. While hiding is on, the plugin asks `git check-ignore` about the names in the folder on screen.
- **Mouse wheel.** In the Files tab the wheel scrolls the list and a file being viewed, at most a page per step, and so do the keys Claude Code uses to scroll a pane. The list's window scrolls and the selection stays inside it.
- **Filter.** `/` narrows the folder on screen to the names that contain what you type, letter by letter: every word must be in the name, in any order, upper or lower case. It also finds names beyond the first 500 of a large folder. While you type, letters go into the filter and ↑/↓ still move the selection. Enter keeps the short list, so `v`, `@`, `o` and Enter work on it; `/` then goes on typing, and Backspace shows the whole folder again. Going into a folder clears the filter.
- **Find.** `f` finds files anywhere in the session folder, by part of the name or of the path. Files whose name matches come first, then those where only a folder's name does; each is shown with its folder in grey, and at most 200 are listed. Enter keeps the list; Enter on a file then shows its folder in the Explorer with that file selected, `v` views it, `@` puts its path into the prompt, `o` shows it in Total Commander, and Backspace closes the search. In a git repository the list of files comes from one `git ls-files` call when you press `f` (and again on `r`): the files git tracks and the new ones it does not ignore, so folders such as `node_modules` are left out. Outside a repository the plugin reads the folders itself, skipping `node_modules` and names that start with a dot, up to 300 folders and 5,000 files; the footer says when not every file could be searched. Nothing is searched until you press `f`.
- **All keys.** `?` lists the keys of the Files tab; `?` or `q` goes back to the list.

**Viewing files, diffs and paths.** These keys work on a file in the Explorer, and on a row of the Git tab:

- `v` shows the file's content in place of the list. Markdown is formatted (headings, lists, quotes, code, tables, bold, italic, links); any other text file is shown with line numbers and light color (comments, strings, numbers, keywords). A file with binary content is refused, and a very long file is cut after about 80,000 characters.
- `d` (Git rows) shows the file's uncommitted changes as a colored diff against the last commit (green added, red removed). A file git does not track yet is shown whole, as added. A very long diff is cut in the same way as a file.
- `@` in the Files tab types `@path/from/the/session/folder` into the prompt box at the cursor, with a space after it; press Esc to give the keyboard back to the prompt and go on typing. A path with a space is put in quotes. When the prompt box cannot take the text, for example while a dialog is open, the reference is copied to the clipboard instead. In the Git tab, `@` copies the reference to the clipboard, and you paste it into the prompt with Ctrl+V.

In the viewer, ↑/↓ scroll a line, Space a page, Home and End jump; clicking the upper half of the text pages up and the lower half pages down (in the Files tab the mouse wheel scrolls too); `v` (again), `d` (in a diff), `q`, Enter, Backspace or ← go back to the list (Esc is taken by Claude Code, so it does not work). `?` shows the keys, and going back from them returns to the file at the same line.

**Session.** Where this session works and what it keeps. Each row has the full path (on more than one line when the pane is narrow) and says what it is:

- the **main folder**, and the **current folder** when a `cd` command moved Claude somewhere else;
- every **added folder**, and how it was added: in this session (such as with `/add-dir`), at the start with `--add-dir`, or in the settings;
- the **scratchpad** folder (Claude's temporary files), the **transcript** of the conversation and this session's **audit log**, each only when it exists. The audit log needs the [guard-and-audit](../guard-and-audit) plugin.

Enter (or a double click) on a folder shows it in the Explorer, where everything works as in the session's folder, including `f`; Backspace then goes no higher than that folder. To get back, press Enter on the main folder. Enter on a file opens it with its default program. `o` shows a folder or file in Total Commander (or Windows Explorer), and `@` puts its path into the prompt. The list of added folders comes from Claude Code itself, and the view is refreshed within 5 seconds of a change.

In the Explorer and the Git tab, `o` on a file opens its folder in Total Commander with the cursor on that file (Windows Explorer with the file selected if Total Commander is not found). Enter opens the selected file with `explorer.exe`, so Windows picks the program. Only files in the list can be opened, and only documents, data, images and code types that Windows doesn't run (`.md`, `.txt`, `.json`, `.csv`, `.ts`, `.png`, `.pdf`, `.docx` and similar). Anything else, such as a program, a script (`.bat`, `.ps1`, `.js`, `.py`), a shortcut, a web page or a file with no extension, is shown selected in Explorer instead, so a file Claude wrote never runs from a key press.

### Git

The top of the tab says which **Branch** you are on, what is **Committed**, **Pushed** and **Released** (the newest tag counts as the last release), and what to do **Next**. Below that are the changed files, or the newest commits when nothing is left to commit. With hundreds of changed files, such as in a new repository, only the first ones are listed ("first 210 of 3400 changed"); the counts and the keys still cover all of them.

| Key | What it does | When it is offered |
|---|---|---|
| `s` check | An agent explains the changes and looks for problems. It changes nothing. | something is not committed |
| `c` commit | An agent commits the changes. | something is not committed |
| `p` push | Sends the commits to the remote, never forced. | there is something to push |
| `z` release | An agent releases a new version, including the push. | connected to GitHub or another remote, on the main branch, everything committed, and new commits since the last release |
| `u` undo commit | Takes back the last commit. Your files stay as they are. | the last commit is not pushed |
| `b` branch | Starts a separate branch, or keeps or sets aside the one you are on. | there is at least one commit |

The bottom of the tab lists only the keys that work now. Pressing another one tells you why it does not. `?` lists all keys of the tab with a short explanation of each, also from the choices of `b`; `?` or `q` goes back. `p`, `z`, `u` and a merge say exactly what will happen and need a second press within 15 seconds. If the facts change in between, such as a new commit, you are asked again.

- To get these right, the tab runs `git fetch --tags` when it first opens and on `r`, never on a timer. It opens no sign-in window, runs no hooks, and skips a repository whose own settings name a program to run. If the remote cannot be reached, it says "unknown" instead of guessing.
- `s` runs the plugin's `reviewer` agent. The result, "OK to commit" or "look at this first", shows on the tab, and `s` opens the full report (`r` in the report checks again). It is only advice: `c` works while a check runs and whatever it says. Files whose names look like secrets are left out. A very long diff is cut, and the agent then reads the files themselves.
- `c` runs the plugin's `committer` agent, which commits the changes. Its report shows on the tab, also when it decided not to commit.
- `u` does not undo a commit that is pushed, marked as a release, a merge, or the very first one. Ask Claude about those.
- `b` on the main branch opens a list: start a new branch (named by date, such as `branch-2026-12-28`; uncommitted files come along) or go back to an earlier one. On a branch you can **keep it**, which merges it into the main branch, or **set it aside**, which returns to the main branch and deletes nothing. A merge is first tried without touching any file (this needs Git 2.38 or newer), so when both branches changed the same places, nothing is changed and the tab says so. In the list, up and down select, Enter chooses and `q` goes back.
- If the remote has commits that are not on this PC, for example after an edit on the GitHub website, the tab says so. Ask Claude to bring them in; until then `p` and `z` are not offered.
- Claude gets a note about what you started with `s`, `c`, `z`, `u` or `b`, which it reads with your next request or its current work.
- `z` runs the plugin's `releaser` agent, which releases a new version. There is no need to press `p` first, since releasing pushes too. It cannot ask you questions: if something is unclear or a test fails it stops, and its report shows on the tab. It is offered only when the project already has a release tag: make a project's first release yourself, or ask Claude in the chat. While it runs, `c`, `p`, `u` and `b` wait.
- The tab is read again when you switch to it and after Claude runs a `git` or `gh` command. After `/cd`, the pane follows the new folder within 5 seconds.

#### The agents behind `s`, `c` and `z`

They are installed with the plugin. Each file holds the agent's model and instructions. You can also ask for them in the chat, as `side-pane:reviewer`, `side-pane:committer` and `side-pane:releaser`.

| Agent | Model | What it does |
|---|---|---|
| [`reviewer`](agents/reviewer.md) | sonnet | Explains the uncommitted changes in plain words and lists likely mistakes, secrets and leftovers. It has only reading tools, so it cannot change anything. |
| [`committer`](agents/committer.md) | haiku | Commits in the style of the project's history, leaving out secrets and build output. Commits only what you staged, if you staged something. Never pushes or rewrites history. |
| [`releaser`](agents/releaser.md) | sonnet | Picks the version, runs the tests, tags and publishes, following the project's instructions. Stops if the project does not do releases, something is unclear or a check fails. Never force-pushes or moves a tag. |

To tell `releaser` that a project has no releases, say so in that project's `CLAUDE.md`.

### Agents

Each subagent launched through the Agent tool is listed with its type, description, model and run time: `● running`, `✔ done`, `✘ failed` or `✘ denied`. While an agent is running, a `◀ main conversation` row at the top (key `m`) takes the main view back from an agent. Running agents come next, and each opens in the main view when you click it, press its digit key (1-9) or focus it (Tab) and press Enter. The list keeps the last 50. While an agent is running and the tab is showing, it redraws every 5 seconds, and stops once none is running. A finished agent shows its run time only when the end is known: a foreground agent always, a background agent when the tab was showing as it stopped (accurate to about 5 seconds). `?` (or a click on `? keys` under the list) shows the tab's keys in place of the list, and `?` again goes back.

### How it is built

| File | What it does |
|---|---|
| `agents/reviewer.md`, `agents/committer.md`, `agents/releaser.md` | The agents that `s`, `c` and `z` run. |
| `hooks/register.tsx` | The hooks module: tab lifecycle, `/side-pane`, the skill call, the timer, and the data behind each tab |
| `hooks/audit.tsx` | The Audit list (a client module: filters, scrolling, mouse, the list of keys) |
| `hooks/files.tsx` | The Explorer, Session and Git lists, the filter and search of the Explorer, the file and diff viewer, and the lists of keys (a client module) |
| `skills/side-pane/SKILL.md` | Lets Claude open or close the pane when you ask |
| `types/index.d.ts` | Types for the saved Agents list and the Git tab |

Text that comes from outside the plugin (file paths, file contents, diffs, agent reports, agent descriptions, audit log lines) has control characters replaced with spaces before it is drawn, so it cannot send terminal escape sequences.

## License

MIT
