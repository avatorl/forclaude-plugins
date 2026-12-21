# Plays one sound file, if the user's sound setting allows it. Used by most hooks of this plugin.
#
#   playSound.ps1 <file in the sounds folder> [-Critical]
#
# The setting is the Windows user environment variable CLI_SOUND, changed with the /sound skill:
#   on      every sound plays
#   alerts  only critical sounds (-Critical) play: Claude needs you, or stopped because of an error
#   other   silence (also when it was never set)
#
# Which event plays which sound is set in hooks/hooks.json, always with "async": true, so a sound never makes Claude wait.
param(
    [Parameter(Mandatory = $true)][string]$Sound,
    [switch]$Critical
)

$allowed = if ($Critical) { @('on', 'alerts') } else { @('on') }
# Read from the user's saved settings, not from this process, so /sound takes effect in sessions already running.
if ([Environment]::GetEnvironmentVariable('CLI_SOUND', 'User') -notin $allowed) { return }

(New-Object System.Media.SoundPlayer (Join-Path $PSScriptRoot "..\sounds\$Sound")).PlaySync()
