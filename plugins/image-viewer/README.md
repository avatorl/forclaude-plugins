# image-viewer

**See images while you work with Claude Code on Windows.**

![Claude Code on the left, the image-viewer pane on the right showing three photos Claude chose, with blue captions](docs/screenshot.png)

Claude Code can read images, but it can't show them to you in the terminal. This plugin
adds a narrow side pane to Windows Terminal where the images appear, right next to
your conversation:

- **Paste an image** into Claude Code and it appears in the pane.
- **Claude shows you its work** when it wants your opinion: a chart it made, a page it
  rendered, a picture it edited. Images Claude only looks at for itself stay hidden, so
  the pane shows what matters to you.
- **Ask to see any image file**: "show me `screenshot.png`".
- **Point at an image and ask about it**: select it in the pane, then ask Claude about
  "the selected image".

Under each image you'll see its number and name, like `[1] photo.png`. The colour tells
you how it got there: **green** for images you pasted, **blue** for images Claude shows you.
Pasted images are named `Pasted_1.png`, `Pasted_2.png` and so on, with the same number
Claude Code shows as `[Image #1]`.

The pane keeps the last 100 images, newest on top. Your typing stays in Claude's pane.
Nothing leaves your computer: no network access, no telemetry.

## What you need

- Windows 10 or 11 with **[Windows Terminal](https://aka.ms/terminal) 1.22 or newer**
- **Python 3.10+** (run as `python`) with the Pillow library: `pip install pillow`

## Install

In Claude Code, run:

```
/plugin marketplace add avatorl/forclaude-plugins
/plugin install image-viewer@avatorl
```

Then restart Claude Code, or run `/reload-plugins`.

## Using it

Just paste images and talk to Claude as usual. You can also say:

- "show me `C:\pics\photo.jpg`"
- "what's in the selected image?", "describe the latest image"
- "open the selected image", "open image 3" (full size, in your default image viewer)
- "remove the selected image from the pane"
- "close the image pane", "open the image pane", "clear the images"

In the pane, one image is always **selected**: it has a bold `>` before its name and a
brighter caption.

| Do this | To |
|---|---|
| Mouse wheel, or ↑ ↓ | move the selection |
| PgDn / PgUp (or Space / B) | move the selection three images down / up |
| Home / End | select the first / last image |
| Enter | open the selected image full size, and keep typing in the terminal |
| Ctrl+Enter | open the selected image full size, and switch to it |
| 1–9 | open image 1 to 9 full size |
| Del | remove the selected image from the pane (your original file is never deleted) |
| Ctrl+Click a name | open that image full size |
| Ctrl+C | close the pane (or ask Claude to close it) |

The footer at the bottom of the pane is a reminder of these keys:

```
13-15 of 26 | selected: [14]     images on screen, and the selected one
↑ ↓ PgUp PgDn Home End
1-9 open | Enter open [14]
Del delete [14] | ^C close
```

**Don't need the reminder?** Ask Claude: "hide the keyboard shortcuts in the image pane"
(and "show them again" to bring them back). Only the first row stays, the one that tells
you which images are on screen and which one is selected. The change is instant and applies
to all your panes.

**Tip:** to scroll with the mouse wheel and then press a key without clicking first, turn
on *focus follows mouse* in Windows Terminal: add `"focusFollowMouse": true` to its
`settings.json` (Settings → Open JSON file).

Running Claude in several windows or panes? Each one has its own image pane, and images
never mix between them.

## When something doesn't work

| Problem | Fix |
|---|---|
| "Pillow is required" | Run `pip install pillow` |
| A pasted image didn't appear | Look in `%TEMP%\claude-show-image\hook.log` |
| "the viewer pane did not start" | Run Claude Code inside Windows Terminal. If your company blocks PowerShell scripts, the pane cannot run. |
| The pane opened in another Windows Terminal window | A new pane opens in the window you used last. Close it with Ctrl+C, click into the right window and ask again. |
| Images overlap, or have gaps between them | Write the pixel height of one text line (for example `24`) to `%TEMP%\claude-show-image\cellh.txt` |
| Keys or the footer look old after an update | Close the pane with Ctrl+C; it reopens with the new version the next time an image is shown |
| Claude asks permission to run `show_image.py` | Allow it, or choose "don't ask again" |

**Limits:** Windows Terminal only. Images are shown small (up to 400 × 140 pixels, 64
colours); press Enter or 1–9 to see the full image.

---

## Technical details

### How it works

Claude Code removes terminal graphics codes from command output, so images cannot be drawn
in the chat itself. The plugin draws them in a separate pane using **Sixel** graphics,
which Windows Terminal supports from version 1.22.

1. **Pasted images.** A `UserPromptSubmit` hook (`hook.py`, async) looks for `[Image #N]`
   in your prompt. Claude Code stores pasted files at
   `%TEMP%\claude\<id>\<session_id>\images\N.<ext>`; the hook finds the file and runs
   `show_image.py --source user --name Pasted_N.<ext>`. The hook prints nothing, so it
   never adds text to your prompt.
2. **Claude's images.** The `show-image` skill tells Claude when an image is worth
   showing (for review, confirmation or a choice) and when not. Claude runs
   `show_image.py --source agent` itself. There is deliberately no hook for images Claude
   reads, so the pane is not flooded with screenshots taken during work.
3. **The stack.** `show_image.py` shrinks the image with Pillow, encodes it as Sixel and
   stores it in `%TEMP%\claude-show-image\<WT_SESSION>\img_<n>.six`, then updates
   `items.json` atomically under a lock file. `WT_SESSION` is the id Windows Terminal gives
   each pane; Claude Code, its hooks and its tools inherit it, which keeps sessions apart.
   Images are keyed by their full original path: the same file again moves to #1, while two
   different files with the same name are two entries.
4. **The pane.** If that session's viewer is not running, the script opens one with
   `wt -w 0 split-pane ... ; move-focus left`, so typing stays in Claude's pane, and waits
   until the viewer reports its width. Images are shrunk to that width so none are cut off.
   `viewer.ps1` polls `items.json`, writes the Sixel data to the terminal, handles the keys
   and touches a `heartbeat` file every second so `show_image.py` knows it is running.
5. **The selection.** The viewer writes the selected image to `selected.json`.
   `show_image.py --selected` reads it, so Claude only learns about the selection when you
   ask about it; nothing is added to your prompts. Del makes the viewer run
   `show_image.py --remove`, which owns the stack and its lock.

### Files

| File | Role |
|---|---|
| `.claude-plugin/plugin.json` | Plugin manifest |
| `../../.claude-plugin/marketplace.json` | Marketplace manifest (repo root) |
| `.claude-plugin/icon.png` | Plugin icon |
| `docs/screenshot.png` | Screenshot for this README |
| `hooks/hooks.json` | Registers `hook.py` for `UserPromptSubmit` |
| `hook.py` | Finds pasted images and adds them to the pane (standard library only) |
| `skills/show-image/SKILL.md` | Tells Claude when and how to show an image, and how to find the selected one |
| `show_image.py` | Owns the stack: adds, lists, removes and clears images; opens and closes the pane |
| `viewer.ps1` | Runs inside the pane: draws the stack and footer, handles keys, reports the selection |

Per-pane state in `%TEMP%\claude-show-image\<WT_SESSION>\`: `items.json`, `img_*.six`,
`selected.json`, `heartbeat`, `geometry`, `launching`, `close.flag`, `lock`. Stacks of
panes unused for 3 days are deleted automatically. Shared files in
`%TEMP%\claude-show-image\`: `hook.log`, and the optional `cellh.txt`, `focusback.off` and
`hints.off`.

### Options

Options are small flag files in the shared folder `%TEMP%\claude-show-image\`, read by every
pane, so they apply to all of them and take effect in running panes without a restart.

| Option | How to change it | Effect |
|---|---|---|
| Footer key hints | ask Claude, or `show_image.py --footer on\|off` (creates or removes `hints.off`) | Off hides the three key-hint rows; the status row stays and the images get the freed rows |
| Return focus to the terminal | create or delete `focusback.off` | Off: after an image opens, focus stays on the image viewer |
| Text row height in pixels | write a number to `cellh.txt` | Fixes overlapping images or gaps when the automatic size is wrong |

Windows or a cleanup tool may empty `%TEMP%`; options then go back to their defaults.

### Command line

```
python show_image.py <image> [--source user|agent] [--name TEXT]   add as #1
python show_image.py --open | --close | --clear
python show_image.py --list                   every image, #1 = newest, with full paths
python show_image.py --selected               the image selected in the pane
python show_image.py --view [N]               open the selected image (or #N) in the default viewer
python show_image.py --footer on|off          show or hide the footer's key-hint rows
python show_image.py --remove <image>         take one image out of the pane (file stays)
options: --size 0.2  --max-width 400  --max-height 140  --window
```

Exit code 0 on success, 1 on error (one line on stderr), 2 on bad arguments.

### Security and safety

- **Your files are only read.** The plugin deletes nothing but its own Sixel copies, and
  only files named `img_<n>.six` inside the pane's state folder, even if `items.json` were
  damaged or edited.
- Images are opened with Pillow's decompression-bomb protection; files over 50 MB are refused.
- File names are stripped of control and Unicode format characters (including bidi
  overrides) when stored, and the viewer strips control characters again before printing
  names and links. Links are percent-encoded `file://` URIs.
- The viewer only draws Sixel files from its own state folder, so nothing else can be
  written to the terminal through it.
- Enter, Ctrl+Enter, 1–9 and `--view` only hand existing files with an image extension to Windows'
  default handler, so they can never start a program or open a document.
- The viewer is a static script that takes its folders as parameters; no code is generated
  at run time. It runs with `-ExecutionPolicy Bypass` for that one process only.
- The hook prints nothing, always exits 0, and logs file names (never prompt text) to
  `%TEMP%\claude-show-image\hook.log`, rotated at 256 KB.
- After an image opens with Enter or 1–9, the viewer briefly simulates an Alt key press to return focus to
  Windows Terminal (Windows only allows a focus change after input). Create
  `%TEMP%\claude-show-image\focusback.off` to turn this off.
  Ctrl+Enter leaves the image viewer active; it simulates the key press only if the image
  viewer did not come to the front by itself.

### Develop locally

```
claude plugin validate .
claude --plugin-dir D:/path/to/forclaude-plugins/plugins/image-viewer
```

`--plugin-dir` loads the plugin from your working copy for one session, without touching
the installed version. A running pane keeps its old code: close it with Ctrl+C to pick up
changes. When you publish, bump `version` in `.claude-plugin/plugin.json` so
`claude plugin update` picks the change up.

## License

[MIT](LICENSE)
