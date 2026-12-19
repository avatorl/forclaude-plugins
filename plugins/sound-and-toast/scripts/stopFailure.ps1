# Claude Code "StopFailure" hook: plays a sound when a turn ends because of an API error.
# Critical alert: plays when the User env var CLI_SOUND is 'on' or 'alerts' (set with the /sound skill).
#
# Wired in the plugin hooks.json as hooks.StopFailure, with "async": true, so the sound never blocks Claude.
if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -in 'on', 'alerts') {
    (New-Object System.Media.SoundPlayer (Join-Path $PSScriptRoot '..\sounds\ill-be-back-voice.wav')).PlaySync()
}
