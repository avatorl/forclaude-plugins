<#
  viewer.ps1 - image viewer pane for show_image.py

  Runs inside a Windows Terminal pane. Draws the image stack that show_image.py
  writes to <StateDir>\items.json as Sixel graphics, newest on top, and redraws
  whenever that file changes.

  Keys:  Up/Down or mouse wheel  move the selection (marked ">") one image
         PgDn / PgUp, Space / B  move the selection three images down / up
         Home / End              first / last image
         Del                     remove the selected image from the pane (the original file stays)
         Enter                   open the selected image in the default image viewer; focus stays here
         Ctrl+Enter              the same, but switch to the image viewer
         1-9                     open image 1-9 (the top nine) in the default image viewer
         Ctrl+C                  close the pane

  Files in StateDir (one folder per Claude Code terminal pane):
    items.json   the stack (written by show_image.py)
    heartbeat    touched every second so show_image.py knows the pane is alive
    geometry     "<columns> <cell width px>", so show_image.py can fit images to the pane
    launching    written by show_image.py when it opens the pane; removed once running
    selected.json the image selected in the pane (read by "show_image.py --selected")
    close.flag   created by "show_image.py --close"; the viewer exits

  Optional settings in ConfigDir (shared by all panes):
    cellh.txt     text row height in pixels, if the automatic guess is off
    focusback.off do not return focus to the terminal after opening an image
    hints.off     hide the three key-hint rows of the footer (the status row stays);
                  created and removed by "show_image.py --footer off|on"

  Safety: the viewer only draws img_<n>.six files from its own StateDir, strips control
  characters from names and links before printing them, hands only image files to Windows
  (Enter, 1-9), and never deletes anything itself (Del asks show_image.py, which only removes
  the pane's own copy).

  Keep this file ASCII only: Windows PowerShell 5.1 reads scripts without a BOM as ANSI.
#>
param(
  [Parameter(Mandatory = $true)][string]$StateDir,
  [string]$ConfigDir = (Split-Path -Parent $StateDir),
  [string]$PyExe = '',        # python and show_image.py, so Del can remove an image from the stack
  [string]$ShowPy = ''
)

# A display loop must not die or print errors into the picture on a transient file error;
# everything that can fail is wrapped in try/catch below.
$ErrorActionPreference = 'SilentlyContinue'

$e          = [char]27
$itemsPath  = Join-Path $StateDir 'items.json'
$heartbeat  = Join-Path $StateDir 'heartbeat'
$geometry   = Join-Path $StateDir 'geometry'
$launching  = Join-Path $StateDir 'launching'
$closeFlag  = Join-Path $StateDir 'close.flag'
$selectedPath = Join-Path $StateDir 'selected.json'
$imageExts  = @('.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.tif', '.tiff', '.ico')
$hintsOffPath = Join-Path $ConfigDir 'hints.off'   # option: hide the key-hint rows of the footer
$stateFull  = [IO.Path]::GetFullPath($StateDir).TrimEnd('\') + '\'

# True when the user switched the footer's key hints off.
function Test-HintsOff { return (Test-Path -LiteralPath $hintsOffPath) }

# Title shown on the pane's top row: "Image viewer v<version>" (version from plugin.json).
$viewerVersion = ''
try { $viewerVersion = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '.claude-plugin\plugin.json') | ConvertFrom-Json).version } catch {}

function Get-FooterRows {
  # Rows kept free below the images: two blank lines + the status row, plus the three
  # key-hint rows unless the user switched them off ("show_image.py --footer off").
  if (Test-HintsOff) { return 4 } else { return 7 }   # +1: the title row at the top
}

function Get-Printable([string]$text) {
  # items.json is our own file, but never let it put control characters (escape sequences)
  # on the terminal: strip C0 and C1 controls before printing a name or a link.
  return ($text -replace '[\x00-\x1F\x7F-\x9F]', '')
}

function Write-Heartbeat {
  # Tells show_image.py that this pane is still running.
  try { [IO.File]::WriteAllText($heartbeat, [DateTime]::UtcNow.ToString('o')) } catch {}
}

function Remove-Selected {
  # Del: take the selected image out of the pane. show_image.py (which owns the stack and its
  # lock) deletes the pane's Sixel copy; the original image file is never touched.
  if (-not $PyExe -or -not $ShowPy -or $script:sel -lt 0 -or $script:sel -ge $script:items.Count) { return }
  $src = [string]$script:items[$script:sel].src
  if (-not $src) { return }
  $before = $null
  try { $before = [IO.File]::GetLastWriteTimeUtc($itemsPath).Ticks } catch {}
  $oldSession = $env:WT_SESSION
  $env:WT_SESSION = Split-Path -Leaf $StateDir  # this pane's own id would point at another folder
  # "--" ends the options, so no path can be read as one. Output and errors are discarded:
  # anything printed here would land on top of the images.
  try { & $PyExe $ShowPy --remove -- $src 2>&1 | Out-Null } catch {}
  $env:WT_SESSION = $oldSession
  # Keep the selection at the same position, but only if the stack really changed;
  # otherwise the next new image would not jump to the top as it should.
  $after = $null
  try { $after = [IO.File]::GetLastWriteTimeUtc($itemsPath).Ticks } catch {}
  $script:keepSel = ($after -ne $before)
}

function Write-Selection {
  # Tell show_image.py (and so Claude) which image is selected: --selected reads this file.
  try {
    if ($script:items.Count -eq 0 -or $script:sel -lt 0 -or $script:sel -ge $script:items.Count) {
      Remove-Item -LiteralPath $selectedPath -ErrorAction SilentlyContinue; return
    }
    $it = $script:items[$script:sel]
    $json = ConvertTo-Json -Compress -InputObject ([ordered]@{ number = $script:sel + 1; name = [string]$it.name; src = [string]$it.src })
    [IO.File]::WriteAllText($selectedPath, $json, (New-Object Text.UTF8Encoding($false)))
  } catch {}
}

function Write-Geometry {
  # Tells show_image.py how wide the pane is, so it can shrink images to fit.
  try { [IO.File]::WriteAllText($geometry, "$([Console]::WindowWidth) $cellW") } catch {}
}

# --- startup --------------------------------------------------------------------
# show_image.py's "launching" marker keeps this pane counted as alive until the main
# loop runs, so it is removed only there. A close.flag is NOT removed here: one written
# while the pane was starting must still close it.

Write-Heartbeat
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}   # file names may be non-ASCII
try { [Console]::CursorVisible = $false } catch {}

# Alternate screen: no scrollback to get in the way. Mode 1007 ("alternate scroll"):
# the terminal sends Up/Down keys for the mouse wheel, handled like the arrow keys.
[Console]::Out.Write("${e}[?1049h${e}[?1007h")

# --- cell size in pixels: decides how many rows an image covers and how wide it may be ---
# Windows Terminal draws Sixel on a virtual 10 x 20 px cell, the defaults below.

$cellH = 20
$cellW = 10
try {
  # CSI 16 t asks for the cell size; a terminal that supports it answers ESC [ 6 ; H ; W t
  [Console]::Out.Write("${e}[16t")
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $reply = ''
  while ($sw.ElapsedMilliseconds -lt 400) {
    if ([Console]::KeyAvailable) {
      $reply += [Console]::ReadKey($true).KeyChar
      if ($reply -match '\[6;(\d+);(\d+)t') { $cellH = [int]$Matches[1]; $cellW = [int]$Matches[2]; break }
    } else { Start-Sleep -Milliseconds 20 }
  }
} catch {}
$cellOverride = Join-Path $ConfigDir 'cellh.txt'
if (Test-Path -LiteralPath $cellOverride) {
  try { $cellH = [int]((Get-Content -LiteralPath $cellOverride -TotalCount 1).Trim()) } catch {}
}
if ($cellH -lt 8 -or $cellH -gt 200) { $cellH = 20 }
if ($cellW -lt 4 -or $cellW -gt 100) { $cellW = 10 }
# A late reply must not be read as key presses (its digits would open images).
Start-Sleep -Milliseconds 150
while ([Console]::KeyAvailable) { [void][Console]::ReadKey($true) }

# show_image.py waits for this file before it encodes the first image.
Write-Geometry
Write-Heartbeat

# --- returning focus after an image opens in an external viewer --------------------

# Find the Windows Terminal process hosting this pane by walking up the parent chain.
$wtPid = 0
try {
  $p = $PID
  for ($n = 0; $n -lt 8; $n++) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$p" -ErrorAction Stop
    if (-not $proc) { break }
    if ($proc.Name -eq 'WindowsTerminal.exe') { $wtPid = [int]$proc.ProcessId; break }
    $p = $proc.ParentProcessId
  }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ShowImageWin32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int pid);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
'@ -ErrorAction Stop
} catch { $wtPid = 0 }

function Set-ActiveWindow([IntPtr]$h) {
  # Brings a window to the front and makes it the one that receives the keyboard.
  try {
    if ($h -eq [IntPtr]::Zero) { return }
    if ([ShowImageWin32]::IsIconic($h)) { [void][ShowImageWin32]::ShowWindow($h, 9) }   # SW_RESTORE
    # Windows only lets the process that produced the last input take the foreground,
    # so tap Alt first (the standard workaround), then activate the window.
    [ShowImageWin32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [ShowImageWin32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [void][ShowImageWin32]::SetForegroundWindow($h)
  } catch {}
}

function Restore-TerminalFocus {
  # Makes the terminal the active window again after an image opened in another program.
  if (-not $wtPid -or (Test-Path -LiteralPath (Join-Path $ConfigDir 'focusback.off'))) { return }
  try { Set-ActiveWindow (Get-Process -Id $wtPid -ErrorAction Stop).MainWindowHandle } catch {}
}

function Switch-ToImageViewer([string]$src, [IntPtr]$before) {
  # Ctrl+Enter: makes sure the image viewer is the active window. Usually it already is, because
  # a newly opened program comes to the front by itself. One that was already running may stay
  # behind; then look for a window with the image's file name in its title, for up to 3 seconds.
  $name = [IO.Path]::GetFileNameWithoutExtension($src)
  for ($n = 0; $n -lt 15; $n++) {
    try {
      # Another window came to the front: that is the image viewer, so there is nothing to do.
      if ([ShowImageWin32]::GetForegroundWindow() -ne $before) { return }
      $found = Get-Process | Where-Object {
        $_.Id -ne $wtPid -and $_.MainWindowHandle -ne $before -and
        $_.MainWindowTitle.IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0
      } | Select-Object -First 1
      if ($found) { Set-ActiveWindow $found.MainWindowHandle; return }
    } catch { return }
    Start-Sleep -Milliseconds 200
    Write-Heartbeat
  }
}

function Open-Item([int]$index, [bool]$switchToViewer = $false) {
  # Enter or 1-9: opens an image full size in the default image viewer and returns to the terminal.
  # Ctrl+Enter ($switchToViewer): opens it and leaves the image viewer as the active window.
  # A negative index would wrap around to the end of the list in PowerShell: refuse it.
  if ($index -lt 0 -or $index -ge $script:items.Count) { return }
  $src = [string]$script:items[$index].src
  if (-not $src -or -not (Test-Path -LiteralPath $src -PathType Leaf)) { return }
  # Only ever hand image files to the shell's default handler.
  if ($imageExts -notcontains [IO.Path]::GetExtension($src).ToLowerInvariant()) { return }
  $before = [IntPtr]::Zero
  if ($switchToViewer) {
    # Remember the active window, and let any program (-1) come to the front.
    try { $before = [ShowImageWin32]::GetForegroundWindow(); [void][ShowImageWin32]::AllowSetForegroundWindow(-1) } catch {}
  }
  try { Start-Process -FilePath $src -ErrorAction Stop } catch { return }
  Start-Sleep -Milliseconds 900          # let the image viewer appear before taking focus back
  Write-Heartbeat
  if ($switchToViewer) { Switch-ToImageViewer $src $before } else { Restore-TerminalFocus }
}

# --- the stack ----------------------------------------------------------------------

$items = @()

function Test-OwnSixel([string]$path) {
  # Only draw Sixel files from this pane's own state folder: their bytes go straight to the
  # terminal, so a damaged items.json must not point the viewer at any other file.
  try {
    $full = [IO.Path]::GetFullPath($path)
    return $full.StartsWith($stateFull, [StringComparison]::OrdinalIgnoreCase) -and
           ([IO.Path]::GetFileName($full) -match '^img_\d+\.six$')
  } catch { return $false }
}

function Read-Items {
  # Returns $false on a read error (e.g. mid-write) so the caller retries on the next tick.
  try {
    $raw  = [IO.File]::ReadAllText($itemsPath, [Text.Encoding]::UTF8)
    $data = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
    $script:items = @($data.items | Where-Object { $_ -and $_.six -and (Test-OwnSixel ([string]$_.six)) })
    return $true
  } catch { return $false }
}

function Limit-Selection {
  # Keep $sel inside the list after every key, before anything uses it (Enter, Del).
  if ($script:sel -gt $script:items.Count - 1) { $script:sel = $script:items.Count - 1 }
  if ($script:sel -lt 0) { $script:sel = 0 }
}

function Get-Layout([object]$it) {
  # Rows an image takes, and the blank bands pushed above it so it sits right above its caption.
  $h = [int]$it.h
  $imgRows = [Math]::Ceiling($h / $cellH)
  $pad = [Math]::Floor(($imgRows * $cellH - $h) / 6)
  if ($pad -lt 1) { $imgRows++; $pad = [Math]::Floor(($imgRows * $cellH - $h) / 6) }
  return @($imgRows, $pad)
}

function Get-LastShown([int]$from) {
  # Index of the last image that fits when drawing starts at $from (at least $from itself).
  $rows = [Console]::WindowHeight
  $used = Get-FooterRows
  $last = $from
  for ($i = $from; $i -lt $script:items.Count; $i++) {
    $need = (Get-Layout $script:items[$i])[0] + 1
    if (($used + $need) -gt $rows -and $i -gt $from) { break }
    $used += $need
    $last = $i
  }
  return $last
}

function Draw {
  # Images from $top down, as many as fit above the footer (at least one).
  # The selected image ($sel) is always kept in view; its caption is marked with ">".
  $list = $script:items
  $n = $list.Count
  if ($script:sel -gt $n - 1) { $script:sel = $n - 1 }
  if ($script:sel -lt 0) { $script:sel = 0 }
  if ($script:top -gt $script:sel) { $script:top = $script:sel }
  while ($script:top -lt $script:sel -and (Get-LastShown $script:top) -lt $script:sel) { $script:top++ }
  if ($script:top -lt 0) { $script:top = 0 }
  Clear-Host
  $rows  = [Console]::WindowHeight
  $hintsOff = Test-HintsOff
  $used  = Get-FooterRows         # rows taken so far: the footer's are reserved up front
  $shown = $script:top - 1
  $out   = [Console]::Out
  $row   = 2                      # screen row (1-based) where the next image starts (row 1 = title)
  $out.Write("${e}[90mavatorl's image viewer v${viewerVersion}${e}[0m`r`n")
  if ($n -eq 0) { $out.Write("${e}[90mNo images yet${e}[0m`r`n") }
  for ($i = $script:top; $i -lt $n; $i++) {
    $it = $list[$i]
    try { $sixel = [IO.File]::ReadAllText([string]$it.six) } catch { continue }
    # Rows for the image, and blank space above it: the image is pushed down by whole
    # Sixel bands (6 px) so it sits at the bottom of its rows, right above its caption,
    # with at least one band of space between it and the caption above.
    $lay = Get-Layout $it
    $imgRows = $lay[0]
    $pad = $lay[1]
    $need = $imgRows + 1                                   # image rows + caption row
    if (($used + $need) -gt $rows -and $i -gt $script:top) { break }
    # A "-" right after the raster attributes moves down one band before any pixels.
    $sixel = [regex]::Replace($sixel, '^(\x1bPq"[0-9;]+)', ('$1' + ('-' * $pad)))
    $out.Write($sixel)
    # Where the terminal leaves the cursor after a Sixel image depends on how the image's
    # last 6-pixel band meets the text rows. Put the caption on the row right below the
    # image explicitly, so it neither covers the image nor leaves a gap.
    $capRow = $row + $imgRows
    if ($capRow -le $rows) { $out.Write("${e}[${capRow};1H") } else { $out.Write("`r`n") }
    # Caption "[n] name". Its colour says who added the image: green = pasted by the user,
    # blue = shown by the agent. The name is an OSC 8 hyperlink to the original file,
    # so Ctrl+Click opens it. The selected image gets a bold "> " marker and bold text.
    if ($it.source -eq 'user') { $color = '32' } else { $color = '94' }
    if ($i -eq $script:sel) {
      # Selected: a brighter version of the caption colour (bright green / bright cyan), bold.
      if ($it.source -eq 'user') { $color = '92' } else { $color = '96' }
      $mark = "${e}[1m> "; $bold = '1;'
    } else { $mark = '  '; $bold = '' }
    $uri  = Get-Printable ([string]$it.uri)
    $name = Get-Printable ([string]$it.name)
    $out.Write("${e}[${bold}${color}m${mark}[$($i + 1)] ${e}]8;;${uri}${e}\${name}${e}]8;;${e}\${e}[0m`r`n")
    $used += $need
    $row = $capRow + 1
    $shown = $i
  }
  # Footer, 4 rows, kept within 29 columns (the default 20% pane). Key labels are light grey,
  # descriptions dark grey (incl. the [N] after open/delete). The selected number in row 1
  # has the selected caption's colour: bright green (pasted) or bright cyan (shown by Claude).
  #   13-15 of 26 | selected: [14]
  #   up down PgUp PgDn Home End
  #   1-9 open | Enter open [14]
  #   Del delete [14] | ^C close
  # Pin the footer to the bottom of the pane: its last row is the pane's last row, whatever
  # the images above it are (1 row with hints off, 4 rows with hints on).
  if ($hintsOff) { $footerH = 1 } else { $footerH = 4 }
  $footerRow = [Math]::Max(1, $rows - $footerH + 1)
  $out.Write("${e}[${footerRow};1H")
  $dim = "${e}[90m"; $key = "${e}[38;5;248m"; $off = "${e}[0m"
  $arrows = "$([char]0x2191) $([char]0x2193)"    # up and down arrow characters (file stays ASCII)
  if ($n -gt 0) {
    $selIt = $list[$script:sel]
    if ($selIt.source -eq 'user') { $selColor = '92' } else { $selColor = '96' }   # same as the selected caption
    $label = 'selected: '
    $plainText = "$($script:top + 1)-$($shown + 1) of $n | ${label}[$($script:sel + 1)]"
    if ($plainText.Length -gt [Console]::WindowWidth) { $label = '' }     # three-digit numbers: drop the word
    $out.Write("${dim}$($script:top + 1)-$($shown + 1) of $n | ${label}${e}[${selColor}m[$($script:sel + 1)]${off}")
  } else {
    $out.Write("${dim}0 of 0${off}")
  }
  if ($hintsOff) { return }          # option "hints off": only the status row above stays
  $out.Write("`r`n")
  $out.Write("${key}$arrows PgUp PgDn Home End${off}`r`n")
  if ($n -gt 0) { $openSel = " [$($script:sel + 1)]" } else { $openSel = '' }
  $out.Write("${key}1-9${dim} open | ${key}Enter${dim} open${openSel}${off}`r`n")
  $out.Write("${key}Del${dim} delete${openSel} | ${key}^C${dim} close${off}")
}

# --- main loop ------------------------------------------------------------------------

$top       = 0
$sel       = 0
$keepSel   = $false
$lastStamp = $null
$lastSize  = ''
$lastHintsOff = Test-HintsOff
$dirty     = $true
$beat      = [Diagnostics.Stopwatch]::StartNew()

Write-Heartbeat
Remove-Item -LiteralPath $launching -ErrorAction SilentlyContinue   # running now

try {
  while ($true) {
    # "show_image.py --close" (from Claude's pane) asks us to exit.
    if (Test-Path -LiteralPath $closeFlag) {
      Remove-Item -LiteralPath $closeFlag -ErrorAction SilentlyContinue
      break
    }
    if ($beat.ElapsedMilliseconds -ge 1000) { Write-Heartbeat; $beat.Restart() }

    # Reload the stack when show_image.py replaces items.json; a new image is #1.
    $stamp = $null
    try { $stamp = [IO.File]::GetLastWriteTimeUtc($itemsPath).Ticks } catch {}
    if ($stamp -and $stamp -ne $lastStamp -and (Read-Items)) {
      $lastStamp = $stamp
      if ($keepSel) { $keepSel = $false } else { $top = 0; $sel = 0 }
      $dirty = $true
    }

    # Keys. The mouse wheel arrives as Up/Down (mode 1007). Ctrl+C ends the script.
    # Several keys can arrive in one tick (fast wheel, held key): the selection is clamped
    # before each one, so Enter or Del never act on an index outside the list.
    # The pane is drawn again only if the selection moved, so a key that does nothing does not
    # make the images flicker. After Del the loop ends: the remaining keys wait until the
    # shortened list is loaded, or a quick second Del would aim at the image already removed.
    $selBefore = $sel
    $reload = $false
    while (-not $reload -and [Console]::KeyAvailable) {
      $k = [Console]::ReadKey($true)
      Limit-Selection
      switch ($k.Key) {
        'DownArrow' { $sel++ }
        'UpArrow'   { $sel-- }
        'PageDown'  { $sel += 3 }
        'PageUp'    { $sel -= 3 }
        'Spacebar'  { $sel += 3 }
        'Home'      { $sel = 0 }
        'End'       { $sel = $items.Count - 1 }
        'Enter'     { Open-Item $sel (($k.Modifiers -band [ConsoleModifiers]::Control) -ne 0) }
        'Delete'    { Remove-Selected; $reload = $true }
        default {
          $c = [string]$k.KeyChar
          if ($c -eq 'b') { $sel -= 3 }
          elseif ($c -match '^[1-9]$') { Open-Item ([int]$c - 1) }
        }
      }
      Limit-Selection
    }
    if ($sel -ne $selBefore) { $dirty = $true }

    # Pane resized: redraw, and tell show_image.py the new width.
    $sizeNow = "$([Console]::WindowWidth)x$([Console]::WindowHeight)"
    if ($sizeNow -ne $lastSize) { $lastSize = $sizeNow; Write-Geometry; $dirty = $true }

    # The key-hint option can change while the pane runs ("show_image.py --footer on|off").
    $hintsNow = Test-HintsOff
    if ($hintsNow -ne $lastHintsOff) { $lastHintsOff = $hintsNow; $dirty = $true }

    if ($dirty) { $dirty = $false; Draw; Write-Selection }
    Start-Sleep -Milliseconds 150
  }
} finally {
  # Leave the terminal as we found it, and tell show_image.py we are gone.
  [Console]::Out.Write("${e}[0m${e}[?1007l${e}[?1049l")
  try { [Console]::CursorVisible = $true } catch {}
  Remove-Item -LiteralPath $heartbeat, $geometry, $selectedPath -ErrorAction SilentlyContinue
}
