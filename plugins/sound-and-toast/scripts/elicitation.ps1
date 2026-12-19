# Claude Code "Elicitation" hook: plays a sound when an MCP server asks you for input.
# Critical alert: plays when the User env var CLI_SOUND is 'on' or 'alerts' (set with the /sound skill).
#
# Wired in the plugin hooks.json as hooks.Elicitation, with "async": true, so the sound never blocks Claude.
# Used instead of Notification (elicitation_dialog) because that event fires about 6 seconds after the dialog appears.
if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -in 'on', 'alerts') {
    (New-Object System.Media.SoundPlayer (Join-Path $PSScriptRoot '..\sounds\i-need-your-clothes-your-boots-and-your-motorcycle.wav')).PlaySync()
}
