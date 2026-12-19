# Claude Code hook: shows a Windows notification. Used for:
#   Notification idle_prompt        - Claude finished and you haven't replied for about a minute
#   Notification permission_prompt  - an approval prompt has waited about 6 seconds (sound: permissionRequest.ps1, at once)
#   Notification elicitation_dialog - an MCP server question has waited about 6 seconds (sound: elicitation.ps1, at once)
#   StopFailure                     - Claude's turn ended because of an API error (sound: stopFailure.ps1)
# No sound here: shown whatever CLI_SOUND is (the sounds are separate hooks).
# Skipped for a session muted with /notifications off: flag file %TEMP%\claude-notifications-off\<session_id>.
#
# Wired in the plugin hooks.json as hooks.Notification (matchers "idle_prompt" and "permission_prompt|elicitation_dialog")
# and hooks.StopFailure, all with "async": true.
# Needs Windows PowerShell 5.1 (WinRT toast API), so it runs as: powershell.exe -NoProfile -File ...notifyToast.ps1
$in = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($in.session_id -and (Test-Path (Join-Path $env:TEMP "claude-notifications-off\$($in.session_id)"))) { exit 0 }
$folder = if ($in.cwd) { Split-Path $in.cwd -Leaf } else { 'Claude Code' }
$isError = $in.hook_event_name -eq 'StopFailure'
$msg = if ($isError) {
    # StopFailure has no "message"; last_assistant_message holds the API error text, error the error type
    if ($in.last_assistant_message) { "Stopped by an error: $($in.last_assistant_message)" }
    else { "Stopped by an error: $($in.error)" }
} elseif ($in.message) { $in.message } else { 'Claude is waiting for your input' }
$esc = { param($s) [Security.SecurityElement]::Escape([string]$s) }

[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>Claude Code: $(& $esc $folder)</text><text>$(& $esc $msg)</text></binding></visual><audio silent='true'/></toast>")
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
# One tag per notification type, so a newer toast replaces the older one of the same type
$toast.Tag = if ($isError) { 'claude-error' } else {
    switch ($in.notification_type) { 'permission_prompt' { 'claude-perm' } 'elicitation_dialog' { 'claude-mcp' } default { 'claude-idle' } }
}
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show($toast)