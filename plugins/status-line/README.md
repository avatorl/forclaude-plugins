# Claude Code Status Line

**Version 1.6.6.** A status line for Claude Code on Windows. It shows the model, how full the context is, how much the session has used, your Git state and your usage limits, all at the bottom of the screen.

![The status line in Windows Terminal: model, context bar, session tokens, time and cost; workspace and session; Git state; 5h and 7d pace calendars](assets/statusline.png)

```text
Opus 5.5 high ▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉ 62% of 400K (1M) | session i 346 o 119.8K cache w 443.3K cache r 20.1M | API 4m S 7h 20m | $2.03
D:\work\my-project | Refactor status output | +12 -3
owner/repo | ● synced | main
5h ▉▉▉◆▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉ 41m ahead ↻ 4h 1m | 7d ▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉◆▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉ ~1d 17h ahead ↻ 3d 0h | s.l. v1.6.6
```

## What you see

**Row 1: the model and this session**
- The model and its effort level, for example `Opus 5.5 high`.
- The context bar shows how full the conversation is. Grey cells at the start are Claude's fixed setup (system prompt, tools, skills). The colored cells are the rest, green, then yellow, then red as it fills. Dark red cells at the end mark where Claude Code will compact the conversation.
- `session i … o …` is the total input and output tokens of this session, subagents included.
- `API 4m` is how long you waited for Claude, and `S 7h 20m` is how long the session has been open.
- `$2.03` is the estimated cost of the session.

**Row 2: where you are.** The folder, the session's name, and lines added and removed.

**Row 3: Git.** The repository, whether it is in step with GitHub (`● synced`, `○ ahead 2`…), the branch, and changed files.

**Row 4: your usage limits.**
- `5h` and `7d` are your 5-hour and weekly limits, drawn as a calendar. Each cell is a slice of time, and `◆` is now.
- Green means you are using less than an even pace. Red means you are running ahead and may hit the limit early.
- `↻ 4h 1m` is the time until the limit resets.
- The row ends with the status line's version.

Anything Claude Code doesn't report is simply left out.

## Install

You need Windows, [PowerShell 7](https://aka.ms/powershell) and Claude Code. In Claude Code, run:

```text
/plugin marketplace add avatorl/forclaude-plugins
/plugin install status-line@avatorl
/status-line:install
```

That's it. The status line appears on the next refresh, and plugin updates reach it automatically at the start of each session.

**To uninstall:** remove `statusLine` from `~/.claude/settings.json`, uninstall the plugin, and delete `%LOCALAPPDATA%\claude-status-line`.

## Change what it shows

Create `~/.claude/claude-status-line.json` with only the settings you want to change. For example, this shows your plan name and the exact reset times:

```json
{
  "ShowPlanName": true,
  "ShowResetTime": true
}
```

The file survives plugin updates. A typo is harmless, because the status line ignores anything it doesn't recognize. See [Settings](#settings) for the full list.

## Privacy and safety

- Everything is read locally. Nothing is sent to Claude, GitHub or anyone else.
- The only network access is an optional background `git fetch`, which keeps "ahead/behind" current. Set `GitFetchRefreshSeconds` to `0` to turn it off.
- Your plan name is read from Claude Code's login file only if you turn on `ShowPlanName`, and only that one field.
- The status line never changes your repositories or your settings. Only the installer writes `settings.json`, and it makes a backup first.

---

## Technical reference

### Install details

`/status-line:install` runs `install.ps1`, which:

- copies `statusline.ps1` and `statusline.cmd` to `%LOCALAPPDATA%\claude-status-line\bin`. Claude Code keeps plugin files in a folder named after the plugin version, so the status line runs from this fixed copy instead;
- points `statusLine` in `~/.claude/settings.json` at that copy, keeping your other settings and any `padding`, after saving a backup next to it (`settings.json.bak-<date>-<time>`). Values are kept exactly as written (date-like strings are not reformatted), and the new file is written to a temporary name and then renamed, so Claude Code never sees a half-written file.

A `SessionStart` hook runs `install.ps1 -Sync`, which refreshes the copy in `bin` (each file is copied to a temporary name and renamed into place) and prints nothing. It does nothing until you have installed once.

**Manual install:** keep `statusline.ps1` and `statusline.cmd` together in a stable folder and add this to `~/.claude/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "pwsh -NoProfile -File \"C:\\path\\to\\statusline.ps1\"",
    "padding": 2
  }
}
```

Or point `command` at `statusline.cmd`. No `jq`, `gh` or PowerShell modules are needed.

### Settings

Keys in `~/.claude/claude-status-line.json` are the names below without `$`. With a manual install you can also edit the defaults at the top of `statusline.ps1`; the JSON file still takes precedence. Only the keys listed here are read. Unknown keys and values of the wrong type are ignored, and a file that does not parse is ignored as a whole.

| Setting | Default | Purpose |
| --- | --- | --- |
| `Line1Layout` … `Line5Layout` | see below | Which segments go on each row, in order |
| `ShowSectionLabels` | `false` | Adds `Tokens:`, `Time:` and `Usage:` labels |
| `ShowPlanName` | `false` | Puts the subscription plan (`Pro`, `Max`) before the model name |
| `ShowResetTime` | `false` | Adds the local reset time after the countdowns (5h: `15:10`, 7d: `2026-12-20 11:09`) |
| `DurationFallbackMode` | `'show-available'` | `'require-both'` hides the time segment unless both API and session times exist |
| `DebugLog` | `false` | Appends the raw stdin JSON to `statusline.stdin.log` next to the script. The log holds paths and session details; turn it off when done. |
| `GitFetchRefreshSeconds` | `300` | Runs a hidden `git fetch` at most this often. `0` turns it off. |
| `GitFetchLockTimeoutSeconds` | `600` | Age after which a stuck fetch lock is ignored |
| `SegmentFallbackMaxLength` | `50` | Max length of path, session, repo and branch names when the terminal width is unknown |
| `SegmentMinLength` | `12` | Shortest those names are cut to while fitting a row |
| `FiveHourOnPaceMinutes` | `15` | A 5h gap under this many minutes either way shows as `on pace` |
| `FiveHourFinalMinutes` | `30` | In this many last minutes before the 5h reset, `FiveHourFinalOnPaceMinutes` applies instead |
| `FiveHourFinalOnPaceMinutes` | `1` | Tighter 5h on-pace tolerance close to the reset: a gap of 1 minute or more shows |
| `SevenDayOnPacePoints` | `5` | A 7d gap up to this many percentage points (5 = 8.4 hours) shows as `on pace` |
| `SevenDayHighUsagePercent` | `95` | From this 7d usage on, `SevenDayHighUsageOnPacePoints` applies instead |
| `SevenDayHighUsageOnPacePoints` | `1` | Tighter 7d on-pace tolerance at high usage (1 point = 1h 41m) |
| `AutoCompactBufferTokens` | `33000` | Size of the dark red auto-compact zone (the "Autocompact buffer" in `/context`). `0` hides it. |

Default layout:

```powershell
$Line1Layout = @('model', 'mode', 'context_bar', 'tokens', 'duration', 'cost')
$Line2Layout = @('path', 'added_dirs', 'session_name', 'lines_changed')
$Line3Layout = @('repo_name', 'git_sync', 'git_detail')
$Line4Layout = @('rate_limits', 'statusline_version')   # add 'version' to show the Claude Code version
$Line5Layout = @()
```

### Segments

| Segment | Displays |
| --- | --- |
| `model` | Plan in light grey (only with `ShowPlanName`), then the model display name in cyan, falling back to the model ID |
| `mode` | Reasoning effort, fast mode, non-default output style, agent name, and Vim mode |
| `context_bar` | Context usage bar, percentage and window size; see [Context bar](#context-bar) |
| `tokens` | Session token totals, `session i … o … cache w … cache r …`; see [Session tokens](#session-tokens) |
| `last_call_tokens` | Not in the default layout. The latest call's input, output, cache-write and cache-read tokens. While a response streams, output can briefly show a partial count. |
| `duration` | API wait time, always shown (`-` without data, `<1m`, `11m`, `1h34m`), and wall-clock session time from 30 seconds, labelled `S` (`S 7h 20m`) |
| `cost` | Estimated session cost in USD, as reported by Claude Code (light grey, no label) |
| `path` | Current workspace folder |
| `added_dirs` | Count of folders added with `/add-dir` (`+2 dirs`) |
| `session_name` | Custom or generated session title |
| `lines_changed` | Session lines added and removed |
| `repo_name` | `owner/name` from Claude Code's payload, or from a GitHub `origin` remote |
| `git_sync` | `● synced`, `○ synced dirty`, `○ ahead 2`, `○ behind 1`, `○ diverged 1/3`, `○ no upstream` |
| `git_detail` | Branch, and staged, unstaged, untracked and conflicted file counts |
| `rate_limits` | 5-hour and 7-day pace calendars and a spend limit bar, with reset countdowns; see [Rate limits](#rate-limits) |
| `statusline_version` | This status line's version, dim (`s.l. v1.6.6`) |
| `version` | Not in the default layout. Claude Code's version, dim (`v2.1.351`) |

### Context bar

- **Percentage and window.** The bar and percentage are Claude Code's `used_percentage`, which is measured against the *auto-compact window*, not the model's full window. So the window follows the percentage in light grey (`of 400K`), and the model's full window follows in dark grey (`(1M)`). When they are the same, only one size is shown.
- **Colors.** Twenty cells: green, yellow from 75%, red from 90%.
- **Overhead (light grey).** The first filled cells are the fixed overhead: system prompt, tools, MCP tools and instructions, skills. The payload has no breakdown, so it is estimated as the prompt size of the session's first API call.
- **Auto-compact buffer (dark red).** Compaction triggers `AutoCompactBufferTokens` before the end of the window; empty cells in that zone are dark red.
- **Where the window comes from**, in Claude Code's own order: the `CLAUDE_CODE_AUTO_COMPACT_WINDOW` environment variable; then `modelSettings.<model id>.autoCompactWindow` (saved by `/autocompact`) or `autoCompactWindow` in managed, project-local, project or user settings; otherwise it is inferred from `total_input_tokens / used_percentage` (from 5% up, rounded to 50K). A one-launch `claude --autocompact` is not visible to the script.

### Session tokens

- Summed from the session transcript (`transcript_path`) plus every subagent transcript next to it (`<session>/subagents/agent-*.jsonl`). Claude Code's `total_input_tokens`/`total_output_tokens` hold only the last call, so they are not used.
- One API response is written as several lines sharing a message ID; it is counted once.
- Background helper calls that Claude Code writes to no transcript (such as session title generation) are not counted.
- Transcripts are read incrementally: the byte offset and running totals are kept in `%LOCALAPPDATA%\claude-status-line\session-tokens`, so each refresh only parses new lines. At most 32 MB is read per refresh, so the first look at a very large transcript is spread over a few refreshes.
- Colors: input and output are plain below 10K, bright yellow from 10K, yellow from 100K, bright red from 1M, red from 10M. Cache values are light grey.

### Rate limits

- **Right after a 5h reset** Claude Code may send no 5h figures for a while. The 5h block then stays, as an empty calendar marked `no data yet`.
- **No percentage** for 5h and 7d: the pace calendar shows usage against time instead. The percentage appears only while there is no reset time to draw a calendar from.
- **Pace calendar**, modeled on the Copilot status line: 5h is 20 slots of 15 minutes, 7d is 42 slots of 4 hours. Light grey slots are past, `◆` is now, dark grey slots are future. Green slots before `◆` mean usage trails an even pace; red slots after it mean it runs ahead. The gap is shown as time (`21m behind`, `1h 5m ahead`, `on pace`); a used-up allowance turns the rest of the calendar red and shows `limit reached` in black on red. For 7d it is rounded to whole hours (`~2h ahead`), since one percentage point there is about 1h 41m. A 5h gap under 15 minutes either way counts as `on pace`; in the last 30 minutes before the reset, any gap of 1 minute or more shows. A 7d gap of up to 5 points either way counts as `on pace`; from 95% used the tolerance drops to 1 point.
- **Reset**: a countdown (`↻ 4h 1m`, `↻ 3d 0h`). With `ShowResetTime` the local time follows it.
- **Spend limit**, when present: a 10-cell usage bar with percentage and reset countdown.
- A malformed reset time hides only that window's countdown and calendar, not the whole row.

### Fitting the terminal width

Claude Code passes the terminal width in `COLUMNS` and cuts lines that are too wide. Each row is fitted to `COLUMNS - 4`, minus twice `statusLine.padding`:

1. Paths, session names, repo names and branch names start at 40% of that width.
2. If a row is still too long, the longest of those names is shortened further, down to `SegmentMinLength`, ending with `…`.
3. If it still does not fit, the row is cut with `…`.

Without a known width, names are capped at `SegmentFallbackMaxLength` and rows are not cut.

### Colors

- **Light grey** (`38;5;250`): `Pro`, `of 400K`, `session`, `5h`, `7d`, `spend`, `on pace`, the path, cache values, the cost. Overhead cells and past pace slots use the same grey.
- **Dark grey** (`90`): effort and mode, `(1M)`, token labels, `API` and `S`, the session name, `○`, `+2 dirs`, reset countdowns and times, the version, and the `|` separators.
- **Values** keep their own colors: model and API time cyan, percentages green/yellow/red, token counts by size, lines added green and removed red.

### Data, files and security

Claude Code sends a JSON payload to stdin. The script reads `model`, `workspace`, `cwd`, `session_name`, `session_id`, `transcript_path`, `context_window`, `cost`, `rate_limits`, `effort`, `fast_mode`, `output_style`, `version`, `agent` and `vim`. Numbers are parsed culture-invariantly. Control characters (including stray ANSI escapes) are removed from every displayed text, so payload values and file contents cannot inject terminal sequences.

**Reads:** session and subagent transcripts; `~/.claude/claude-status-line.json`; Claude Code settings files (managed, project-local, project, user), only `autoCompactWindow`, `modelSettings.<model id>.autoCompactWindow` and `statusLine.padding`; with `ShowPlanName` on, the `subscriptionType` field of `~/.claude/.credentials.json`, once per session; and `COLUMNS`.

**Writes**, all under `%LOCALAPPDATA%\claude-status-line`: token totals per transcript (`session-tokens`), the plan name per session (`plan`), git fetch markers (`git-fetch`) and the installed copy (`bin`). Every state file is written to a temporary name and renamed into place, so concurrent refreshes cannot corrupt it. State files not written for 30 days are removed, checked at most once a day. With `DebugLog` on, `statusline.stdin.log` is also written next to the script.

**Git:** one `git status --porcelain=v2 --branch` per refresh, run with `--no-optional-locks` (it never takes `index.lock`, so it cannot make your own git commands fail) and `core.fsmonitor=false` (a repository's config cannot make a refresh start a program). When the branch has an upstream, a hidden `git fetch --no-tags --prune` runs in the background at most every `GitFetchRefreshSeconds`. It runs with hooks off, with no credential prompts (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`), and through PowerShell `-EncodedCommand` with quoted literals, so folder names are never re-parsed by a shell. The status line never waits for it.

**Failure handling:** every segment and every row is rendered inside its own error handler. Bad input, a missing file or a git error only hides the affected part, and the script always exits normally.

See the [official status line documentation](https://code.claude.com/docs/en/statusline) for the payload schema and settings.

### Test

```powershell
pwsh -NoProfile -File .\tests\statusline-smoke.ps1
# preview the "limit reached" look without installing anything:
pwsh -NoProfile -File .\tests\limit-reached-demo.ps1
```

The test runs the script in a sandboxed profile (no real login file, settings or saved state). It checks the rendered rows, incremental token counting with a subagent transcript, the auto-compact window, width fitting, settings overrides (including `ShowResetTime`), a malformed reset time, and invalid input.

## License

MIT
