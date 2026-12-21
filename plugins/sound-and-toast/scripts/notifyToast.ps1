# Claude Code hook: shows a Windows notification. Used for:
#   Notification idle_prompt        - Claude finished and you haven't replied for about a minute
#   Notification permission_prompt  - an approval prompt has waited about 6 seconds (its sound plays at once)
#   Notification elicitation_dialog - an MCP server question has waited about 6 seconds (its sound plays at once)
#   StopFailure                     - Claude's turn ended because of an API error
# No sound here: shown whatever CLI_SOUND is (the sounds are separate hooks).
# Skipped for a session muted with /notifications off: flag file %TEMP%\claude-notifications-off\<session_id>.
#
# Wired in the plugin hooks.json as hooks.Notification (matchers "idle_prompt" and "permission_prompt|elicitation_dialog")
# and hooks.StopFailure, all with "async": true.
# Needs Windows PowerShell 5.1 (WinRT toast API), so it runs as: powershell.exe -NoProfile -File ...notifyToast.ps1

# Read what Claude Code sends as UTF-8. Windows PowerShell would assume an old code page and garble non-English text.
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
$in = $reader.ReadToEnd() | ConvertFrom-Json
if ($in.session_id -and (Test-Path (Join-Path $env:TEMP "claude-notifications-off\$($in.session_id)"))) { exit 0 }
$folder = if ($in.cwd) { Split-Path $in.cwd -Leaf } else { 'Claude Code' }
$isError = $in.hook_event_name -eq 'StopFailure'
$msg = if ($isError) {
    # StopFailure has no "message"; last_assistant_message holds the API error text, error the error type
    if ($in.last_assistant_message) { "Stopped by an error: $($in.last_assistant_message)" }
    else { "Stopped by an error: $($in.error)" }
} elseif ($in.message) { $in.message } else { 'Claude is waiting for your input' }
# Makes text safe to put in the notification: characters it can't hold (such as terminal color codes in an error text)
# become spaces, and long text is cut, because Windows refuses a notification over about 5 KB.
$esc = {
    param($s)
    $s = [string]$s -replace '[\x00-\x1F\x7F-\x9F\uFFFE\uFFFF]+', ' '
    if ($s.Length -gt 400) { $s = $s.Substring(0, 399) -replace '[\uD800-\uDBFF]$', ''; $s += [char]0x2026 }
    [Security.SecurityElement]::Escape($s)
}

# Load the Windows notification classes, fill in the text and show it.
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>Claude Code: $(& $esc $folder)</text><text>$(& $esc $msg)</text></binding></visual><audio silent='true'/></toast>")
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
# One tag per notification type, so a newer toast replaces the older one of the same type
$toast.Tag = if ($isError) { 'claude-error' } else {
    switch ($in.notification_type) { 'permission_prompt' { 'claude-perm' } 'elicitation_dialog' { 'claude-mcp' } default { 'claude-idle' } }
}
# Shown under the name of Windows PowerShell, because Windows only accepts notifications from an installed app.
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show($toast)