# Claude Code "Notification" hook (matcher: idle_prompt): plays a sound when Claude has been waiting for your reply for about a minute.
# Critical alert: plays when the User env var CLI_SOUND is 'on' or 'alerts' (set with the /sound skill).
#
# Wired in the plugin hooks.json as hooks.Notification (matcher "idle_prompt"), with "async": true, so the sound never blocks Claude.
if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -in 'on', 'alerts') {
    (New-Object System.Media.SoundPlayer (Join-Path $PSScriptRoot '..\sounds\who-is-in-charge-there.wav')).PlaySync()
}
