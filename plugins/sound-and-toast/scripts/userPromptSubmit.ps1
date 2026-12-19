# Claude Code "UserPromptSubmit" hook: plays a sound when you submit a prompt.
# Plays only when the User env var CLI_SOUND is 'on' (toggle with the /sound skill).
#
# Wired in the plugin hooks.json as hooks.UserPromptSubmit, with "async": true, so the sound never blocks Claude.
if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -eq 'on') {
    (New-Object System.Media.SoundPlayer (Join-Path $PSScriptRoot '..\sounds\no-problemo.wav')).PlaySync()
}
