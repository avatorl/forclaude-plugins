# Claude Code "Stop" hook: plays a sound when Claude finishes its turn.
# Plays only when the User env var CLI_SOUND is 'on' (toggle with the /sound skill).
#
# Wired in the plugin hooks.json as hooks.Stop, with "async": true, so the sound never blocks Claude.
if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -eq 'on') {
    (New-Object System.Media.SoundPlayer (Join-Path $PSScriptRoot '..\sounds\t1_excellent.wav')).PlaySync()
}
