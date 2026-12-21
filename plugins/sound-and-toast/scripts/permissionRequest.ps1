# Claude Code "PermissionRequest" hook: plays a sound when Claude asks you to approve something (also fires for AskUserQuestion).
# Critical alert: plays when the User env var CLI_SOUND is 'on' or 'alerts' (set with the /sound skill).
# Debounced: skipped if it already played less than 3 seconds ago (parallel tool calls can ask several times at once).
#
# Wired in the plugin hooks.json as hooks.PermissionRequest, with "async": true, so the sound never blocks Claude.
if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -in 'on', 'alerts') {
    $stamp = Join-Path $env:TEMP 'claude-permission-sound.stamp'
    # A mutex makes the check-and-write atomic when several hooks start at the same moment.
    $mutex = New-Object System.Threading.Mutex($false, 'Local\ClaudePermissionSound')
    # "Abandoned" means another hook was stopped while holding the mutex: it is ours now, so carry on.
    $owned = try { $mutex.WaitOne(3000) } catch [System.Threading.AbandonedMutexException] { $true }
    try {
        $last = if (Test-Path $stamp) { (Get-Item $stamp).LastWriteTimeUtc } else { [datetime]::MinValue }
        $play = ([datetime]::UtcNow - $last).TotalSeconds -ge 3
        if ($play) { Set-Content $stamp '' -NoNewline }
    } finally {
        if ($owned) { $mutex.ReleaseMutex() }
    }
    if ($play) { & "$PSScriptRoot\playSound.ps1" i-swear-i-will-not-kill-anyone.wav -Critical }
}
