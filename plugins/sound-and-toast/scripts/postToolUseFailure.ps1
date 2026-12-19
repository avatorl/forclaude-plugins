# Claude Code "PostToolUseFailure" hook: plays a sound when a tool call fails.
# Plays only when the User env var CLI_SOUND is 'on' (toggle with the /sound skill).
#
# Wired in the plugin hooks.json as hooks.PostToolUseFailure, with "async": true, so the sound never blocks Claude.
if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -eq 'on') {
    (New-Object System.Media.SoundPlayer (Join-Path $PSScriptRoot '..\sounds\what-the-hell-is-happening.wav')).PlaySync()
}
