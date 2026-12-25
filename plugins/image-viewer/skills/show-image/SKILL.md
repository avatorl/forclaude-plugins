---
name: show-image
description: Show an image to the user in a Windows Terminal side pane, because Claude Code cannot draw images in the chat. Use when Claude has made or changed an image the user should look at (chart, plot, rendered page or design, edited photo, diagram, result screenshot) and wants them to review, confirm or choose; when the user asks to see, show, view or display an image file; or when the user asks to open, close or clear the image pane. Also use when the prompt refers to the pane's images by position: "the selected image", "the highlighted image", "the image in the pane", "the most recent / latest / newest image" (in the pane), including asking to open one of them full size or remove it from the pane. Also use when the user wants to show or hide the key hints / keyboard shortcuts in the pane's footer. Do not use for other uses of "this" or "that one". Pasted images are shown automatically, so not for those.
allowed-tools: Bash(python "${CLAUDE_PLUGIN_ROOT}/show_image.py":*)
---

# Show images in the side pane

Claude Code cannot display images in the chat. This plugin shows them in a narrow
Windows Terminal pane next to Claude: up to 100 images, newest on top as #1 (the oldest
drops off). The colour of each image's caption (`[#] name`) shows how it got there: green
for images the user pasted (added by the plugin's hook), blue for every image Claude shows.
The user can select an image in the pane (a bold `>` and a brighter caption).

## Decide whether to show an image

Show it when the user needs their own eyes on it:

- You created or changed an image and want the user to check it before you continue
  ("Does this chart look right?", "Here is the new logo, OK?").
- You want the user to choose between images (show each; the preferred or first one last).
- The user asks to see an image file ("show me screenshot.png", "what does out.png look like?").
- A result is easier to judge by looking than by your description (a rendered page, a plot).

Do NOT show it when:

- The user pasted it. The plugin's hook already showed it, with a green caption.
- It was only an input to your own work: a screenshot you took to check a page, an image you
  read to analyse, intermediate files, test fixtures, icons found while searching.
- It is already in the pane and nothing changed. Show it again only if the user asks.

When unsure, show only the final result, not every step.

## Commands

Run with the Bash tool, exactly as written, with the image path in double quotes:

| Situation | Command |
|---|---|
| Show an image (for review, a choice, or because the user asked to see it) | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" "<path>" --source agent` |
| Open the pane with the current images | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --open` |
| Close the pane | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --close` |
| Remove all images | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --clear` |
| Find out which image the user has selected in the pane | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --selected` |
| List the images in the pane (#1 = newest) | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --list` |
| Open the selected image full size in the user's default image viewer (like Enter in the pane) | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --view` |
| Open image #N full size | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --view N` |
| Hide the key hints in the pane's footer (the status row stays) | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --footer off` |
| Show the key hints in the pane's footer again | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --footer on` |
| Take one image out of the pane, only when the user asks (the file itself stays) | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --remove "<path>"` |

- Always use `--source agent`, also when the user asked to see a file. `--source user`
  (green) is only for pasted images; the hook adds those.
- The image must be a file on disk (PNG, JPEG, GIF, BMP, WebP, TIFF, ICO). If it exists only in
  a tool result, save it to a file first. For SVG or PDF, render it to PNG first.
- Showing an image that is already in the pane moves it to #1, so a repeat run is harmless.
- Several images: one command per image. The one to look at first goes last, so it is #1.
- Options, only if the user asks: `--size 0.3` (pane width as a fraction of the window),
  `--max-width` / `--max-height` (pixels), `--window` (separate window instead of a pane).

## Images the user points at in the pane

Use this ONLY when the prompt clearly refers to the pane's images, with words like
"the selected image", "the highlighted image", "the image in the pane", or "the most
recent / latest / newest image". Do not use it for vague words like "this" or "that one",
and do nothing if the prompt is not about an image in the pane: it costs nothing to skip.

| The user says | Run | Meaning |
|---|---|---|
| selected / highlighted image, "the one I picked" | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --selected` | The image marked with a bold `>` in the pane. The user moves it with the arrow keys or mouse wheel, so it is NOT always #1. Ask again each time. |
| most recent / latest / newest image | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --list` | #1 is the newest image: use the first line. |
| an image by number ("image 3") | `--list` | Use the line with that number. |
| "open the selected image", "open it full size" | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --view` | Opens it in the default image viewer, exactly like Enter in the pane. |
| "open image 3" | `python "${CLAUDE_PLUGIN_ROOT}/show_image.py" --view 3` | Opens #3 the same way. |

`--selected` and `--list` print the number, name and full path; `--view` opens the image
for the user to look at (you do not see it). Only open an image when the user asks to. Read the file with the Read tool if you need to
look at it. Never guess the image from memory or assume it is #1.

## Footer options

The pane's footer has a status row (which images are visible, and the selected one) and
three rows of key hints (arrows and paging, open, delete and close). The status row always
stays. When the user asks to hide or remove the keyboard shortcuts / key hints / help from
the footer, run `--footer off`; to bring them back, run `--footer on`. It is a setting for
all of the user's panes, it takes effect in the open pane at once, and it is kept until
changed. `--footer` with no value prints the current state.

## After showing

Tell the user in one line what to look at, then ask your question if you have one:
"Shown as #1 in the side pane: check that the legend colours match the bars."
Do not explain the pane, its keys or the command unless asked.

## If something goes wrong

The script prints one line. Report it to the user in one line, and retry at most once.

| Message | What to tell the user |
|---|---|
| `Pillow is required` | Run `pip install pillow`. |
| `the viewer pane did not start` | The image was saved. The pane needs Windows Terminal, and PowerShell must be allowed to run scripts. `--open` tries again. |
| `file not found` / `cannot open ... as an image` | Check the path or the file type. |
| `Windows Terminal (wt.exe) not found` | The plugin only works in Windows Terminal on Windows. |

If a pasted image did not appear, check `%TEMP%\claude-show-image\hook.log`. If the message
gives the pasted file's path, show it with `--source user`, since the user pasted it.

## Pane keys (only to answer questions)

Up/Down or mouse wheel: move the selection. PgDn / PgUp or Space / B: move it three. Home / End: first / last.
Enter: open the selected image, focus stays in the terminal. Ctrl+Enter: open it and switch to the image viewer. 1-9: open that image (the top nine) in the default image viewer. Ctrl+Click a name: open the file.
Del: remove the selected image from the pane (the original file stays).
Ctrl+C in the pane, or asking Claude: close the pane.
