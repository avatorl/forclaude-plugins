# Claude Code "PermissionDenied" hook: plays a sound when auto mode's safety checker refuses a tool call (not for deny rules or when you click No).
# Plays only when the User env var CLI_SOUND is 'on' (toggle with the /sound skill).
#
# Wired in the plugin hooks.json as hooks.PermissionDenied, with "async": true, so the sound never blocks Claude.
if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -eq 'on') {
    (New-Object System.Media.SoundPlayer (Join-Path $PSScriptRoot '..\sounds\negative.wav')).PlaySync()
}
