# Shows how the status line looks when usage limits are reached, without installing anything: it runs the
# statusline.ps1 in this repository on made-up usage numbers. Run: pwsh -File limit-reached-demo.ps1
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$scriptPath = Join-Path $PSScriptRoot '..\statusline.ps1'

# Runs the status line once with the given used percentages and prints the result under a title.
function Show-Example([string]$Title, [double]$FiveHourUsed, [double]$SevenDayUsed) {
    # The made-up input, in the form Claude Code sends it: 2 hours to the 5h reset, 3 days to the 7d reset.
    $payload = @{
        model = @{ display_name = 'Opus' }
        workspace = @{ current_dir = [System.IO.Path]::GetTempPath() }
        rate_limits = @{
            five_hour = @{ used_percentage = $FiveHourUsed; resets_at = [DateTimeOffset]::UtcNow.AddHours(2).ToUnixTimeSeconds() }
            seven_day = @{ used_percentage = $SevenDayUsed; resets_at = [DateTimeOffset]::UtcNow.AddDays(3).ToUnixTimeSeconds() }
        }
    } | ConvertTo-Json -Depth 5 -Compress
    Write-Output "--- $Title"
    # Hand the input to the status line script; it prints the colored lines. Only the last one (the limits) is shown.
    $payload | & pwsh -NoLogo -NoProfile -File $scriptPath | Select-Object -Last 1
}

Show-Example '5h limit reached' 100 40
Show-Example '7d limit reached' 30 100
Show-Example 'Both limits reached' 100 100
