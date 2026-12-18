# Claude Code Status Line

Version **1.5.1** is a dependency-free PowerShell 7+ status line for Claude Code on Windows, installable as a Claude Code plugin. It renders Claude Code's status JSON as up to five ANSI-colored lines with model, context usage, session token totals, time and cost, workspace, Git state, and rate limits with a pace calendar.

## Display

![The status line in Windows Terminal: model, context bar, session tokens, time and cost; workspace and session; Git state; 5h and 7d pace calendars](assets/statusline.png)

```text
Opus 5.5 high ▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉ 62% of 400K (1M) | session i 346 o 119.8K cache w 443.3K cache r 20.1M | API 4m S 7h 20m | $2.03
D:\work\my-project | Refactor status output | +12 -3
owner/repo | ● synced | main
5h ▉▉▉◆▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉ 11m ahead ↻ 4h 1m | 7d ▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉◆▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉ ~1d 17h ahead ↻ 3d 0h
```

Segments disappear when their source data is not present. Rate-limit values appear only when Claude Code provides them for the current account or gateway. The only network access is an optional background `git fetch` (see `$GitFetchRefreshSeconds`); everything else is read locally.

## Install

Requirements: Windows, PowerShell 7+, Claude Code, and a terminal that supports ANSI colors and Unicode.

### As a plugin (recommended)

In Claude Code, run:

```text
/plugin marketplace add avatorl/forclaude-plugins
/plugin install status-line@avatorl
/status-line:install
```

(On Claude Code versions before 2.1.275: `/plugin marketplace add avatorl/forclaude-plugins`, then `/plugin install status-line@avatorl`.)

The install command runs `install.ps1`, which:

- copies `statusline.ps1` and `statusline.cmd` to `%LOCALAPPDATA%\claude-status-line\bin`. Claude Code keeps plugin files in a folder named after the plugin version, so the status line runs from this fixed copy instead;
- points `statusLine` in `~/.claude/settings.json` at that copy, keeping your other settings and any `padding`, after saving a backup next to it (`settings.json.bak-<date>-<time>`).

Plugin updates reach the status line on their own: a `SessionStart` hook refreshes the copy at the start of each session. To uninstall, remove `statusLine` from your settings, uninstall the plugin, and delete `%LOCALAPPDATA%\claude-status-line`.

### Manually

1. Keep `statusline.ps1` and `statusline.cmd` together in a stable directory.
2. Add the command to `~/.claude/settings.json` (or the applicable project settings):

   ```json
   {
     "statusLine": {
       "type": "command",
       "command": "pwsh -NoProfile -File \"C:\\path\\to\\forclaude-plugins\\plugins\\status-line\\statusline.ps1\"",
       "padding": 2
     }
   }
   ```

   Alternatively, point `command` to the absolute path of `statusline.cmd`.
3. Restart Claude Code or wait for the settings change to take effect.

The script reads Claude Code's JSON payload from stdin and writes the status lines to stdout. It does not need `jq`, `gh`, or third-party PowerShell modules.

## Customize

Put your settings in `~/.claude/claude-status-line.json`. Keys are the setting names below without `$`; anything left out keeps its default. Unknown keys and values of the wrong type are ignored, and a file that does not parse is ignored as a whole. Changes show on the next refresh, and the file survives plugin updates:

```json
{
  "ShowPlanName": true,
  "Line4Layout": ["rate_limits", "version"]
}
```

With a manual install you can instead edit the settings at the top of `statusline.ps1`; the JSON file still takes precedence.

The layout arrays put segments on lines. Remove, reorder, or move segment names between lines:

```powershell
$Line1Layout = @('model', 'mode', 'context_bar', 'tokens', 'duration', 'cost')
$Line2Layout = @('path', 'added_dirs', 'session_name', 'lines_changed')
$Line3Layout = @('repo_name', 'git_sync', 'git_detail')
$Line4Layout = @('rate_limits', 'statusline_version')   # add 'version' to show the Claude Code version
```

Other settings:

| Setting | Default | Purpose |
| --- | --- | --- |
| `$ShowSectionLabels` | `$false` | `$true` adds `Tokens:`, `Time:` and `Usage:` labels |
| `$ShowPlanName` | `$false` | `$true` puts the subscription plan (`Pro`, `Max`) before the model name |
| `$ShowResetTime` | `$false` | `$true` adds the local reset time (5h: `15:10`, 7d: `2026-12-20 11:09`) after the reset countdowns |
| `$DurationFallbackMode` | `'show-available'` | `'require-both'` hides the time segment unless both API and session durations exist |
| `$DebugLog` | `$false` | `$true` appends the raw stdin JSON to `statusline.stdin.log` next to the script |
| `$GitFetchRefreshSeconds` | `300` | Starts a hidden `git fetch` in the background at most this often, so ahead/behind stays current. `0` disables it. |
| `$GitFetchLockTimeoutSeconds` | `600` | Age after which a stuck fetch lock is ignored |
| `$SegmentFallbackMaxLength` | `50` | Max length for session, repo, path and branch text when the terminal width is unknown |
| `$SegmentMinLength` | `12` | Shortest those names are cut to while fitting a line to the terminal |
| `$SevenDayOnPacePoints` | `5` | A 7d pace gap up to this many percentage points either way (5 = 8.4 hours) is shown as `on pace` |
| `$SevenDayHighUsagePercent` | `95` | From this 7d usage on, `$SevenDayHighUsageOnPacePoints` applies instead |
| `$SevenDayHighUsageOnPacePoints` | `1` | Tighter 7d on-pace tolerance at high usage (1 point = 1h 41m) |
| `$AutoCompactBufferTokens` | `33000` | Tokens before the end of the auto-compact window where compaction triggers (the "Autocompact buffer" in `/context`); marked dark red on the context bar. `0` hides the marker. |

### Fitting the terminal width

Claude Code passes the terminal width to the script in the `COLUMNS` environment variable and cuts lines that are too wide with `…`. Each line is fitted to `COLUMNS - 4`, minus twice the `statusLine.padding` setting (read from your settings), as the [status line docs](https://code.claude.com/docs/en/statusline) recommend:

1. Paths, session names, repo names and git branch names start at 40% of that width.
2. If a line is still too long, the longest of those names on it is shortened further, down to `$SegmentMinLength` characters, ending with `…`.
3. If it still does not fit (fixed-width content such as the bars), the line is cut with `…`.

When no width is available (for example when you run the script by hand with piped input), names are capped at `$SegmentFallbackMaxLength` and lines are not cut.

## Segments

| Segment | Displays |
| --- | --- |
| `model` | Subscription plan in light grey (`Pro`, `Max`; only with `$ShowPlanName`) followed by the model display name in cyan, falling back to the model ID |
| `mode` | Reasoning effort, fast mode, non-default output style, agent name, and Vim mode when available |
| `context_bar` | Context usage bar, percentage and window size; see [Context bar](#context-bar) |
| `tokens` | Session token totals: `session i … o … cache w … cache r …`; see [Session tokens](#session-tokens) |
| `last_call_tokens` | Not in the default layout. The latest call's input, output, cache-write and cache-read tokens (zero values hidden). While a response streams, output can briefly show a partial count. |
| `duration` | API wait time, always shown (`-` without data, `<1m`, `1m`, `11m`, `1h34m`), and wall-clock session time from 30 seconds, labelled `S` (`S 7h 20m`) |
| `cost` | Estimated session cost in USD, as reported by Claude Code (light grey amount, no label) |
| `path` | Current workspace directory |
| `added_dirs` | Count of directories added with `/add-dir` (`+2 dirs`), hidden when none |
| `session_name` | Custom or generated session title, when available |
| `lines_changed` | Session lines added and removed |
| `repo_name` | Repository owner/name from Claude Code's payload, or from a GitHub `origin` remote |
| `git_sync` | Upstream sync state: `● synced`, `○ synced dirty`, `○ ahead 2`, `○ behind 1`, `○ diverged 1/3`, `○ no upstream` |
| `git_detail` | Branch and staged, unstaged, untracked, or conflicted file counts |
| `rate_limits` | 5-hour and 7-day usage with a pace calendar and reset time; see [Rate limits](#rate-limits) |
| `statusline_version` | This status line's own version, dim (`status line v1.5.1`); last on the bottom row by default |
| `version` | Not in the default layout. Claude Code version, dim (`v2.1.351`) |

### Context bar

```text
▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉ 62% of 400K (1M)
```

- **Percentage and window.** The bar and percentage use Claude Code's `used_percentage`, which is measured against the *auto-compact window*, not the model's full window. So the window size follows the percentage in light grey (`of 400K`), and the model's full window follows in dark grey (`(1M)`). When the two are the same, only one size is shown (`50% of 200K`).
- **Bar.** Twenty cells, colored green, then yellow from 75% and red from 90%.
- **Overhead (light grey).** The first filled cells are always light grey (the same color as labels and past slots in the pace calendar), whatever the usage color: they are the fixed overhead, system prompt, tools, MCP tools and instructions, and skills. The status line payload has no breakdown, so the overhead is estimated as the prompt size of the session's first API call in the transcript, which carries little besides that overhead.
- **Auto-compact buffer (dark red).** Compaction triggers `$AutoCompactBufferTokens` (default 33K, the "Autocompact buffer" in `/context`) before the end of the window. Empty cells in that zone are dark red, so compaction happens where the red cells start.
- **Where the window comes from**, in Claude Code's own order: the `CLAUDE_CODE_AUTO_COMPACT_WINDOW` environment variable; else `modelSettings.<model id>.autoCompactWindow` (saved by `/autocompact`) or `autoCompactWindow` in managed, project-local, project or user settings; else it is inferred from `total_input_tokens / used_percentage` (from 5% up, rounded to 50K). Models with a native 1M window default to a 400K window. A one-launch `claude --autocompact` is not visible to the script.

### Session tokens

- Summed from the session transcript (`transcript_path`) plus every subagent transcript next to it (`<session>/subagents/agent-*.jsonl`), whatever model they ran on. Claude Code's `total_input_tokens`/`total_output_tokens` hold only the last call's values, so they are not used.
- One API response is written as several transcript lines sharing a message ID; it is counted once.
- Background helper calls that Claude Code writes to no transcript (such as session title generation) are not counted.
- Transcripts are read incrementally: the byte offset and running totals are kept in `%LOCALAPPDATA%\claude-status-line\session-tokens`, so only new lines are parsed on each refresh. The first refresh of a long session takes a few seconds.
- Colors: input and output are plain below 10K, bright yellow from 10K, yellow from 100K, bright red from 1M, red from 10M. Cache write and cache read values are always light grey.

### Rate limits

```text
5h ▉▉▉◆▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉ 11m ahead ↻ 4h 1m
```

- **No percentage** for 5h and 7d: the pace calendar shows usage against time instead. The percentage appears only while there is no reset time to draw a calendar from. The spend limit keeps its percentage (green, yellow from 75%, red from 90%).
- **Pace calendar**, modeled on the Copilot status line: the window as time slots (5h: 20 x 15 min, 7d: 42 x 4 hours). Light grey slots are past, `◆` is now, dark grey slots are future. Green slots before `◆` mean usage trails an even pace; red slots after `◆` mean it runs ahead. The gap is shown as time: `21m behind`, `1h 5m ahead`, `on pace`, or `limit reached`. For 7d it is rounded to whole hours (`~2h ahead`, `~1d 17h behind`), since one reported percentage point there is about 1h 41m. A 7d gap of up to 5 points (8.4 hours) either way is `on pace`, so a single percentage step does not flip the label. From 95% used the tolerance drops to 1 point (1h 41m), so running ahead shows while little allowance is left.
- **Reset**: countdown (`↻ 4h 1m`, `↻ 3d 0h`). With `$ShowResetTime = $true` the local reset time follows it (5h: `15:10`, 7d: `2026-12-20 11:09`); off by default.
- A spend limit, when present, is shown as a 10-cell usage bar with its reset countdown.

### Colors

Text uses one light grey and one dark grey, so labels look the same everywhere:

- **Light grey** (`38;5;250`): `Pro`, `of 400K`, `session` before the token totals, `5h`, `7d`, `spend`, `on pace`, the workspace path, cache write and read values, the cost amount. Context overhead cells and past pace slots use the same light grey.
- **Dark grey** (`90`): effort and mode (`medium`, `fast`), `(1M)`, token labels (`i`, `o`, `cache w`, `cache r`), `API` and `S` in the time segment, the session name, `○`, `+2 dirs`, reset countdowns and times, and the `|` separators.
- **Values** keep their own colors: model and API time cyan, percentages green/yellow/red, input and output token counts by size, lines added green and removed red. Plain values (small token counts, session time, repo, Git state and branch) use the terminal's default color.

## Data and behavior

Claude Code sends a JSON status payload to standard input. This version reads `model`, `workspace`, `cwd`, `session_name`, `transcript_path`, `context_window`, `cost`, `rate_limits`, `effort`, `fast_mode`, `output_style`, `version`, `agent`, and `vim`. Optional or null fields are omitted from the output. Numbers are parsed culture-invariantly; terminal control characters in displayed text are removed.

Files the script reads besides the payload:

- Session and subagent transcripts, for token totals and the overhead estimate.
- `~/.claude/claude-status-line.json`, your settings, when it exists.
- `~/.claude/.credentials.json`, only its `subscriptionType` field, for the plan name, and only with `ShowPlanName` on. It is read once per session (the first refresh); later refreshes use the saved plan name.
- Claude Code settings files (managed, project-local, project, user), only `autoCompactWindow`, `modelSettings.<model id>.autoCompactWindow` and `statusLine.padding`.
- The `COLUMNS` environment variable, for the terminal width.

Files it writes, all under `%LOCALAPPDATA%\claude-status-line`: token totals per transcript (`session-tokens`), the plan name per session (`plan`, removed 30 days after it was saved) and git fetch markers (`git-fetch`); a plugin install adds the script copy (`bin`). With `DebugLog` on it also writes `statusline.stdin.log` next to the script.

Git segments use local `git status --porcelain=v2 --branch` data. When the branch has an upstream, a hidden `git fetch` runs in the background at most every `$GitFetchRefreshSeconds` so ahead/behind stays current; the status line never waits for it. The script does not change repository files or query Claude or GitHub services.

Claude Code supports multiple status-line output rows, ANSI colors, and a `padding` setting. See the [official status-line documentation](https://code.claude.com/docs/en/statusline) for the current payload schema and settings behavior.

## Test

Run the smoke checks with:

```powershell
pwsh -NoProfile -File .\tests\statusline-smoke.ps1
```

The test runs the script with a sandboxed profile (no real credentials, settings or saved state) and checks the rendered lines, incremental token counting with a subagent transcript, the auto-compact window, and invalid input.

## License

MIT
