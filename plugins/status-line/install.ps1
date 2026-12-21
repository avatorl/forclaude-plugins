# Installs the status line for the Claude Code plugin.
#
#   install.ps1          copy the scripts to a stable folder and point statusLine in
#                        ~/.claude/settings.json at that copy (backing up the file first)
#   install.ps1 -Sync    refresh the stable copy only; silent. Run by the plugin's
#                        SessionStart hook, so plugin updates reach the status line
#                        without touching settings. Does nothing until installed.
#
# The stable folder is needed because Claude Code keeps plugin files in a folder
# named after the plugin version, which changes on every update.

param([switch]$Sync)

$ErrorActionPreference = 'Stop'

$sourceDirectory = $PSScriptRoot
$basePath = $env:LOCALAPPDATA
if ([string]::IsNullOrWhiteSpace($basePath)) { $basePath = [System.IO.Path]::GetTempPath().TrimEnd('\') }
$targetDirectory = Join-Path $basePath 'claude-status-line\bin'
$files = @('statusline.ps1', 'statusline.cmd')

# Copies the scripts into the stable folder, skipping files that are already identical.
# Each file is copied to a temporary name first and then renamed over the old one, so a
# status line refresh running at that moment reads either the old or the new script,
# never a half-written one.
function Copy-StatusLineFiles {
    if (-not (Test-Path -LiteralPath $targetDirectory)) {
        New-Item -ItemType Directory -Path $targetDirectory -Force | Out-Null
    }
    foreach ($file in $files) {
        $source = Join-Path $sourceDirectory $file
        $target = Join-Path $targetDirectory $file
        if ((Test-Path -LiteralPath $target) -and (Get-FileHash -LiteralPath $source).Hash -eq (Get-FileHash -LiteralPath $target).Hash) { continue }
        $temporary = "$target.$PID.tmp"
        try {
            Copy-Item -LiteralPath $source -Destination $temporary -Force
            [System.IO.File]::Move($temporary, $target, $true)
        } finally {
            if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
        }
    }
}

if ($Sync) {
    # Hook mode: never print (SessionStart output is added to Claude's context) and never fail.
    try {
        if (Test-Path -LiteralPath (Join-Path $targetDirectory 'statusline.ps1')) { Copy-StatusLineFiles }
    } catch {}
    exit 0
}

if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) {
    Write-Output 'PowerShell 7 (pwsh) was not found on PATH. Install it first: https://aka.ms/powershell'
    exit 1
}

Copy-StatusLineFiles
$scriptPath = Join-Path $targetDirectory 'statusline.ps1'
$command = "pwsh -NoProfile -File `"$scriptPath`""

# Update ~/.claude/settings.json. The file is parsed as ordered objects, so other
# settings keep their order; a file that does not parse is left untouched.
$settingsPath = Join-Path $HOME '.claude\settings.json'
$settings = [pscustomobject]@{}
if (Test-Path -LiteralPath $settingsPath) {
    $raw = Get-Content -Raw -LiteralPath $settingsPath
    if (-not [string]::IsNullOrWhiteSpace($raw)) {
        # -DateKind String keeps date-like strings exactly as written (by default
        # PowerShell would turn them into dates and write them back reformatted).
        # PowerShell before 7.5 does not have it and would report the file as unreadable.
        $options = @{ ErrorAction = 'Stop' }
        if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) { $options.DateKind = 'String' }
        try {
            $settings = $raw | ConvertFrom-Json @options
            if ($settings -isnot [System.Management.Automation.PSCustomObject]) { throw 'settings.json is not a JSON object' }
        } catch {
            Write-Output "Could not parse $settingsPath, so it was not changed. Add this to it yourself:"
            Write-Output "  `"statusLine`": { `"type`": `"command`", `"command`": $(ConvertTo-Json $command) }"
            exit 1
        }
    }
}

$existing = $settings.PSObject.Properties['statusLine']
$previousCommand = if ($existing) { $existing.Value.command } else { $null }
if ($existing -and $existing.Value.type -eq 'command' -and $previousCommand -eq $command) {
    Write-Output "Already installed: statusLine runs $scriptPath"
    exit 0
}

if (Test-Path -LiteralPath $settingsPath) {
    # WARNING: the settings file is replaced below. This copy is what you restore if something is wrong with it.
    $backupPath = "$settingsPath.bak-$((Get-Date).ToString('yyyyMMdd-HHmmss'))"
    Copy-Item -LiteralPath $settingsPath -Destination $backupPath
}

$statusLine = [ordered]@{ type = 'command'; command = $command }
if ($existing -and $null -ne $existing.Value.padding) { $statusLine.padding = $existing.Value.padding }
if ($existing) { $existing.Value = [pscustomobject]$statusLine }
else { $settings | Add-Member -NotePropertyName 'statusLine' -NotePropertyValue ([pscustomobject]$statusLine) }

# Written to a temporary file first and then renamed over settings.json, so Claude Code
# never reads a half-written settings file.
New-Item -ItemType Directory -Path (Split-Path -Parent $settingsPath) -Force | Out-Null
$json = $settings | ConvertTo-Json -Depth 100
$temporarySettings = "$settingsPath.$PID.tmp"
[System.IO.File]::WriteAllText($temporarySettings, $json + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
[System.IO.File]::Move($temporarySettings, $settingsPath, $true)

Write-Output "Installed: statusLine runs $scriptPath"
if ($previousCommand) { Write-Output "Replaced the previous status line command: $previousCommand" }
if ($backupPath) { Write-Output "Backup of the previous settings: $backupPath" }
Write-Output 'Customize it in ~/.claude/claude-status-line.json (see the README); it appears on the next refresh.'
