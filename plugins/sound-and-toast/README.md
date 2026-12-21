# sound-and-toast

**Hear what Claude is doing, and get a pop-up when it needs you.**

Claude often works for minutes at a time. This plugin plays a short movie line (all Terminator quotes) when something happens, so you can do other things and still know when Claude is done, needs an answer or hit a problem. It also shows a Windows notification when Claude is waiting for you or stopped because of an error.

| When this happens | You hear | Windows notification |
|---|---|---|
| A session starts | "My CPU is a neural-net processor; a learning computer." | none |
| You send a prompt | "No problemo." | none |
| Claude has finished | "Excellent." | none |
| Claude needs your approval or asks you a question | "I swear I will not kill anyone." | if still unanswered after about 6 s: the folder name and what Claude wants to do |
| A connected tool (MCP server) asks you something | "I need your clothes, your boots and your motorcycle." | if still unanswered after about 6 s: the question |
| Claude finished and you haven't replied for about a minute | "Who's in charge there?" | "Claude is waiting for your input" |
| A command or tool failed | "What the hell is happening?" | none |
| Auto mode's safety check refused something | "Negative." | none |
| Claude stopped because of an error | "I'll be back." | "Stopped by an error: ..." and the error text |
| A long conversation was compacted | "There is no fate but what we make for ourselves." | none |

If Claude asks for several approvals at once, the approval sound plays only once (not again within 3 seconds).

## Choosing what you hear

- `/sound on`: all sounds above.
- `/sound alerts`: only the sounds that need you (approval or question, MCP question, error stop, waiting for a minute).
- `/sound off`: silence. Windows notifications still appear.
- `/sound` with no option goes to the next mode: on → alerts → off.
- `/notifications off`: no Windows notifications for the current session only. `/notifications on` brings them back. Every new session starts with them on.

(When installed as a plugin, Claude Code may show these as `/sound-and-toast:sound` and `/sound-and-toast:notifications`.)

Sounds are **off until you turn them on**: the setting is read from the Windows user environment variable `CLI_SOUND`, so run `/sound on` once after installing.

While Windows **Do not disturb** is on, the pop-up is hidden and only lands in Notification Center (Win+N). To let it through, add **Windows PowerShell** under Settings → System → Notifications → Set priority notifications.

## Requirements

- Windows
- [PowerShell 7](https://aka.ms/powershell) (`pwsh`) for the sounds, and the built-in Windows PowerShell 5.1 for the notifications
- Claude Code

## Install

```
/plugin install sound-and-toast@avatorl
/sound on
```

---

## How it's built

All hooks are in `hooks/hooks.json`, all async (nothing makes Claude wait). Scripts are in `scripts/`, WAV files in `sounds/`.

| Script | Event (matcher) | What it does |
|---|---|---|
| `sessionStart.ps1` | `SessionStart` | Sound `t2_learning_computer_x.wav`; skipped after compaction |
| `playSound.ps1` | `UserPromptSubmit` | `no-problemo.wav` |
| `playSound.ps1` | `Stop` | `t1_excellent.wav` |
| `playSound.ps1` | `StopFailure` | `ill-be-back-voice.wav` (critical) |
| `playSound.ps1` | `PostToolUseFailure` | `what-the-hell-is-happening.wav` |
| `permissionRequest.ps1` | `PermissionRequest` | `i-swear-i-will-not-kill-anyone.wav` (critical); debounced 3 s with `%TEMP%\claude-permission-sound.stamp` under the mutex `Local\ClaudePermissionSound` |
| `playSound.ps1` | `Elicitation` | `i-need-your-clothes-your-boots-and-your-motorcycle.wav` (critical) |
| `playSound.ps1` | `PermissionDenied` | `negative.wav` (auto-mode classifier refusals only) |
| `playSound.ps1` | `PostCompact` | `no-fate.wav` |
| `playSound.ps1` | `Notification` (`idle_prompt`) | `who-is-in-charge-there.wav` (critical) |
| `notifyToast.ps1` | `Notification` (`idle_prompt`, `permission_prompt`, `elicitation_dialog`) and `StopFailure` | Windows toast through the WinRT API; no sound; ignores `CLI_SOUND`; skipped when `%TEMP%\claude-notifications-off\<session_id>` exists |

- `playSound.ps1 <file> [-Critical]` plays every sound; `sessionStart.ps1` and `permissionRequest.ps1` add a check and then call it. To change which sound an event plays, edit the file name in `hooks/hooks.json`.
- Sound scripts run as `pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ...` and play with `System.Media.SoundPlayer` (PCM WAV only) when `CLI_SOUND` is `on`; the critical ones also when it is `alerts`.
- `notifyToast.ps1` runs under `powershell.exe` (5.1) because the toast API needs it. One toast tag per type (`claude-idle`, `claude-perm`, `claude-mcp`, `claude-error`), so a newer toast replaces an older one of the same type.
- Skills: `sound` (sets `CLI_SOUND`), `notifications` (creates/removes the per-session flag file).
- Sounds are found relative to the script, so the plugin works from any install location.
