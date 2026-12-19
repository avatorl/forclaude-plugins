# Claude Code "SessionStart" hook: plays a sound when a session starts (not after compaction).
# Plays only when the User env var CLI_SOUND is 'on' (toggle with the /sound skill).
#
# Wired in the plugin hooks.json as hooks.SessionStart, with "async": true, so the sound never blocks Claude.

# Skip compaction: only startup, resume and /clear should play.
$hookInput = try { [Console]::In.ReadToEnd() | ConvertFrom-Json } catch { $null }
if ($hookInput.source -eq 'compact') { exit 0 }

if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -eq 'on') {
    (New-Object System.Media.SoundPlayer (Join-Path $PSScriptRoot '..\sounds\t2_learning_computer_x.wav')).PlaySync()
}
