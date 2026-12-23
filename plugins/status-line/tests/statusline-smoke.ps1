# Smoke test for statusline.ps1: feeds it made-up input and checks what it prints. Uses a temporary folder in place of
# your profile, so your own settings and saved state are never read or changed. Run: pwsh -File statusline-smoke.ps1
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$scriptPath = Join-Path $PSScriptRoot '..\statusline.ps1'

# Isolate the run from the real profile: no plan name from ~/.claude/.credentials.json,
# no user settings, no saved token state, no auto-compact override.
$sandbox = Join-Path ([System.IO.Path]::GetTempPath()) "statusline-smoke-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $sandbox | Out-Null
$savedEnv = @{ USERPROFILE = $env:USERPROFILE; LOCALAPPDATA = $env:LOCALAPPDATA; CLAUDE_CODE_AUTO_COMPACT_WINDOW = $env:CLAUDE_CODE_AUTO_COMPACT_WINDOW; COLUMNS = $env:COLUMNS }
$env:USERPROFILE = $sandbox
$env:LOCALAPPDATA = $sandbox
$env:CLAUDE_CODE_AUTO_COMPACT_WINDOW = $null
$env:COLUMNS = '500'   # wide fixed width, so results do not depend on the console running the test

# Runs the status line on a payload and returns its output without ANSI codes
# (with them when -Raw is given).
function Invoke-StatusLine([string]$Json, [switch]$Raw) {
    $output = $Json | & pwsh -NoLogo -NoProfile -File $scriptPath
    if ($LASTEXITCODE -ne 0) { throw "Status line exited with code $LASTEXITCODE" }
    if ($Raw) { return ($output -join "`n") }
    return [regex]::Replace(($output -join "`n"), "$([char]27)\[[0-9;]*m", '')
}

# Throws unless $Text contains every expected string.
function Assert-Contains([string]$Text, [string[]]$Expected) {
    foreach ($item in $Expected) {
        if (-not $Text.Contains($item)) { throw "Expected output to contain '$item'. Output: $Text" }
    }
}

try {
    # Fake transcript: message A is split over two lines (counted once), a sidechain call
    # in the main file is counted, a subagent transcript is added, and message C has no
    # trailing newline yet (counted only once the line is complete). Message A is the
    # first call, so its prompt (3 + 1000 + 20000 = 21003 tokens) is the overhead baseline.
    $transcriptPath = Join-Path $sandbox 'session.jsonl'
    function New-TranscriptLine([string]$Id, [int]$In, [int]$Out, [int]$CacheWrite, [int]$CacheRead, [bool]$Sidechain = $false) {
        @{
            type = 'assistant'
            isSidechain = $Sidechain
            message = @{
                id = $Id
                usage = @{ input_tokens = $In; output_tokens = $Out; cache_creation_input_tokens = $CacheWrite; cache_read_input_tokens = $CacheRead }
            }
        } | ConvertTo-Json -Depth 5 -Compress
    }
    $transcriptLines = @(
        (New-TranscriptLine 'msg_A' 3 100 1000 20000),
        (New-TranscriptLine 'msg_A' 3 100 1000 20000),
        '{"type":"user","message":{"role":"user","content":"tool result"}}',
        (New-TranscriptLine 'msg_S' 50 9999 0 0 $true),
        (New-TranscriptLine 'msg_B' 2 1100 500 200000)
    )
    [System.IO.File]::WriteAllText($transcriptPath, ($transcriptLines -join "`n") + "`n" + (New-TranscriptLine 'msg_C' 1 800 0 100000))
    $subagentDirectory = Join-Path $sandbox 'session\subagents'
    New-Item -ItemType Directory -Path $subagentDirectory | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $subagentDirectory 'agent-x.jsonl'), (New-TranscriptLine 'msg_X' 10 1000 0 50000 $true) + "`n")

    $payload = @{
        transcript_path = $transcriptPath
        cwd = 'D:\TEST'
        session_name = 'Status line test'
        model = @{ id = 'claude-opus-5-5'; display_name = 'Opus' }
        workspace = @{
            current_dir = 'D:\TEST'
            repo = @{ host = 'github.com'; owner = 'example'; name = 'project' }
        }
        context_window = @{
            total_input_tokens = 85000
            context_window_size = 200000
            used_percentage = 42.5
            current_usage = @{ input_tokens = 4500; output_tokens = 1200; cache_creation_input_tokens = 500; cache_read_input_tokens = 2000 }
        }
        cost = @{
            total_cost_usd = 0.01234
            total_duration_ms = 3240000
            total_api_duration_ms = 62000
            total_lines_added = 12
            total_lines_removed = 3
        }
        rate_limits = @{
            five_hour = @{ used_percentage = 23.5; resets_at = [DateTimeOffset]::UtcNow.AddHours(4).AddSeconds(30).ToUnixTimeSeconds() }
            seven_day = @{ used_percentage = 82; resets_at = [DateTimeOffset]::UtcNow.AddDays(3).ToUnixTimeSeconds() }
        }
        effort = @{ level = 'high' }
        fast_mode = $true
        version = '2.1.351'
    } | ConvertTo-Json -Depth 8 -Compress

    $plain = Invoke-StatusLine $payload
    $lines = $plain -split "`n"

    # Line 1: model, mode and context bar joined by spaces; the bar starts with the
    # 2 grey overhead cells (21003 / 200K x 20 cells, same grey as past pace slots),
    # then the green usage cells; cost is last.
    $cell = [string][char]0x2589
    $esc = [char]27
    if ($lines[0] -notmatch "^Opus high fast $cell") { throw "Model, mode and context bar expected first: $($lines[0])" }
    $rawLine1 = (Invoke-StatusLine $payload -Raw) -split "`n" | Select-Object -First 1
    $expectedBarStart = "$esc[38;5;250m$cell$cell$esc[0m$esc[32m$cell"   # 2 light grey, then green
    if (-not $rawLine1.Contains($expectedBarStart)) { throw "Context bar should start with 2 grey overhead cells, then green: $rawLine1" }
    if ($lines[0] -notmatch ' \$0\.01$' -or $lines[0] -match 'cost') { throw "Cost value alone should end line 1: $($lines[0])" }
    Assert-Contains $plain @(
        '43% of 200K',
        'session i 65 o 12.2K cache w 1.5K cache r 270K',   # main (A, S, B) + subagent X
        'API 1m S 54m',
        'D:\TEST', 'Status line test', '+12', '-3', 'example/project',
        "$([char]0x21BB) 4h 1m",
        '~1d 18h ahead', "$([char]0x21BB) 3d 0h"
    )
    if ($plain -notmatch "$([char]0x21BB) 4h 1m( |$)") { throw "5h reset countdown missing: $plain" }
    if ($plain -match "4h 1m \d\d:\d\d") { throw "5h reset clock time shown while ShowResetTime is off: $plain" }
    if ($plain -notmatch "$([char]0x21BB) 3d 0h( |$)") { throw "7d reset countdown missing: $plain" }
    if ($plain -match "3d 0h \d{4}-\d\d-\d\d") { throw "7d reset date shown while ShowResetTime is off: $plain" }
    if ($plain -notmatch "5h $cell" -or $plain -notmatch "7d $cell") { throw "5h and 7d should show the pace calendar without a percentage: $plain" }
    foreach ($absent in @('i 4.5K', 'v2.1.351', '200K+', 'thinking')) {
        if ($plain.Contains($absent)) { throw "Output should not contain '$absent': $plain" }
    }

    # 5h pace: an 11-minute gap is within the 15-minute tolerance ("on pace"); a gap of
    # about an hour is shown.
    if ($plain -notmatch "5h \S+ on pace ") { throw "5h gap under 15 minutes should be on pace: $plain" }
    $aheadPayload = $payload | ConvertFrom-Json -AsHashtable
    $aheadPayload.rate_limits.five_hour.used_percentage = 40
    $aheadPlain = Invoke-StatusLine ($aheadPayload | ConvertTo-Json -Depth 8 -Compress)
    if ($aheadPlain -notmatch "5h \S+ 1h \d+m ahead ") { throw "5h gap of about an hour should show as ahead: $aheadPlain" }
    # In the last 30 minutes before the 5h reset, a 5-minute gap is shown.
    $finalPayload = $payload | ConvertFrom-Json -AsHashtable
    $finalPayload.rate_limits.five_hour.used_percentage = 95
    $finalPayload.rate_limits.five_hour.resets_at = [DateTimeOffset]::UtcNow.AddMinutes(20).ToUnixTimeSeconds()
    $finalPlain = Invoke-StatusLine ($finalPayload | ConvertTo-Json -Depth 8 -Compress)
    if ($finalPlain -notmatch "5h \S+ [4-6]m ahead ") { throw "5h gap of 5 minutes near the reset should show as ahead: $finalPlain" }

    # A used-up allowance shows "limit reached" in black on red, for both the 5h and 7d windows.
    $limitPayload = $payload | ConvertFrom-Json -AsHashtable
    $limitPayload.rate_limits.five_hour.used_percentage = 100
    $limitPayload.rate_limits.seven_day.used_percentage = 100
    $limitRaw = Invoke-StatusLine ($limitPayload | ConvertTo-Json -Depth 8 -Compress) -Raw
    $limitCount = [regex]::Matches($limitRaw, [regex]::Escape("$esc[38;5;16;48;5;196mlimit reached$esc[0m")).Count
    if ($limitCount -ne 2) { throw "Both windows should show 'limit reached' in black on red: $limitRaw" }

    # The rest of the calendar, from the "now" marker to the end, stays red in both windows.
    $redRest = [regex]::Matches($limitRaw, "$esc\[31m$([char]0x25C6)$cell+$esc\[0m $esc\[38;5;16;48;5;196m").Count
    if ($redRest -ne 2) { throw "The rest of both calendars should be red when the limit is reached: $limitRaw" }

    # Completing message C's line must add it on the next (incremental) refresh.
    [System.IO.File]::AppendAllText($transcriptPath, "`n")
    $plain = Invoke-StatusLine $payload
    Assert-Contains $plain @('session i 66 o 13K cache w 1.5K cache r 370K')

    # 1M model with the default 400K auto-compact window, inferred from the payload.
    $compact = '{"model":{"id":"claude-opus-5-5"},"context_window":{"context_window_size":1000000,"used_percentage":25,"total_input_tokens":98330}}'
    Assert-Contains (Invoke-StatusLine $compact) @('25% of 400K (1M)')

    # Auto-compact window from the environment variable.
    $env:CLAUDE_CODE_AUTO_COMPACT_WINDOW = '500k'
    Assert-Contains (Invoke-StatusLine $compact) @('of 500K (1M)')
    $env:CLAUDE_CODE_AUTO_COMPACT_WINDOW = $null

    # Minimal payload: no cost data shows "API -".
    $minimal = Invoke-StatusLine '{"model":{"id":"claude-sonnet-4-5"},"context_window":{"context_window_size":200000,"used_percentage":0}}'
    Assert-Contains $minimal @('claude-sonnet-4-5', '0% of 200K', 'API -')

    # Width fitting: with COLUMNS=80 every line must fit in 80 - 4 columns; long names
    # are shortened (with an ellipsis) rather than pushing the line past the edge.
    $longPayload = $payload | ConvertFrom-Json -AsHashtable
    $longPayload.workspace.current_dir = 'D:\Projects\Customers\VeryLongCustomerName\Analytics\PowerBI\semantic-models\finance-reporting-2026'
    $longPayload.session_name = 'Investigate why the quarterly revenue measure returns blanks for some regions after refresh'
    $longPayload.workspace.repo = @{ owner = 'some-very-long-organization-name'; name = 'an-extremely-long-repository-name-for-testing' }
    $env:COLUMNS = '80'
    $fitted = Invoke-StatusLine ($longPayload | ConvertTo-Json -Depth 8 -Compress)
    $env:COLUMNS = '500'
    foreach ($fittedLine in ($fitted -split "`n")) {
        if ($fittedLine.Length -gt 76) { throw "Line is wider than COLUMNS - 4 ($($fittedLine.Length)): $fittedLine" }
    }
    Assert-Contains $fitted @('D:\Projects', 'Investigate why', 'some-very-long', "$([char]0x2026) | ", '+12 -3')

    # The countdowns below are checked to the minute, so set the reset times again: on a busy computer the runs above
    # can take longer than the 30 seconds of margin.
    $freshPayload = $payload | ConvertFrom-Json -AsHashtable
    $freshPayload.rate_limits.five_hour.resets_at = [DateTimeOffset]::UtcNow.AddHours(4).AddSeconds(55).ToUnixTimeSeconds()
    $freshPayload.rate_limits.seven_day.resets_at = [DateTimeOffset]::UtcNow.AddDays(3).AddSeconds(55).ToUnixTimeSeconds()
    $payload = $freshPayload | ConvertTo-Json -Depth 8 -Compress

    # A reset time out of range breaks only its own window: 5h still shows, and the
    # status line version still ends the bottom row.
    $badReset = $payload | ConvertFrom-Json -AsHashtable
    $badReset.rate_limits.seven_day.resets_at = 1e300
    $badPlain = Invoke-StatusLine ($badReset | ConvertTo-Json -Depth 8 -Compress)
    Assert-Contains $badPlain @("$([char]0x21BB) 4h 1m", '7d 82%')
    if (($badPlain -split "`n")[-1] -notmatch 's\.l\. v\d+\.\d+\.\d+$') { throw "Bottom row should end with the s.l. version: $badPlain" }

    # Terminal control characters in a name are dropped, also the single-character form (U+009B), and
    # 999,960 rounds to 1M.
    $control = Invoke-StatusLine ('{"model":{"display_name":"Op' + '\u009b31m\u001b[31mus"},"context_window":{"context_window_size":999960,"used_percentage":0}}') -Raw
    if ($control.Contains([string][char]0x9B) -or $control.Contains("$esc[31mus")) { throw "Control characters were printed: $control" }
    if (-not $control.Contains('of 1M')) { throw "999,960 should be shown as 1M: $control" }

    # Invalid JSON must not fail.
    [void](Invoke-StatusLine 'not-json')

    # Overrides from ~/.claude/claude-status-line.json: a layout and a boolean are
    # applied, an unknown key and a wrongly typed value are ignored.
    $configDirectory = Join-Path $sandbox '.claude'
    New-Item -ItemType Directory -Path $configDirectory -Force | Out-Null
    $configFile = Join-Path $configDirectory 'claude-status-line.json'
    '{"Line1Layout":["model","version"],"ShowSectionLabels":true,"SegmentMinLength":"oops","Unknown":1}' |
        Set-Content -LiteralPath $configFile -Encoding utf8
    $configured = Invoke-StatusLine $payload
    $configuredLines = $configured -split "`n"
    if ($configuredLines[0] -ne 'Opus | v2.1.351') { throw "Line1Layout override not applied: $($configuredLines[0])" }
    Assert-Contains $configured @('Usage: 5h')
    # ShowResetTime from the file adds the local reset time after both countdowns.
    '{"ShowResetTime":true}' | Set-Content -LiteralPath $configFile -Encoding utf8
    $withTimes = Invoke-StatusLine $payload
    if ($withTimes -notmatch "$([char]0x21BB) 4h 1m \d\d:\d\d") { throw "ShowResetTime should add the 5h reset time: $withTimes" }
    if ($withTimes -notmatch "$([char]0x21BB) 3d 0h \d{4}-\d\d-\d\d \d\d:\d\d") { throw "ShowResetTime should add the 7d reset date: $withTimes" }
    # A broken config file leaves the defaults.
    '{ not json' | Set-Content -LiteralPath $configFile -Encoding utf8
    if (((Invoke-StatusLine $payload) -split "`n")[0] -notmatch '^Opus high fast ') { throw 'Broken config should leave the default layout' }
    Remove-Item -LiteralPath $configFile -Force
} finally {
    foreach ($key in $savedEnv.Keys) { [Environment]::SetEnvironmentVariable($key, $savedEnv[$key]) }
    Remove-Item -LiteralPath $sandbox -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Output 'Claude Code status line smoke checks passed.'
