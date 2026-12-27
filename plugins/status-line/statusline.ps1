# Claude Code Status Line for Windows / PowerShell 7+
# Version: 1.6.6
#
# Claude Code runs this script on every status line refresh and pipes a JSON payload
# (model, context window, cost, rate limits, workspace...) to its stdin. The script
# prints up to five ANSI-colored lines to stdout. Each line is a list of segment names
# (see Resolve-Segment); a segment with no data is left out.
#
# How the file is organized, top to bottom:
#   Configuration     defaults, then overrides from ~/.claude/claude-status-line.json
#   Constants         glyphs, UTF-8 console encoding, ANSI colors, per-run caches
#   Text width        fitting lines to the terminal width that Claude Code passes in COLUMNS
#   State files       %LOCALAPPDATA%\claude-status-line: atomic writes, cleanup,
#                     the throttled background `git fetch`
#   Payload helpers   safe field access, number parsing, text sanitizing, formatting
#   Auto-compact      which window the context percentage is measured against
#   Segments          context bar, token totals (read from transcripts), time, plan,
#                     cost, rate limits with pace calendars, mode, git
#   Line assembly     segments -> lines, shortening names until each line fits
#   Main              read stdin, run git once, print the lines, housekeeping
#
# Safety rules the code follows:
#   - Never fail: every segment and every line is rendered inside try/catch, and bad
#     or missing input just leaves that part out.
#   - Never print control characters from the payload or from files (Get-SafeText).
#   - Never write outside %LOCALAPPDATA%\claude-status-line (plus statusline.stdin.log
#     next to the script, only with DebugLog on). Writes are atomic.
#   - Read only what is needed: from Claude Code's login file only the plan type, and
#     only with ShowPlanName on. Nothing is sent anywhere. The only network access is
#     the optional background `git fetch`, run with hooks and fsmonitor off and
#     without login prompts.

# This script's own version (keep in step with the header and plugin.json); shown by 'statusline_version'.
$script:StatuslineVersion = '1.6.6'

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

# Segment layout, one array per output line. Empty lines are not printed.
$Line1Layout = @('model', 'mode', 'context_bar', 'tokens', 'duration', 'cost')
$Line2Layout = @('path', 'added_dirs', 'session_name', 'lines_changed')
$Line3Layout = @('repo_name', 'git_sync', 'git_detail')
$Line4Layout = @('rate_limits', 'statusline_version')   # add 'version' to show the Claude Code version
$Line5Layout = @()

# $true prefixes groups with "Tokens:", "Time:" and "Usage:".
$ShowSectionLabels = $false

# $true prefixes the model with the subscription plan ("Pro", "Max").
$ShowPlanName = $false

# $true also shows the local reset time after the 5h and 7d countdowns
# ("↻ 4h 1m 15:10", "↻ 6d 5h 2026-12-23 18:00"); $false shows only the countdown.
$ShowResetTime = $false

# Duration segment: 'show-available' shows whichever of API/session exists;
# 'require-both' hides the Time segment unless both values exist.
$DurationFallbackMode = 'show-available'

# $true appends the raw stdin JSON to statusline.stdin.log next to this script.
$DebugLog = $false

# Background `git fetch` for ahead/behind accuracy (0 disables it).
$GitFetchRefreshSeconds = 300
$GitFetchLockTimeoutSeconds = 600

# Lines are fitted to the terminal width that Claude Code passes in COLUMNS, minus
# 4 columns of built-in spacing and twice the statusLine "padding" setting.
# Paths, session names, repo names and branch names are first capped at 40% of
# that width, then shortened further (down to $SegmentMinLength) until the line
# fits; a line that still does not fit is cut with an ellipsis.
# $SegmentFallbackMaxLength caps those names when no width is available.
$SegmentFallbackMaxLength = 50
$SegmentMinLength = 12

# 5h pace: a gap under $FiveHourOnPaceMinutes either way is shown as "on pace". In the
# last $FiveHourFinalMinutes before the reset the tighter $FiveHourFinalOnPaceMinutes
# applies, so even a small gap shows while the window is about to end.
$FiveHourOnPaceMinutes = 15
$FiveHourFinalMinutes = 30
$FiveHourFinalOnPaceMinutes = 1

# 7d pace: a gap up to this many percentage points either way is shown as "on pace"
# (one point of the 7-day window is about 1h 41m, so 5 points = 8.4 hours). From
# $SevenDayHighUsagePercent used, the tighter $SevenDayHighUsageOnPacePoints applies,
# so being ahead shows up while little allowance is left.
$SevenDayOnPacePoints = 5
$SevenDayHighUsagePercent = 95
$SevenDayHighUsageOnPacePoints = 1

# Auto-compact buffer: compaction triggers this many tokens before the end of the
# auto-compact window ("Autocompact buffer" in /context). Marked dark red at the
# end of the context bar; 0 hides the marker.
$AutoCompactBufferTokens = 33000

# Optional overrides from ~/.claude/claude-status-line.json, so settings survive
# updates (a plugin install replaces this file on every update). Keys are the
# variable names above without "$", e.g. { "ShowPlanName": true,
# "Line4Layout": ["rate_limits", "version"] }. Unknown keys and values of the
# wrong type are ignored; a missing or broken file leaves the defaults.
# Only these names can be set from the file; every other key is ignored, so the file
# can never touch the script's internal variables.
$ConfigurableSettings = @(
    'Line1Layout', 'Line2Layout', 'Line3Layout', 'Line4Layout', 'Line5Layout',
    'ShowSectionLabels', 'ShowPlanName', 'ShowResetTime', 'DurationFallbackMode', 'DebugLog',
    'GitFetchRefreshSeconds', 'GitFetchLockTimeoutSeconds', 'SegmentFallbackMaxLength', 'SegmentMinLength',
    'FiveHourOnPaceMinutes', 'FiveHourFinalMinutes', 'FiveHourFinalOnPaceMinutes',
    'SevenDayOnPacePoints', 'SevenDayHighUsagePercent', 'SevenDayHighUsageOnPacePoints', 'AutoCompactBufferTokens'
)
$ConfigPath = Join-Path $HOME '.claude\claude-status-line.json'
if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
    try {
        $config = Get-Content -Raw -LiteralPath $ConfigPath | ConvertFrom-Json -AsHashtable
        if ($config -is [System.Collections.IDictionary]) {
            foreach ($key in @($config.Keys)) {
                if ($key -notin $ConfigurableSettings) { continue }
                $value = $config[$key]
                $current = Get-Variable -Name $key -ValueOnly
                if ($current -is [array]) {
                    if ($null -eq $value) { $value = @() }
                    if ($value -is [string] -or $value -is [array]) { Set-Variable -Name $key -Value @(@($value) | ForEach-Object { [string]$_ }) }
                } elseif ($current -is [bool]) {
                    if ($value -is [bool]) { Set-Variable -Name $key -Value $value }
                } elseif ($current -is [string]) {
                    if ($value -is [string]) { Set-Variable -Name $key -Value $value }
                } elseif ($value -is [int] -or $value -is [long] -or $value -is [double]) {
                    Set-Variable -Name $key -Value $value
                }
            }
        }
    } catch {}
}

# ---------------------------------------------------------------------------
# Constants: glyphs, encoding, colors
# ---------------------------------------------------------------------------

$stdinLogPath = Join-Path $PSScriptRoot 'statusline.stdin.log'
$script:Ellipsis = [string][char]0x2026    # …
$script:ResetIcon = [string][char]0x21BB   # ↻
$script:NowMarker = [string][char]0x25C6   # ◆

# Claude Code sends and expects UTF-8; without this, glyphs turn into '?'.
$script:Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $script:Utf8NoBom
[Console]::OutputEncoding = $script:Utf8NoBom
$OutputEncoding = $script:Utf8NoBom

# ANSI SGR color sequences. Text uses one light grey ($Grey) for labels such as
# "Pro", "5h" and "session", and one dark grey ($Dim) for secondary text such as
# "medium", "i", "o", "cache", "cost" and reset times.
$script:Esc = [char]27
$script:Reset = "$($script:Esc)[0m"
$script:Dim = "$($script:Esc)[90m"
$script:Grey = "$($script:Esc)[38;5;250m"
$script:Green = "$($script:Esc)[32m"
$script:Yellow = "$($script:Esc)[33m"
$script:Red = "$($script:Esc)[31m"
$script:BrightRed = "$($script:Esc)[91m"
$script:LimitReached = "$($script:Esc)[38;5;16;48;5;196m" # "limit reached": black on red, fixed colors so no terminal theme can fade them
$script:BrightYellow = "$($script:Esc)[93m"
$script:Cyan = "$($script:Esc)[36m"
$script:PastSlot = $script:Grey                 # elapsed pace-calendar slots (same light grey as labels)
$script:Overhead = $script:PastSlot              # context cells for system prompt, tools, MCP, skills (same grey as past pace slots)
$script:Unused = "$($script:Esc)[38;5;236m"     # empty bar cells / future slots
$script:CompactZone = "$($script:Esc)[38;5;52m" # empty context cells in the auto-compact buffer
$script:Separator = " $($script:Dim)|$($script:Reset) "

# Per-run caches and state: transcript token totals by path (Get-TranscriptTokenTotals),
# caps and shown lengths of shortenable segments (Build-StatusLine), parsed settings
# files, repo name and plan name (lines can be rendered several times while fitting).
$script:TranscriptTotalsCache = @{}
$script:SegmentLimits = @{}
$script:SegmentShownLength = @{}
$script:SettingsFilesCache = @()
$script:SettingsFilesResolved = $false
$script:RepoNameCache = $null
$script:RepoNameResolved = $false
$script:PlanNameCache = $null
$script:PlanNameResolved = $false
$script:AvailableWidthResolved = $false

# ---------------------------------------------------------------------------
# Text width helpers
# ---------------------------------------------------------------------------

# Terminal width: COLUMNS (set by Claude Code for status line commands), else the
# console width when run by hand; $null when neither is available.
function Get-TerminalWidth {
    $columns = Get-Number $env:COLUMNS
    if ($columns -gt 0) { return [int]$columns }
    try {
        $width = [Console]::WindowWidth
        if ($width -gt 0) { return $width }
    } catch {}
    return $null
}

# Width a status line may use without being cut by Claude Code: the terminal width
# minus 4 columns of built-in spacing and the statusLine padding on both sides.
# $null when the width is unknown. Computed once per run.
function Get-AvailableWidth {
    if ($script:AvailableWidthResolved) { return $script:AvailableWidth }
    $script:AvailableWidthResolved = $true
    $script:AvailableWidth = $null
    $width = Get-TerminalWidth
    if ($width) {
        $padding = 0
        $configured = Get-Number (Get-SettingValue 'statusLine.padding')
        if ($configured -gt 0) { $padding = [int]$configured }
        $script:AvailableWidth = [math]::Max(20, $width - 4 - 2 * $padding)
    }
    return $script:AvailableWidth
}

# Starting cap for shortenable names (40% of the available width, minimum 20).
function Get-SegmentMaxLength {
    $width = Get-AvailableWidth
    if ($null -eq $width) { return $script:SegmentFallbackMaxLength }
    return [math]::Max(20, [int][math]::Floor($width * 0.4))
}

# Current cap for one shortenable segment; Build-StatusLine lowers it when a line is too long.
function Get-SegmentLimit([string]$Name) {
    if ($script:SegmentLimits.ContainsKey($Name)) { return $script:SegmentLimits[$Name] }
    return Get-SegmentMaxLength
}

# Shortens text to $max characters, ending with an ellipsis when cut.
function Limit-SegmentText([string]$Text, [int]$Max) {
    if ([string]::IsNullOrEmpty($Text) -or $Text.Length -le $Max) { return $Text }
    return $Text.Substring(0, [math]::Max(1, $Max - 1)) + $script:Ellipsis
}

# Shortens a shortenable segment's text to its current cap and records the shown
# length, so Build-StatusLine knows how much it can still take away.
function Limit-NamedSegmentText([string]$Name, [string]$Text) {
    $shown = Limit-SegmentText $Text (Get-SegmentLimit $Name)
    $script:SegmentShownLength[$Name] = if ($shown) { $shown.Length } else { 0 }
    return $shown
}

# Visible length of text with ANSI color codes removed.
function Get-VisibleLength([string]$Text) {
    return ([regex]::Replace($Text, "$([char]27)\[[0-9;]*m", '')).Length
}

# Cuts ANSI-colored text to $Max visible characters, ending with an ellipsis.
# Color codes are kept intact and colors are reset at the end.
function Limit-AnsiText([string]$Text, [int]$Max) {
    if ((Get-VisibleLength $Text) -le $Max) { return $Text }
    $result = [System.Text.StringBuilder]::new()
    $visible = 0
    $index = 0
    while ($index -lt $Text.Length -and $visible -lt ($Max - 1)) {
        $match = [regex]::Match($Text.Substring($index), "^$([char]27)\[[0-9;]*m")
        if ($match.Success) {
            [void]$result.Append($match.Value)
            $index += $match.Length
            continue
        }
        [void]$result.Append($Text[$index])
        $visible++
        $index++
    }
    return $result.ToString() + $script:Reset + $script:Ellipsis
}

# Appends timestamped raw stdin to statusline.stdin.log when debug logging is on.
function Write-StdinLog([string]$Raw) {
    if (-not $script:DebugLog -or [string]::IsNullOrWhiteSpace($Raw)) { return }
    try {
        $timestamp = (Get-Date).ToString("s")
        Add-Content -Path $script:stdinLogPath -Value @("===== $timestamp =====", $Raw, "") -Encoding utf8
    } catch {}
}

# ---------------------------------------------------------------------------
# State files (git fetch markers, session token totals)
# ---------------------------------------------------------------------------

# State lives outside the repo, under %LOCALAPPDATA%\claude-status-line (or %TEMP%).
function Get-StatuslineStateRoot() {
    $basePath = $env:LOCALAPPDATA
    if ([string]::IsNullOrWhiteSpace($basePath)) {
        $basePath = [System.IO.Path]::GetTempPath().TrimEnd('\')
    }
    return Join-Path $basePath 'claude-status-line'
}

# Lowercase hex SHA-256 of a string; used to turn paths into state file names.
function Get-Sha256Hex([string]$Text) {
    if ([string]::IsNullOrEmpty($Text)) { return $null }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
    $hashBytes = [System.Security.Cryptography.SHA256]::HashData($bytes)
    return ([System.BitConverter]::ToString($hashBytes)).Replace('-', '').ToLowerInvariant()
}

# Writes a text file atomically: the text goes to a temporary file in the same folder,
# which then replaces the target in one step. A status line run that is killed, or two
# runs at once, can never leave a half-written file behind. Creates the folder if needed.
function Write-FileAtomic([string]$Path, [string]$Text) {
    $directory = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }
    $temporary = "$Path.$PID.tmp"
    try {
        [System.IO.File]::WriteAllText($temporary, $Text, $script:Utf8NoBom)
        [System.IO.File]::Move($temporary, $Path, $true)
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
    }
}

# Removes state files not written for 30 days (token totals of old sessions, saved plan
# names, fetch markers of folders no longer used), so the state folder does not grow
# forever. Runs at most once a day, using a marker file's age.
function Remove-OldStateFiles {
    $root = Get-StatuslineStateRoot
    $marker = Join-Path $root 'last-cleanup'
    $age = Get-FileAgeSeconds $marker
    if ($null -ne $age -and $age -lt 86400) { return }
    try {
        Write-FileAtomic $marker ([DateTimeOffset]::UtcNow.ToString('o'))
        $cutoff = (Get-Date).AddDays(-30)
        foreach ($folder in @('session-tokens', 'plan', 'git-fetch')) {
            $path = Join-Path $root $folder
            if (-not (Test-Path -LiteralPath $path -PathType Container)) { continue }
            Get-ChildItem -LiteralPath $path -File |
                Where-Object { $_.LastWriteTime -lt $cutoff } |
                Remove-Item -Force -ErrorAction SilentlyContinue
        }
    } catch {}
}

# Base path (without extension) of the fetch marker files for one workspace.
function Get-GitFetchMarkerBasePath([string]$WorkspacePath) {
    if ([string]::IsNullOrWhiteSpace($WorkspacePath)) { return $null }
    $cacheKey = Get-Sha256Hex $WorkspacePath.ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($cacheKey)) { return $null }
    return Join-Path (Join-Path (Get-StatuslineStateRoot) 'git-fetch') $cacheKey
}

# Seconds since a file was last written, or $null if it does not exist.
function Get-FileAgeSeconds([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path)) { return $null }
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        $item = Get-Item -LiteralPath $Path -ErrorAction Stop
        return [double]([DateTimeOffset]::UtcNow - [DateTimeOffset]$item.LastWriteTimeUtc).TotalSeconds
    } catch {
        return $null
    }
}

# Options for every git call. --no-optional-locks: `git status` does not take
# index.lock, so a refresh never makes your own git commands fail with "index.lock
# exists". core.fsmonitor=false: a repository's own config cannot make a status line
# refresh start an fsmonitor program.
$script:GitSafeArgs = @('--no-optional-locks', '-c', 'core.fsmonitor=false')

# Starts `git fetch` in a hidden process when tracking refs are stale.
# Rendering never waits for it; the next refresh picks up the new refs.
# Marker files: .attempt (last start), .success (last good fetch), .lock (running).
function Start-GitFetchRefreshInBackground([string]$WorkspacePath) {
    if ($script:GitFetchRefreshSeconds -le 0) { return }
    $markerBasePath = Get-GitFetchMarkerBasePath $WorkspacePath
    if ([string]::IsNullOrWhiteSpace($markerBasePath)) { return }

    # Make sure the marker directory exists.
    $markerDirectory = Split-Path -Parent $markerBasePath
    try {
        if (-not (Test-Path -LiteralPath $markerDirectory)) {
            New-Item -ItemType Directory -Path $markerDirectory -Force | Out-Null
        }
    } catch {
        return
    }

    $attemptPath = "$markerBasePath.attempt"
    $successPath = "$markerBasePath.success"
    $lockPath = "$markerBasePath.lock"

    # A fetch is already running; a lock older than the timeout is treated as stale.
    $lockAgeSeconds = Get-FileAgeSeconds $lockPath
    if ($null -ne $lockAgeSeconds -and $lockAgeSeconds -lt $script:GitFetchLockTimeoutSeconds) { return }
    if ($null -ne $lockAgeSeconds) {
        try { Remove-Item -LiteralPath $lockPath -Force -ErrorAction Stop } catch {}
    }

    # Throttle: skip if a fetch was attempted or succeeded within the refresh interval.
    $attemptAgeSeconds = Get-FileAgeSeconds $attemptPath
    $successAgeSeconds = Get-FileAgeSeconds $successPath
    $attemptIsFresh = ($null -ne $attemptAgeSeconds -and $attemptAgeSeconds -lt $script:GitFetchRefreshSeconds)
    $successIsFresh = ($null -ne $successAgeSeconds -and $successAgeSeconds -lt $script:GitFetchRefreshSeconds)
    if ($attemptIsFresh -or $successIsFresh) { return }

    $timestamp = [DateTimeOffset]::UtcNow.ToString('o')
    try {
        Set-Content -Path $attemptPath -Value $timestamp -Encoding ascii
        Set-Content -Path $lockPath -Value $timestamp -Encoding ascii
    } catch {
        return
    }

    # A hidden PowerShell runs the fetch, touches .success on success, and always removes
    # .lock. Paths go in as single-quoted PowerShell literals inside an -EncodedCommand,
    # so no shell ever re-parses them (no cmd.exe, no %VAR% expansion, no quoting tricks).
    # Hooks are switched off for the fetch (a reference-transaction hook would otherwise
    # run on every background refresh), and git may not prompt for credentials.
    $quote = { param([string]$Text) "'" + $Text.Replace("'", "''") + "'" }
    $noHooks = Join-Path (Get-StatuslineStateRoot) 'no-hooks'   # never created: git finds no hooks there
    $fetchScript = @(
        '$env:GIT_TERMINAL_PROMPT = ''0''; $env:GCM_INTERACTIVE = ''never'''
        "try { & git -C $(& $quote $WorkspacePath) $($script:GitSafeArgs -join ' ') -c $(& $quote "core.hooksPath=$noHooks") fetch --quiet --no-tags --prune *> `$null"
        "  if (`$LASTEXITCODE -eq 0) { Set-Content -LiteralPath $(& $quote $successPath) -Value ([DateTimeOffset]::UtcNow.ToString('o')) -Encoding ascii } }"
        "finally { Remove-Item -LiteralPath $(& $quote $lockPath) -Force -ErrorAction SilentlyContinue }"
    ) -join "`n"
    $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($fetchScript))
    $pwshPath = (Get-Process -Id $PID).Path
    if (-not $pwshPath) { $pwshPath = 'pwsh' }

    try {
        Start-Process -FilePath $pwshPath -ArgumentList @('-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded) -WindowStyle Hidden | Out-Null
    } catch {
        try { Remove-Item -LiteralPath $lockPath -Force -ErrorAction Stop } catch {}
    }
}

# ---------------------------------------------------------------------------
# Payload access and formatting helpers
# ---------------------------------------------------------------------------

# Reads a dotted path ('cost.total_cost_usd') from hashtables or objects; $null if missing.
# The leading comma keeps arrays from being unrolled on return.
function Get-Field($Object, [string]$Path) {
    $current = $Object
    foreach ($part in $Path.Split('.')) {
        if ($null -eq $current) { return $null }
        if ($current -is [System.Collections.IDictionary]) {
            if (-not $current.Contains($part)) { return $null }
            $current = $current[$part]
            continue
        }
        $property = $current.PSObject.Properties[$part]
        if ($null -eq $property) { return $null }
        $current = $property.Value
    }
    return ,$current
}

# Culture-invariant number parsing; $null for missing, boolean, NaN or infinite values.
function Get-Number($Value) {
    if ($null -eq $Value -or $Value -is [bool]) { return $null }
    $number = 0.0
    $parsed = [double]::TryParse(
        [string]$Value,
        [System.Globalization.NumberStyles]::Float,
        [System.Globalization.CultureInfo]::InvariantCulture,
        [ref]$number
    )
    if (-not $parsed -or [double]::IsNaN($number) -or [double]::IsInfinity($number)) { return $null }
    return $number
}

# Strips control characters (including stray ANSI escapes) and collapses whitespace.
function Get-SafeText($Value) {
    if ($null -eq $Value) { return $null }
    $text = [string]$Value
    $text = [regex]::Replace($text, '[\x00-\x1F\x7F-\x9F]', ' ')   # \x9B also starts a terminal command
    $text = [regex]::Replace($text, '\s+', ' ').Trim()
    if ([string]::IsNullOrWhiteSpace($text)) { return $null }
    return $text
}

# 950, 4.5K, 2.6M. The limits allow for rounding: 999,960 is "1M", not "1000K".
function Format-CompactNumber($Value) {
    $number = Get-Number $Value
    if ($null -eq $number) { return $null }
    if ($number -ge 999950) {
        return ([math]::Round($number / 1000000, 1, [MidpointRounding]::AwayFromZero)).ToString('0.#', [cultureinfo]::InvariantCulture) + 'M'
    }
    if ($number -ge 999.5) {
        return ([math]::Round($number / 1000, 1, [MidpointRounding]::AwayFromZero)).ToString('0.#', [cultureinfo]::InvariantCulture) + 'K'
    }
    return ([math]::Round($number, 0, [MidpointRounding]::AwayFromZero)).ToString('0', [cultureinfo]::InvariantCulture)
}

# Token count color: plain < 10K, bright yellow 10K+, yellow 100K+, bright red 1M+, red 10M+.
function Get-TokenColor($Value) {
    $number = Get-Number $Value
    if ($null -eq $number) { return $script:Reset }
    if ($number -ge 10000000) { return $script:Red }
    if ($number -ge 1000000) { return $script:BrightRed }
    if ($number -ge 100000) { return $script:Yellow }
    if ($number -ge 10000) { return $script:BrightYellow }
    return $script:Reset
}

# "<dim label> <compact number>", e.g. "o 18.8K". The number is colored by size
# (Get-TokenColor), or light grey with -Plain (cache values, which are not a warning sign).
function Format-TokenValue([string]$Label, $Value, [switch]$Plain) {
    $formatted = Format-CompactNumber $Value
    if ($null -eq $formatted) { return $null }
    $color = if ($Plain) { $script:Grey } else { Get-TokenColor $Value }
    return "$($script:Dim)$Label$($script:Reset) $color$formatted$($script:Reset)"
}

# Percentage color: green < 75, yellow 75+, red 90+.
function Get-PercentColor($Value) {
    $number = Get-Number $Value
    if ($null -eq $number) { return $script:Dim }
    if ($number -ge 90) { return $script:Red }
    if ($number -ge 75) { return $script:Yellow }
    return $script:Green
}

# Whole-number percentage clamped to 0-100, e.g. "24%".
function Format-Percent($Value) {
    $number = Get-Number $Value
    if ($null -eq $number) { return $null }
    $number = [math]::Max(0.0, [math]::Min(100.0, $number))
    return ([math]::Round($number, 0, [MidpointRounding]::AwayFromZero)).ToString('0', [cultureinfo]::InvariantCulture) + '%'
}

# Usage bar: filled cells in the percentage color, the rest dark grey.
function Get-Bar($Value, [int]$Width = 10) {
    $number = Get-Number $Value
    if ($null -eq $number) { return $null }
    $number = [math]::Max(0.0, [math]::Min(100.0, $number))
    $filled = [int][math]::Round($number * $Width / 100, 0, [MidpointRounding]::AwayFromZero)
    $color = Get-PercentColor $number
    return "$color" + ('▉' * $filled) + "$($script:Reset)$($script:Unused)" + ('▉' * ($Width - $filled)) + "$($script:Reset)"
}

# Compact duration, never hidden: "-" (no data), "<1m", "1m", "11m", "1h34m" (rounded down).
function Format-ShortDuration($Milliseconds) {
    $number = Get-Number $Milliseconds
    if ($null -eq $number -or $number -lt 0) { return '-' }
    $minutes = [long][math]::Floor($number / 60000)
    if ($minutes -lt 1) { return '<1m' }
    if ($minutes -lt 60) { return "${minutes}m" }
    return "$([long][math]::Floor($minutes / 60))h$($minutes % 60)m"
}

# Milliseconds as "54m" or "7h 17m"; $null under 30 seconds.
function Format-Duration($Milliseconds) {
    $number = Get-Number $Milliseconds
    if ($null -eq $number -or $number -lt 30000) { return $null }
    $minutes = [long][math]::Round($number / 60000, 0, [MidpointRounding]::AwayFromZero)
    $hours = [math]::Floor($minutes / 60)
    $remainingMinutes = $minutes % 60
    if ($hours -gt 0) { return "${hours}h ${remainingMinutes}m" }
    return "${minutes}m"
}

# Workspace directory: workspace.current_dir, then cwd, then the process location.
function Get-WorkspacePath($Payload) {
    $path = Get-Field $Payload 'workspace.current_dir'
    if ([string]::IsNullOrWhiteSpace([string]$path)) { $path = Get-Field $Payload 'cwd' }
    if ([string]::IsNullOrWhiteSpace([string]$path)) { $path = (Get-Location).Path }
    return Get-SafeText $path
}

# ---------------------------------------------------------------------------
# Auto-compact window (what the context percentage is measured against)
# ---------------------------------------------------------------------------

# Claude Code settings files, parsed, from highest precedence: managed, project local,
# project, user. Missing or unreadable files are skipped. Read once per run.
function Get-SettingsFiles($Payload) {
    if ($script:SettingsFilesResolved) { return ,$script:SettingsFilesCache }
    $projectDir = [string](Get-Field $Payload 'workspace.project_dir')
    if ([string]::IsNullOrWhiteSpace($projectDir)) { $projectDir = Get-WorkspacePath $Payload }
    $paths = @(
        $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'ClaudeCode\managed-settings.json' })
        $(if ($projectDir) { Join-Path $projectDir '.claude\settings.local.json' })
        $(if ($projectDir) { Join-Path $projectDir '.claude\settings.json' })
        (Join-Path $HOME '.claude\settings.json')
    )
    $parsed = [System.Collections.Generic.List[object]]::new()
    foreach ($path in $paths) {
        if (-not $path -or -not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
        try { $settings = Get-Content -Raw -LiteralPath $path | ConvertFrom-Json -AsHashtable } catch { continue }
        if ($settings -is [System.Collections.IDictionary]) { $parsed.Add($settings) }
    }
    $script:SettingsFilesCache = $parsed.ToArray()
    $script:SettingsFilesResolved = $true
    return ,$script:SettingsFilesCache
}

# First value of a dotted settings path ('statusLine.padding') in precedence order, or $null.
function Get-SettingValue([string]$Path) {
    foreach ($settings in (Get-SettingsFiles $script:Payload)) {
        $value = Get-Field $settings $Path
        if ($null -ne $value) { return $value }
    }
    return $null
}

# Parses an auto-compact window value: 400000, "400k", "1M" -> tokens; "auto" -> 'auto'.
function ConvertTo-WindowTokens($Value) {
    if ($null -eq $Value) { return $null }
    $text = ([string]$Value).Trim()
    if ($text -ieq 'auto') { return 'auto' }
    if ($text -match '^(?<n>\d+(?:\.\d+)?)\s*(?<unit>[kKmM]?)$') {
        $number = Get-Number $Matches.n
        switch ($Matches.unit.ToLowerInvariant()) {
            'k' { $number *= 1000 }
            'm' { $number *= 1000000 }
        }
        if ($number -gt 0) { return $number }
    }
    return $null
}

# Configured auto-compact window, in the order Claude Code applies it:
# CLAUDE_CODE_AUTO_COMPACT_WINDOW, then settings files from highest precedence
# (managed, project local, project, user). Within a file, modelSettings.<model id>
# (what /autocompact saves) beats a top-level autoCompactWindow.
# Returns tokens, 'auto', or $null when nothing is set. The one-launch
# `claude --autocompact` flag is not visible to the status line.
function Get-ConfiguredCompactWindow($Payload) {
    $fromEnv = ConvertTo-WindowTokens $env:CLAUDE_CODE_AUTO_COMPACT_WINDOW
    if ($fromEnv) { return $fromEnv }

    $modelId = [string](Get-Field $Payload 'model.id')
    foreach ($settings in (Get-SettingsFiles $Payload)) {
        $perModel = $null
        $modelSettings = $settings['modelSettings']
        if ($modelId -and $modelSettings -is [System.Collections.IDictionary] -and $modelSettings[$modelId] -is [System.Collections.IDictionary]) {
            $perModel = ConvertTo-WindowTokens $modelSettings[$modelId]['autoCompactWindow']
        }
        if ($perModel) { return $perModel }
        $topLevel = ConvertTo-WindowTokens $settings['autoCompactWindow']
        if ($topLevel) { return $topLevel }
    }
    return $null
}

# Effective auto-compact window in tokens, or $null when it is the full context window.
# Uses the configured value when set; otherwise (no setting, or 'auto') infers it from
# the payload, since used_percentage is total_input_tokens as a percentage of the
# auto-compact window. The inferred value is snapped to 50K (used_percentage is a
# whole number) and only trusted from 5% up, where that rounding error is small.
function Get-CompactWindow($Payload, $ContextSize) {
    $size = Get-Number $ContextSize
    $window = Get-ConfiguredCompactWindow $Payload
    if ($window -eq 'auto' -or $null -eq $window) {
        $window = $null
        $total = Get-Number (Get-Field $Payload 'context_window.total_input_tokens')
        $pct = Get-Number (Get-Field $Payload 'context_window.used_percentage')
        if ($total -gt 0 -and $pct -ge 5) {
            $window = [math]::Round($total * 100 / $pct / 50000, 0, [MidpointRounding]::AwayFromZero) * 50000
        }
    }
    if ($null -eq $window -or $window -le 0) { return $null }
    if ($size -gt 0) {
        $window = [math]::Min($window, $size)          # capped at the model's window
        if ($window -ge $size * 0.95) { return $null } # effectively the full window
    }
    return $window
}

# ---------------------------------------------------------------------------
# Segments: context bar, tokens, time, plan, cost
# ---------------------------------------------------------------------------

# Context bar: 20 cells, "▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉▉ 42% of 400K (1M)":
#   [light grey overhead] [usage: green/yellow/red] [dark grey empty] [dark red auto-compact buffer]
# The light grey cells at the start are the fixed overhead (system prompt, tools, MCP, skills).
# The bar and percentage are Claude Code's own used_percentage, which is measured
# against the auto-compact window (400K), so that window is the light grey size label and
# the model's full window follows in dark grey. Without a smaller window, only the
# model window is shown. Empty cells inside the auto-compact buffer at the end of
# the window are dark red: compaction triggers where that red zone starts.
function Get-ContextBar($Payload) {
    $percentage = Get-Field $Payload 'context_window.used_percentage'
    $displayPercentage = Format-Percent $percentage
    if ($null -eq $displayPercentage) { return $null }

    # Window the percentage refers to, and the size label.
    $rawSize = Get-Number (Get-Field $Payload 'context_window.context_window_size')
    $compactWindow = if ($rawSize) { Get-CompactWindow $Payload $rawSize } else { $null }
    $window = if ($compactWindow) { $compactWindow } else { $rawSize }
    $sizeLabel = ''
    if ($window) {
        $sizeLabel = " $($script:Grey)of $(Format-CompactNumber $window)$($script:Reset)"
        if ($compactWindow) { $sizeLabel += " $($script:Dim)($(Format-CompactNumber $rawSize))$($script:Reset)" }
    }

    # Bar: filled cells in the percentage color; empty cells dark grey, or dark red
    # inside the auto-compact buffer.
    $width = 20
    $used = [math]::Max(0.0, [math]::Min(100.0, (Get-Number $percentage)))
    $filled = [int][math]::Round($used * $width / 100, 0, [MidpointRounding]::AwayFromZero)
    $bufferCells = 0
    if ($window -gt 0 -and $script:AutoCompactBufferTokens -gt 0) {
        $bufferCells = [int][math]::Round($script:AutoCompactBufferTokens / $window * $width, 0, [MidpointRounding]::AwayFromZero)
        $bufferCells = [math]::Max(1, [math]::Min($width, $bufferCells))
    }
    # Fixed overhead (system prompt, tools, MCP tools and instructions, skills) as light grey
    # cells at the start of the filled part. Estimated as the prompt size of the
    # session's first API call, which holds little else (see Get-TranscriptTokenTotals).
    $overheadCells = 0
    $baseline = $null
    try {
        $mainTotals = Get-TranscriptTokenTotals ([string](Get-Field $Payload 'transcript_path'))
        if ($mainTotals) { $baseline = Get-Number $mainTotals.Baseline }
    } catch { $baseline = $null }
    if ($baseline -gt 0 -and $window -gt 0) {
        $overheadCells = [int][math]::Round($baseline / $window * $width, 0, [MidpointRounding]::AwayFromZero)
        $overheadCells = [math]::Min($filled, $overheadCells)
    }

    $char = [string][char]0x2589
    $emptyCount = $width - $filled
    $redEmpty = [math]::Min($emptyCount, $bufferCells)
    $fillColor = Get-PercentColor $used
    $bar = "$($script:Overhead)$($char * $overheadCells)$($script:Reset)$fillColor$($char * ($filled - $overheadCells))$($script:Reset)" +
        "$($script:Unused)$($char * ($emptyCount - $redEmpty))$($script:Reset)" +
        "$($script:CompactZone)$($char * $redEmpty)$($script:Reset)"

    return "$bar $displayPercentage$sizeLabel"
}

# Latest API call: "i 2 o 1.5K cache w 2.3K cache r 101.6K" (zero values hidden).
# While a response is still streaming, output_tokens can briefly be a partial count.
function Get-LastCallTokens($Payload) {
    $usage = Get-Field $Payload 'context_window.current_usage'
    if ($null -eq $usage) { return $null }
    $parts = [System.Collections.Generic.List[string]]::new()
    foreach ($field in @(
        @{ Name = 'i'; Key = 'input_tokens' },
        @{ Name = 'o'; Key = 'output_tokens' },
        @{ Name = 'cache w'; Key = 'cache_creation_input_tokens' },
        @{ Name = 'cache r'; Key = 'cache_read_input_tokens' }
    )) {
        $value = Get-Field $usage $field.Key
        if ((Get-Number $value) -gt 0) {
            $parts.Add((Format-TokenValue $field.Name $value))
        }
    }
    if ($parts.Count -eq 0) { return $null }
    return $parts -join ' '
}

# API token usage summed from one transcript JSONL file.
# The file is read incrementally: a state file remembers the byte offset and
# running totals, so each refresh only parses lines appended since the last one.
# One API response is written as several lines (one per content block) that share
# message.id and carry the same usage, so it is counted once.
# Returns Input, Output, CacheWrite, CacheRead and Baseline (first call's prompt size).
function Get-TranscriptTokenTotals([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path)) { return $null }
    # Both the context bar and the token totals ask for the main transcript; read it once per run.
    if ($script:TranscriptTotalsCache.ContainsKey($Path)) { return $script:TranscriptTotalsCache[$Path] }
    $result = Read-TranscriptTokenTotals $Path
    $script:TranscriptTotalsCache[$Path] = $result
    return $result
}

# Does the work for Get-TranscriptTokenTotals (uncached).
function Read-TranscriptTokenTotals([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }

    $stateDirectory = Join-Path (Get-StatuslineStateRoot) 'session-tokens'
    $statePath = Join-Path $stateDirectory ((Get-Sha256Hex $Path.ToLowerInvariant()) + '.json')
    $length = (Get-Item -LiteralPath $Path).Length

    # Load saved state; start over if it is missing, corrupt, or the file shrank (rewritten).
    $state = $null
    if (Test-Path -LiteralPath $statePath) {
        try { $state = [System.IO.File]::ReadAllText($statePath) | ConvertFrom-Json -AsHashtable } catch { $state = $null }
    }
    # Version 3: Baseline is recorded only for the first counted call; older
    # state files (including ones with a wrong Baseline) are rebuilt once.
    if ($null -eq $state -or $state.Version -ne 3 -or $null -eq $state.Offset -or [long]$state.Offset -gt $length) {
        $state = @{ Version = 3; Offset = 0; RecentIds = @(); Input = 0; Output = 0; CacheWrite = 0; CacheRead = 0; Baseline = $null }
    }
    if ([long]$state.Offset -ge $length) { return $state }

    # Recently counted message ids, kept across refreshes so a response split over
    # two reads is still counted once.
    $recentIds = [System.Collections.Generic.List[string]]::new()
    foreach ($id in @($state.RecentIds)) { if ($id) { $recentIds.Add([string]$id) } }

    # Read only the bytes appended since the saved offset, at most $chunkLimit per
    # refresh, so the first look at a very large transcript cannot use much memory or
    # time; the rest is read on the next refreshes. FileShare.ReadWrite lets Claude Code
    # keep writing to the file meanwhile.
    $chunkLimit = 32MB
    $stream = [System.IO.FileStream]::new($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try {
        [void]$stream.Seek([long]$state.Offset, [System.IO.SeekOrigin]::Begin)
        $buffer = [byte[]]::new([math]::Min($chunkLimit, $length - [long]$state.Offset))
        $read = 0
        while ($read -lt $buffer.Length) {
            $n = $stream.Read($buffer, $read, $buffer.Length - $read)
            if ($n -le 0) { break }
            $read += $n
        }
    } finally {
        $stream.Dispose()
    }

    # Only complete lines: a line still being written is picked up next refresh.
    if ($read -le 0) { return $state }
    $lastNewline = [Array]::LastIndexOf($buffer, [byte]10, $read - 1)
    if ($lastNewline -lt 0) {
        # A whole chunk without a line break is one huge line (no usage line is that
        # big): skip it, or it would be re-read on every refresh forever.
        if ($read -lt $chunkLimit) { return $state }
        $lastNewline = $read - 1
        $buffer[$lastNewline] = [byte]10
    }
    $text = [System.Text.Encoding]::UTF8.GetString($buffer, 0, $lastNewline + 1)

    foreach ($line in $text.Split("`n")) {
        # Cheap substring filter before the comparatively slow JSON parse.
        if ($line.IndexOf('"usage"') -lt 0 -or $line.IndexOf('"assistant"') -lt 0) { continue }
        $entry = $null
        try { $entry = ConvertFrom-Json -InputObject $line -AsHashtable -ErrorAction Stop } catch { continue }
        if ($entry -isnot [System.Collections.IDictionary]) { continue }
        if ($entry['type'] -ne 'assistant') { continue }
        $message = $entry['message']
        if ($message -isnot [System.Collections.IDictionary]) { continue }
        $usage = $message['usage']
        if ($usage -isnot [System.Collections.IDictionary]) { continue }

        # Count each API response once (see the comment above the function).
        $id = [string]$message['id']
        if ($id) {
            if ($recentIds.Contains($id)) { continue }
            $recentIds.Add($id)
            if ($recentIds.Count -gt 50) { $recentIds.RemoveAt(0) }
        }

        # Baseline: prompt size (input + cache write + cache read) of the first API call.
        # It holds the system prompt, tools, MCP tools and instructions, skills, and
        # only the first message, so it approximates the fixed context overhead.
        if ($null -eq $state.Baseline -and ([long]$state.Input + [long]$state.Output + [long]$state.CacheWrite + [long]$state.CacheRead) -eq 0) {
            $state.Baseline = [long](Get-Number $usage['input_tokens']) + [long](Get-Number $usage['cache_creation_input_tokens']) + [long](Get-Number $usage['cache_read_input_tokens'])
        }

        foreach ($pair in @(
            @('Input', 'input_tokens'),
            @('Output', 'output_tokens'),
            @('CacheWrite', 'cache_creation_input_tokens'),
            @('CacheRead', 'cache_read_input_tokens')
        )) {
            $value = Get-Number $usage[$pair[1]]
            if ($null -ne $value) { $state[$pair[0]] = [long]$state[$pair[0]] + [long]$value }
        }
    }

    # Save the new offset and totals; a failed save only means more re-reading next time.
    $state.Offset = [long]$state.Offset + $lastNewline + 1
    $state.RecentIds = $recentIds.ToArray()
    try { Write-FileAtomic $statePath ($state | ConvertTo-Json -Compress) } catch {}
    return $state
}

# Cumulative API token usage for the session: the main transcript plus every subagent
# transcript (<session>/subagents/agent-*.jsonl next to it), whatever model they ran on.
# Claude Code's context_window.total_input_tokens / total_output_tokens hold the
# last call's prompt size and output, not session totals, so they are not used.
# Not included: background helper calls that Claude Code does not write to any
# transcript (such as session title generation).
function Get-SessionTokenTotals($Payload) {
    $path = [string](Get-Field $Payload 'transcript_path')
    if ([string]::IsNullOrWhiteSpace($path)) { return $null }
    $main = Get-TranscriptTokenTotals $path
    if ($null -eq $main) { return $null }

    $totals = @{ Input = [long]$main.Input; Output = [long]$main.Output; CacheWrite = [long]$main.CacheWrite; CacheRead = [long]$main.CacheRead }
    $subagentDirectory = Join-Path ([System.IO.Path]::ChangeExtension($path, $null)) 'subagents'
    if (Test-Path -LiteralPath $subagentDirectory -PathType Container) {
        foreach ($file in Get-ChildItem -LiteralPath $subagentDirectory -Filter 'agent-*.jsonl' -File) {
            $sub = $null
            try { $sub = Get-TranscriptTokenTotals $file.FullName } catch { $sub = $null }
            if ($null -eq $sub) { continue }
            foreach ($key in @('Input', 'Output', 'CacheWrite', 'CacheRead')) { $totals[$key] += [long]$sub[$key] }
        }
    }
    return $totals
}

# Session totals: "session i 88 o 18.8K cache w 177.4K cache r 2.6M" (cache parts only when > 0).
function Get-TokenSummary($Payload) {
    $totals = $null
    try { $totals = Get-SessionTokenTotals $Payload } catch { $totals = $null }
    if ($null -eq $totals) { return $null }
    if (([long]$totals.Input + [long]$totals.Output + [long]$totals.CacheWrite + [long]$totals.CacheRead) -eq 0) { return $null }
    $parts = [System.Collections.Generic.List[string]]::new()
    $parts.Add((Format-TokenValue 'i' $totals.Input))
    $parts.Add((Format-TokenValue 'o' $totals.Output))
    if ([long]$totals.CacheWrite -gt 0) { $parts.Add((Format-TokenValue 'cache w' $totals.CacheWrite -Plain)) }
    if ([long]$totals.CacheRead -gt 0) { $parts.Add((Format-TokenValue 'cache r' $totals.CacheRead -Plain)) }
    return "$($script:Grey)session$($script:Reset) $($parts -join ' ')"
}

# Time spent: "API 2m S 7h 17m" (API wait time and wall-clock session time, S = session).
# API time is always shown when a payload exists ("-" when the field is missing);
# session time from 30 seconds. 'require-both' hides the segment unless both have data.
function Get-DurationSegment($Payload) {
    if ($null -eq $Payload) { return $null }
    $api = Format-ShortDuration (Get-Field $Payload 'cost.total_api_duration_ms')
    $session = Format-Duration (Get-Field $Payload 'cost.total_duration_ms')
    if ($script:DurationFallbackMode -eq 'require-both' -and ($api -eq '-' -or -not $session)) { return $null }
    $parts = [System.Collections.Generic.List[string]]::new()
    $parts.Add("$($script:Dim)API$($script:Reset) $($script:Cyan)$api$($script:Reset)")
    if ($session) { $parts.Add("$($script:Dim)S$($script:Reset) $session") }
    return $parts -join ' '
}

# Subscription plan ("Pro", "Max") from Claude Code's local credentials file.
# Only subscriptionType is read; no token or secret leaves this function.
# Read once per session: the result (possibly empty) is saved in
# %LOCALAPPDATA%\claude-status-line\plan\<hash of session id>.txt, and later refreshes
# of the same session read that file instead of the credentials file. Without a
# session id it is read on every refresh. Also cached per run, since Build-StatusLine
# may render the line several times while fitting it.
function Get-PlanName($Payload) {
    if ($script:PlanNameResolved) { return $script:PlanNameCache }
    $script:PlanNameResolved = $true

    $sessionKey = [string](Get-Field $Payload 'session_id')
    if ([string]::IsNullOrWhiteSpace($sessionKey)) { $sessionKey = [string](Get-Field $Payload 'transcript_path') }
    if ([string]::IsNullOrWhiteSpace($sessionKey)) {
        $script:PlanNameCache = Find-PlanName
        return $script:PlanNameCache
    }

    $planDirectory = Join-Path (Get-StatuslineStateRoot) 'plan'
    $planPath = Join-Path $planDirectory ((Get-Sha256Hex $sessionKey.ToLowerInvariant()) + '.txt')
    if (Test-Path -LiteralPath $planPath -PathType Leaf) {
        try {
            $saved = Get-SafeText (Get-Content -Raw -LiteralPath $planPath)
            $script:PlanNameCache = if ($saved) { $saved } else { $null }
            return $script:PlanNameCache
        } catch {}
    }

    # First refresh of this session: read the credentials file and save the result.
    $script:PlanNameCache = Find-PlanName
    # Saved files older than 30 days are removed by Remove-OldStateFiles.
    try { Write-FileAtomic $planPath ([string]$script:PlanNameCache) } catch {}
    return $script:PlanNameCache
}

# Does the work for Get-PlanName (uncached).
function Find-PlanName {
    try {
        $path = Join-Path $HOME '.claude/.credentials.json'
        if (-not (Test-Path -LiteralPath $path)) { return $null }
        $type = (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json).claudeAiOauth.subscriptionType
        if (-not $type) { return $null }
        # Sanitized like any other displayed text, and capped, since it is printed as is.
        $name = Get-SafeText ([cultureinfo]::InvariantCulture.TextInfo.ToTitleCase([string]$type))
        if ($name -and $name.Length -gt 20) { $name = $name.Substring(0, 20) }
        return $name
    } catch { return $null }
}

# Session cost: "$0.97".
function Get-CostSegment($Payload) {
    $cost = Get-Number (Get-Field $Payload 'cost.total_cost_usd')
    if ($null -eq $cost) { return $null }
    $amount = '$' + $cost.ToString('0.00', [cultureinfo]::InvariantCulture)
    return "$($script:Grey)$amount$($script:Reset)"
}

# ---------------------------------------------------------------------------
# Segment: rate limits and pace calendar
# ---------------------------------------------------------------------------

# Seconds until a rate-limit window resets. Accepts Unix seconds or milliseconds,
# an ISO 8601 string, or a DateTime (ConvertFrom-Json turns ISO strings into one).
function Get-ResetSecondsLeft($ResetsAt) {
    if ($null -eq $ResetsAt) { return $null }
    $resetTime = $null
    if ($ResetsAt -is [datetime]) {
        $resetTime = [DateTimeOffset]$ResetsAt
    } elseif ($ResetsAt -is [DateTimeOffset]) {
        $resetTime = $ResetsAt
    } else {
        $number = Get-Number $ResetsAt
        if ($null -ne $number) {
            # Values this large are milliseconds.
            if ($number -gt 100000000000) { $number = $number / 1000 }
            # Out-of-range values (outside years 0001-9999) mean "unknown", not an error.
            try { $resetTime = [DateTimeOffset]::FromUnixTimeSeconds([long]$number) } catch { return $null }
        } else {
            $parsed = [DateTimeOffset]::MinValue
            $styles = [System.Globalization.DateTimeStyles]::AssumeUniversal
            if ([DateTimeOffset]::TryParse([string]$ResetsAt, [cultureinfo]::InvariantCulture, $styles, [ref]$parsed)) {
                $resetTime = $parsed
            }
        }
    }
    if ($null -eq $resetTime) { return $null }
    return ($resetTime - [DateTimeOffset]::UtcNow).TotalSeconds
}

# Reset countdowns and ahead/behind gaps: 37m, 4h 23m, 6d 20h.
function Format-Countdown([double]$Seconds) {
    if ($Seconds -le 0) { return $null }
    $minutes = [long][math]::Ceiling($Seconds / 60)
    $days = [long][math]::Floor($minutes / 1440)
    $hours = [long][math]::Floor(($minutes % 1440) / 60)
    $mins = $minutes % 60
    if ($days -gt 0) { return "${days}d ${hours}h" }
    if ($hours -gt 0) { return "${hours}h ${mins}m" }
    return "${mins}m"
}

# Approximate whole hours (normal rounding): 1h 29m -> "~1h", 1h 38m -> "~2h",
# 41h -> "~1d 17h"; $null under 30 minutes.
function Format-ApproxHours([double]$Seconds) {
    $hours = [long][math]::Round($Seconds / 3600, 0, [MidpointRounding]::AwayFromZero)
    if ($hours -le 0) { return $null }
    $days = [long][math]::Floor($hours / 24)
    if ($days -gt 0) { return "~${days}d $($hours % 24)h" }
    return "~${hours}h"
}

# Pace calendar, modeled on the Copilot status line's monthly quota calendar.
# The window is drawn as $Width slots (5h: 20 x 15 min, 7d: 42 x 4 hours):
#   [light grey past ▉] [green behind-pace ▉] [◆ now] [red ahead-pace ▉] [dark grey future ▉]
# Behind pace (used% < elapsed time%) is good: green slots extend back into the past.
# Ahead of pace (used% > elapsed time%) is bad: red slots extend into the future.
# The gap is shown as time, e.g. "21m behind": how far usage trails or leads an
# even spend of the allowance over the window. With -GapInHours (7d) it is rounded
# to whole hours, "~2h ahead" or "~1d 17h behind"; under 30 minutes it is "on pace".
# A gap up to $OnPacePoints percentage points, or under $OnPaceSeconds, either way is also "on pace"
# (0: only under half a point).
function Get-PaceMeter($UsedPercentage, [double]$SecondsLeft, [double]$WindowSeconds, [int]$Width, [switch]$GapInHours, [double]$OnPacePoints = 0, [double]$OnPaceSeconds = 0) {
    $used = Get-Number $UsedPercentage
    if ($null -eq $used -or $WindowSeconds -le 0 -or $Width -le 0) { return $null }

    # Where "now" falls in the window, as a slot index plus the fraction of that slot elapsed.
    $elapsedPct = [math]::Max(0.0, [math]::Min(100.0, ($WindowSeconds - $SecondsLeft) / $WindowSeconds * 100.0))
    $elapsedSlots = $elapsedPct / 100.0 * $Width
    $nowIndex = [int][math]::Min($Width - 1, [math]::Floor($elapsedSlots))
    $slotFrac = $elapsedSlots - $nowIndex
    $futureCount = $Width - $nowIndex - 1

    $char = [string][char]0x2589
    $past = $script:PastSlot
    $future = $script:Unused
    $rst = $script:Reset

    # Allowance used up: the marker and all remaining slots are red, and black-on-red "limit reached" replaces the gap.
    if ($used -ge 100) {
        $cal = "$past$($char * $nowIndex)$rst$($script:Red)$($script:NowMarker)$($char * $futureCount)$rst"
        return "$cal $($script:LimitReached)limit reached$rst"
    }

    $diff = $used - $elapsedPct                       # > 0 ahead (too fast), < 0 behind
    $deltaSlots = $Width * [math]::Abs($diff) / 100.0
    $deltaSeconds = $WindowSeconds * [math]::Abs($diff) / 100.0
    $deltaTime = if ($GapInHours) { Format-ApproxHours $deltaSeconds } else { Format-Countdown $deltaSeconds }

    # On pace: within half a point, within the window's tolerance, or a gap too
    # small to show (under a minute, or under 30 minutes with -GapInHours).
    if ([math]::Abs($diff) -lt 0.5 -or [math]::Abs($diff) -le $OnPacePoints -or $deltaSeconds -lt $OnPaceSeconds -or -not $deltaTime) {
        $cal = "$past$($char * $nowIndex)$($script:NowMarker)$rst$future$($char * $futureCount)$rst"
        return "$cal $($script:Grey)on pace$rst"
    }

    # Ahead: the gap first fills the rest of the current slot, then spills into future slots.
    if ($diff -gt 0) {
        $spillover = $deltaSlots - (1.0 - $slotFrac)
        $count = [int][math]::Round($spillover, [MidpointRounding]::AwayFromZero)
        $redSlots = if ($count -gt 0) { [math]::Min($count, $futureCount) } else { 0 }
        $cal = "$past$($char * $nowIndex)$rst$($script:Red)$($script:NowMarker)$($char * $redSlots)$rst$future$($char * ($futureCount - $redSlots))$rst"
        return "$cal $($script:Red)$deltaTime ahead$rst"
    }

    # Behind: the gap first covers the elapsed part of the current slot, then past slots.
    $spillover = $deltaSlots - $slotFrac
    $count = [int][math]::Round($spillover, [MidpointRounding]::AwayFromZero)
    $greenSlots = if ($count -gt 0) { [math]::Min($count, $nowIndex) } else { 0 }
    $cal = "$past$($char * ($nowIndex - $greenSlots))$rst$($script:Green)$($char * $greenSlots)$($script:NowMarker)$rst$future$($char * $futureCount)$rst"
    return "$cal $($script:Green)$deltaTime behind$rst"
}

# Rate limits: "5h <pace> 11m ahead ↻ 4h 1m | 7d <pace> on pace ↻ 6d 5h | spend ▉▉▉ 40% ↻ 10d 0h".
# Windows with Seconds > 0 (5h, 7d) get a pace calendar instead of a usage bar and percentage.
# Per window: PaceSlots (calendar cells), ResetTimeFormat (local reset time), GapInHours
# (round the gap to hours), OnPacePoints / HighUsagePercent / HighUsageOnPacePoints
# (on-pace tolerance, tightened from HighUsagePercent used).
function Get-RateLimitSegment($Payload) {
    $parts = [System.Collections.Generic.List[string]]::new()
    foreach ($window in @(
        # 5h: 20 slots of 15 minutes.
        @{ Path = 'rate_limits.five_hour'; Label = '5h'; Seconds = 18000; PaceSlots = 20; ResetTimeFormat = 'HH:mm'
           OnPaceSeconds = [double]$script:FiveHourOnPaceMinutes * 60; FinalSeconds = [double]$script:FiveHourFinalMinutes * 60; FinalOnPaceSeconds = [double]$script:FiveHourFinalOnPaceMinutes * 60 },
        # 7d: 42 slots of 4 hours.
        @{ Path = 'rate_limits.seven_day'; Label = '7d'; Seconds = 604800; PaceSlots = 42; ResetTimeFormat = 'yyyy-MM-dd HH:mm'; GapInHours = $true
           OnPacePoints = $script:SevenDayOnPacePoints; HighUsagePercent = $script:SevenDayHighUsagePercent; HighUsageOnPacePoints = $script:SevenDayHighUsageOnPacePoints },
        # Spend limit: a usage bar, no calendar.
        @{ Path = 'rate_limits.spend_limit'; Label = 'spend'; Seconds = 0 }
    )) {
        $limit = Get-Field $Payload $window.Path
        $percentage = Get-Field $limit 'used_percentage'
        $formatted = Format-Percent $percentage
        if ($null -eq $formatted) {
            # Around a 5h reset Claude Code can send the weekly limit without the 5h one.
            # Keep the 5h place with an empty calendar, so the block does not vanish.
            # Accounts with no weekly limit (no subscription) show nothing, as before.
            if ($window.Label -eq '5h' -and $null -ne (Get-Field $Payload 'rate_limits.seven_day.used_percentage')) {
                $empty = [string]::new([char]0x2589, $window.PaceSlots)
                $parts.Add("$($script:Grey)5h$($script:Reset) $($script:Unused)$empty$($script:Reset) $($script:Dim)no data yet$($script:Reset)")
            }
            continue
        }
        $color = Get-PercentColor $percentage
        $usage = "$color$formatted$($script:Reset)"
        $text = "$($script:Grey)$($window.Label)$($script:Reset)"
        $secondsLeft = Get-ResetSecondsLeft (Get-Field $limit 'resets_at')

        # 5h and 7d: the pace calendar replaces the percentage. Without a calendar
        # (no reset time yet) the percentage is shown instead. Spend: usage bar + percentage.
        $pace = $null
        if ($window.Seconds -gt 0 -and $null -ne $secondsLeft -and $secondsLeft -gt 0 -and $secondsLeft -le $window.Seconds) {
            # Tighter tolerance at high usage, so running ahead shows while little allowance is left.
            $onPacePoints = [double]$window.OnPacePoints
            if ($window.HighUsagePercent -and (Get-Number $percentage) -ge $window.HighUsagePercent) {
                $onPacePoints = [math]::Min($onPacePoints, [double]$window.HighUsageOnPacePoints)
            }
            # Tighter tolerance close to the reset, so any real gap shows while the window ends.
            $onPaceSeconds = [double]$window.OnPaceSeconds
            if ($window.FinalSeconds -and $secondsLeft -le $window.FinalSeconds) {
                $onPaceSeconds = [math]::Min($onPaceSeconds, [double]$window.FinalOnPaceSeconds)
            }
            $pace = Get-PaceMeter $percentage $secondsLeft $window.Seconds $window.PaceSlots -GapInHours:([bool]$window.GapInHours) -OnPacePoints $onPacePoints -OnPaceSeconds $onPaceSeconds
        }
        if ($pace) { $text += " $pace" }
        elseif ($window.Seconds -gt 0) { $text += " $usage" }
        else { $text += " $(Get-Bar $percentage) $usage" }

        if ($null -ne $secondsLeft -and $secondsLeft -gt 0) {
            # Reset info after the pace calendar and its ahead/behind label.
            $text += " $($script:Dim)$($script:ResetIcon) $(Format-Countdown $secondsLeft)$($script:Reset)"
            # Local reset time, e.g. "15:10" or "2026-12-20 11:09".
            if ($script:ShowResetTime -and $window.ResetTimeFormat) {
                $resetLocal = [DateTimeOffset]::UtcNow.AddSeconds($secondsLeft).ToLocalTime()
                $text += " $($script:Dim)$($resetLocal.ToString($window.ResetTimeFormat, [cultureinfo]::InvariantCulture))$($script:Reset)"
            }
        }
        $parts.Add($text)
    }
    if ($parts.Count -eq 0) { return $null }
    $joined = $parts -join $script:Separator
    if ($script:ShowSectionLabels) { return "$($script:Grey)Usage:$($script:Reset) $joined" }
    return $joined
}

# ---------------------------------------------------------------------------
# Segments: mode, lines changed, git
# ---------------------------------------------------------------------------

# Mode flags: "high fast style X agent Y vim NORMAL" (default style hidden).
function Get-ModeSegment($Payload) {
    $parts = [System.Collections.Generic.List[string]]::new()
    $effort = Get-SafeText (Get-Field $Payload 'effort.level')
    $agent = Get-SafeText (Get-Field $Payload 'agent.name')
    $vim = Get-SafeText (Get-Field $Payload 'vim.mode')
    if ($effort) { $parts.Add($effort) }
    if ((Get-Field $Payload 'fast_mode') -eq $true) { $parts.Add('fast') }
    $style = Get-SafeText (Get-Field $Payload 'output_style.name')
    if ($style -and $style -ne 'default') { $parts.Add("style $style") }
    if ($agent) { $parts.Add("agent $agent") }
    if ($vim) { $parts.Add("vim $vim") }
    if ($parts.Count -eq 0) { return $null }
    return "$($script:Dim)$($parts -join ' ')$($script:Reset)"
}

# Lines changed this session: "+14 -7".
function Get-LinesChanged($Payload) {
    $added = Get-Number (Get-Field $Payload 'cost.total_lines_added')
    $removed = Get-Number (Get-Field $Payload 'cost.total_lines_removed')
    if ($null -eq $added -and $null -eq $removed) { return $null }
    if ($null -eq $added) { $added = 0 }
    if ($null -eq $removed) { $removed = 0 }
    return "$($script:Green)+$([long]$added)$($script:Reset) $($script:BrightRed)-$([long]$removed)$($script:Reset)"
}

# "owner/name": from workspace.repo in the payload, else parsed from a GitHub origin URL.
function Get-RepoName($Payload, [string]$WorkspacePath) {
    # Cached: Build-StatusLine may render the line several times while fitting it.
    if ($script:RepoNameResolved) { return $script:RepoNameCache }
    $script:RepoNameCache = Find-RepoName $Payload $WorkspacePath
    $script:RepoNameResolved = $true
    return $script:RepoNameCache
}

# Does the work for Get-RepoName (uncached).
function Find-RepoName($Payload, [string]$WorkspacePath) {
    $owner = Get-SafeText (Get-Field $Payload 'workspace.repo.owner')
    $name = Get-SafeText (Get-Field $Payload 'workspace.repo.name')
    if ($owner -and $name) { return "$owner/$name" }
    if (-not $WorkspacePath -or -not (Get-Command git -ErrorAction SilentlyContinue)) { return $null }
    $remote = $null
    try { $remote = (& git -C $WorkspacePath @script:GitSafeArgs remote get-url origin 2>$null | Select-Object -First 1) } catch { return $null }
    if ($LASTEXITCODE -ne 0 -or -not $remote) { return $null }
    $remote = [string]$remote
    # Matches https://, ssh:// and scp-style (git@host:owner/name.git) remotes.
    if ($remote -match '^(?:https?://|ssh://)?(?:[^@/]+@)?(?<host>[^/:]+)[:/](?<path>.+?)(?:\.git)?$') {
        $repoPath = $Matches.path.Trim('/')
        if ($Matches.host -match '^(?i:github\.com)$' -and $repoPath -match '^(?<owner>.+)/(?<name>[^/]+)$') {
            return (Get-SafeText "$($Matches.owner)/$($Matches.name)")
        }
    }
    return $null
}

# One `git status --porcelain=v2 --branch` call, parsed into branch, upstream,
# ahead/behind and staged/unstaged/untracked/conflict counts.
function Get-GitSnapshot([string]$WorkspacePath) {
    if (-not $WorkspacePath -or -not (Get-Command git -ErrorAction SilentlyContinue)) { return $null }
    $lines = @()
    try { $lines = @(& git -C $WorkspacePath @script:GitSafeArgs status --porcelain=v2 --branch 2>$null) } catch { return $null }
    if ($LASTEXITCODE -ne 0) { return $null }

    $snapshot = [ordered]@{
        Branch = $null
        Upstream = $null
        Ahead = 0
        Behind = 0
        Staged = 0
        Unstaged = 0
        Untracked = 0
        Conflicts = 0
    }
    foreach ($line in $lines) {
        # Header lines: "# branch.head", "# branch.upstream", "# branch.ab +A -B".
        if ($line -match '^# branch\.head (.+)$') {
            if ($Matches[1] -ne '(detached)') { $snapshot.Branch = Get-SafeText $Matches[1] }
            continue
        }
        if ($line -match '^# branch\.upstream (.+)$') { $snapshot.Upstream = Get-SafeText $Matches[1]; continue }
        if ($line -match '^# branch\.ab \+(\d+) -(\d+)$') {
            $snapshot.Ahead = [int]$Matches[1]
            $snapshot.Behind = [int]$Matches[2]
            continue
        }
        # Entry lines: "?" untracked; "1"/"2"/"u" with an XY status (index, worktree).
        if ($line -match '^\? ') { $snapshot.Untracked++; continue }
        if ($line -match '^(?:1|2|u) \S+ (?<xy>\S+)') {
            $xy = $Matches.xy
            if ($xy -match 'U|AA|DD') { $snapshot.Conflicts++ }
            else {
                if ($xy[0] -ne '.') { $snapshot.Staged++ }
                if ($xy[1] -ne '.') { $snapshot.Unstaged++ }
            }
        }
    }
    return [pscustomobject]$snapshot
}

# Sync state against upstream: "● synced", "○ ahead 2", "○ diverged 1/3", "○ no upstream"...
function Get-GitSync($Snapshot) {
    if ($null -eq $Snapshot) { return $null }
    $dirty = ($Snapshot.Staged + $Snapshot.Unstaged + $Snapshot.Untracked + $Snapshot.Conflicts) -gt 0
    if (-not $Snapshot.Upstream) {
        $state = 'no upstream'
    } elseif ($Snapshot.Ahead -gt 0 -and $Snapshot.Behind -gt 0) {
        $state = "diverged $($Snapshot.Ahead)/$($Snapshot.Behind)"
    } elseif ($Snapshot.Ahead -gt 0) {
        $state = "ahead $($Snapshot.Ahead)"
    } elseif ($Snapshot.Behind -gt 0) {
        $state = "behind $($Snapshot.Behind)"
    } elseif ($dirty) {
        $state = 'synced dirty'
    } else {
        $state = 'synced'
    }
    $indicator = if ($state -eq 'synced') { "$($script:Green)●$($script:Reset)" } else { "$($script:Dim)○$($script:Reset)" }
    return "$indicator $state"
}

# Branch and working-tree counts: "main +1 staged ~2 unstaged ?3 untracked".
function Get-GitDetail($Snapshot) {
    if ($null -eq $Snapshot) { return $null }
    $parts = [System.Collections.Generic.List[string]]::new()
    if ($Snapshot.Branch) { $parts.Add((Limit-NamedSegmentText 'git_detail' $Snapshot.Branch)) }
    if ($Snapshot.Conflicts -gt 0) { $parts.Add("!$($Snapshot.Conflicts) conflicts") }
    if ($Snapshot.Staged -gt 0) { $parts.Add("+$($Snapshot.Staged) staged") }
    if ($Snapshot.Unstaged -gt 0) { $parts.Add("~$($Snapshot.Unstaged) unstaged") }
    if ($Snapshot.Untracked -gt 0) { $parts.Add("?$($Snapshot.Untracked) untracked") }
    if ($parts.Count -eq 0) { return $null }
    return $parts -join ' '
}

# ---------------------------------------------------------------------------
# Line assembly
# ---------------------------------------------------------------------------

# Maps a layout segment name to its rendered text, or $null when there is nothing to show.
function Resolve-Segment([string]$Name, $Payload, $GitSnapshot, [string]$WorkspacePath) {
    switch ($Name) {
        'model' {
            # "<plan> <model>", plan in light grey, model in cyan.
            $model = Get-SafeText (Get-Field $Payload 'model.display_name')
            if (-not $model) { $model = Get-SafeText (Get-Field $Payload 'model.id') }
            if ($model) {
                $plan = if ($script:ShowPlanName) { Get-PlanName $Payload } else { $null }
                $prefix = ''
                if ($plan) { $prefix = "$($script:Grey)$plan$($script:Reset) " }
                return "$prefix$($script:Cyan)$model$($script:Reset)"
            }
        }
        'context_bar' { return Get-ContextBar $Payload }
        'last_call_tokens' { return Get-LastCallTokens $Payload }
        'tokens' { return Get-TokenSummary $Payload }
        'duration' { return Get-DurationSegment $Payload }
        'path' { return "$($script:Grey)$(Limit-NamedSegmentText 'path' $WorkspacePath)$($script:Reset)" }
        'session_name' {
            $sessionName = Get-SafeText (Get-Field $Payload 'session_name')
            if ($sessionName) { return "$($script:Dim)$(Limit-NamedSegmentText 'session_name' $sessionName)$($script:Reset)" }
        }
        'lines_changed' { return Get-LinesChanged $Payload }
        'repo_name' {
            $repo = Get-RepoName $Payload $WorkspacePath
            if ($repo) { return Limit-NamedSegmentText 'repo_name' $repo }
        }
        'git_sync' { return Get-GitSync $GitSnapshot }
        'git_detail' { return Get-GitDetail $GitSnapshot }
        'cost' { return Get-CostSegment $Payload }
        'rate_limits' { return Get-RateLimitSegment $Payload }
        'mode' { return Get-ModeSegment $Payload }
        'statusline_version' { return "$($script:Dim)s.l. v$($script:StatuslineVersion)$($script:Reset)" }
        'version' {
            $version = Get-SafeText (Get-Field $Payload 'version')
            if ($version) { return "$($script:Dim)v$version$($script:Reset)" }
        }
        'added_dirs' {
            # "+2 dirs" for extra directories added with /add-dir.
            $rawDirs = Get-Field $Payload 'workspace.added_dirs'
            $dirs = @(foreach ($dir in @($rawDirs)) { if (-not [string]::IsNullOrWhiteSpace([string]$dir)) { $dir } })
            if ($dirs.Count -gt 0) {
                $noun = if ($dirs.Count -eq 1) { 'dir' } else { 'dirs' }
                return "$($script:Dim)+$($dirs.Count) $noun$($script:Reset)"
            }
        }
    }
    return $null
}

# Joins segments with " | ", except model, mode and context bar, which are joined
# with a plain space so they read as one unit ("Pro Opus 5.5 medium ▉▉▉ 26%").
function Join-StatusSegments([string[]]$Segments, [string[]]$Names) {
    $result = [System.Text.StringBuilder]::new()
    for ($index = 0; $index -lt $Segments.Count; $index++) {
        if ($index -gt 0) {
            $separator = $script:Separator
            if (($Names[$index - 1] -eq 'model' -and $Names[$index] -in @('mode', 'context_bar')) -or ($Names[$index - 1] -eq 'mode' -and $Names[$index] -eq 'context_bar')) {
                $separator = ' '
            }
            [void]$result.Append($separator)
        }
        [void]$result.Append($Segments[$index])
    }
    return $result.ToString()
}

# Resolves the segments of one line (a failing segment is skipped, never fatal) and
# adds the optional section labels. Returns parallel arrays of names and texts.
function Resolve-LineSegments([object[]]$Layout, $Payload, $GitSnapshot, [string]$WorkspacePath) {
    $segments = [System.Collections.Generic.List[string]]::new()
    $names = [System.Collections.Generic.List[string]]::new()
    $tokenLabelAdded = $false
    foreach ($name in $Layout) {
        $value = $null
        try { $value = Resolve-Segment $name $Payload $GitSnapshot $WorkspacePath } catch { $value = $null }
        if ([string]::IsNullOrWhiteSpace([string]$value)) { continue }
        # "Tokens:" goes before the first token segment only.
        if ($name -in @('last_call_tokens', 'tokens') -and -not $tokenLabelAdded) {
            if ($script:ShowSectionLabels) { $value = "$($script:Grey)Tokens:$($script:Reset) $value" }
            $tokenLabelAdded = $true
        } elseif ($name -eq 'duration' -and $script:ShowSectionLabels) {
            $value = "$($script:Grey)Time:$($script:Reset) $value"
        }
        $segments.Add([string]$value)
        $names.Add([string]$name)
    }
    return @{ Names = $names.ToArray(); Segments = $segments.ToArray() }
}

# Renders one line and fits it to the available width:
#   1. Shortenable names (path, session name, repo name, branch) start at 40% of the width.
#   2. While the line is too long, the longest of them on this line is shortened by the
#      overflow, but not below $SegmentMinLength, and the line is rendered again.
#   3. If it still does not fit (fixed-width content such as bars), it is cut with "…".
# Without a known width, only step 1 applies (with $SegmentFallbackMaxLength).
function Build-StatusLine([object[]]$Layout, $Payload, $GitSnapshot, [string]$WorkspacePath) {
    $available = Get-AvailableWidth
    for ($attempt = 0; $attempt -lt 10; $attempt++) {
        $script:SegmentShownLength = @{}
        $resolved = Resolve-LineSegments $Layout $Payload $GitSnapshot $WorkspacePath
        $line = Join-StatusSegments $resolved.Segments $resolved.Names
        if ($null -eq $available) { return $line }
        $overflow = (Get-VisibleLength $line) - $available
        if ($overflow -le 0) { return $line }

        # Pick the longest shortenable name on this line that can still give up characters.
        $candidate = $null
        $candidateLength = 0
        foreach ($name in $resolved.Names) {
            if (-not $script:SegmentShownLength.ContainsKey($name)) { continue }
            $length = $script:SegmentShownLength[$name]
            if ($length -gt $script:SegmentMinLength -and $length -gt $candidateLength) {
                $candidate = $name
                $candidateLength = $length
            }
        }
        if ($null -eq $candidate) { break }
        $script:SegmentLimits[$candidate] = [math]::Max($script:SegmentMinLength, $candidateLength - $overflow)
    }
    return Limit-AnsiText $line $available
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

# Read and parse the payload; on bad or missing input, render what is possible without it.
$payload = $null
try {
    if ([Console]::IsInputRedirected) {
        $json = [Console]::In.ReadToEnd()
        Write-StdinLog $json
        if (-not [string]::IsNullOrWhiteSpace($json)) {
            $payload = ConvertFrom-Json -InputObject $json -AsHashtable -ErrorAction Stop
        }
    }
} catch {
    $payload = $null
}
$script:Payload = $payload   # for settings lookups that have no payload parameter

# Run git only if a git segment is in the layout; refresh remote refs in the background.
$workspacePath = Get-WorkspacePath $payload
$layoutNames = @($Line1Layout + $Line2Layout + $Line3Layout + $Line4Layout + $Line5Layout)
$gitSnapshot = $null
if ($layoutNames | Where-Object { $_ -in @('repo_name', 'git_sync', 'git_detail') } | Select-Object -First 1) {
    try { $gitSnapshot = Get-GitSnapshot $workspacePath } catch { $gitSnapshot = $null }
    if ($gitSnapshot -and $gitSnapshot.Upstream) {
        try { Start-GitFetchRefreshInBackground $workspacePath } catch {}
    }
}

# Print each non-empty line. A line that fails to render is left out, so one bad
# value can never blank the whole status line.
foreach ($layout in @($Line1Layout, $Line2Layout, $Line3Layout, $Line4Layout, $Line5Layout)) {
    $line = $null
    try { $line = Build-StatusLine $layout $payload $gitSnapshot $workspacePath } catch { $line = $null }
    if (-not [string]::IsNullOrWhiteSpace($line)) { [Console]::Out.WriteLine($line) }
}

# Housekeeping after the output is written, so it never delays the status line.
Remove-OldStateFiles
