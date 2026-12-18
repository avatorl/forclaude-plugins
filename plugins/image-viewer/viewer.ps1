<#
  viewer.ps1 - image viewer pane for show_image.py

  Runs inside a Windows Terminal pane. Draws the image stack that show_image.py
  writes to <StateDir>\items.json as Sixel graphics, newest on top, and redraws
  whenever that file changes.

  Keys:  Up/Down or mouse wheel  move the selection (marked ">") one image
         PgDn / PgUp, Space / B  move the selection three images down / up
         Home / End              first / last image
         Del                     remove the selected image from the pane (the original file stays)
         Enter                   open the selected image in the default image viewer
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

function Write-Heartbeat {
  try { [IO.File]::WriteAllText($heartbeat, [DateTime]::UtcNow.ToString('o')) } catch {}
}

function Remove-Selected {
  # Del: take the selected image out of the pane. show_image.py (which owns the stack and its
  # lock) deletes the pane's Sixel copy; the original image file is never touched.
  if (-not $PyExe -or -not $ShowPy -or $script:items.Count -eq 0) { return }
  $src = [string]$script:items[$script:sel].src
  if (-not $src) { return }
  $script:keepSel = $true                     # stay at the same position after the stack reloads
  $oldSession = $env:WT_SESSION
  $env:WT_SESSION = Split-Path -Leaf $StateDir  # this pane's own id would point at another folder
  try { & $PyExe $ShowPy --remove $src | Out-Null } catch {}
  $env:WT_SESSION = $oldSession
}

function Write-Selection {
  # Tell show_image.py (and so Claude) which image is selected: --selected reads this file.
  try {
    if ($script:items.Count -eq 0) { Remove-Item -LiteralPath $selectedPath -ErrorAction SilentlyContinue; return }
    $it = $script:items[$script:sel]
    $json = ConvertTo-Json -Compress -InputObject ([ordered]@{ number = $script:sel + 1; name = [string]$it.name; src = [string]$it.src })
    [IO.File]::WriteAllText($selectedPath, $json, (New-Object Text.UTF8Encoding($false)))
  } catch {}
}

function Write-Geometry {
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
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
'@ -ErrorAction Stop
} catch { $wtPid = 0 }

function Restore-TerminalFocus {
  if (-not $wtPid -or (Test-Path -LiteralPath (Join-Path $ConfigDir 'focusback.off'))) { return }
  try {
    $h = (Get-Process -Id $wtPid -ErrorAction Stop).MainWindowHandle
    if ($h -eq [IntPtr]::Zero) { return }
    if ([ShowImageWin32]::IsIconic($h)) { [void][ShowImageWin32]::ShowWindow($h, 9) }   # SW_RESTORE
    # Windows only lets the process that produced the last input take the foreground,
    # so tap Alt first (the standard workaround), then activate the terminal window.
    [ShowImageWin32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [ShowImageWin32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [void][ShowImageWin32]::SetForegroundWindow($h)
  } catch {}
}

function Open-Item([int]$index) {
  if ($index -ge $script:items.Count) { return }
  $src = [string]$script:items[$index].src
  if (-not $src -or -not (Test-Path -LiteralPath $src -PathType Leaf)) { return }
  # Only ever hand image files to the shell's default handler.
  if ($imageExts -notcontains [IO.Path]::GetExtension($src).ToLowerInvariant()) { return }
  try { Start-Process -FilePath $src -ErrorAction Stop } catch { return }
  Start-Sleep -Milliseconds 900          # let the image viewer appear before taking focus back
  Write-Heartbeat
  Restore-TerminalFocus
}

# --- the stack ----------------------------------------------------------------------

$items = @()

function Read-Items {
  # Returns $false on a read error (e.g. mid-write) so the caller retries on the next tick.
  try {
    $raw  = [IO.File]::ReadAllText($itemsPath, [Text.Encoding]::UTF8)
    $data = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
    $script:items = @($data.items | Where-Object { $_ -and $_.six })
    return $true
  } catch { return $false }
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
  $used = 6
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
  # Images from $top down, as many as fit above the four footer lines (at least one).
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
  $used  = 6                      # two blank lines and the four footer lines
  $shown = $script:top - 1
  $out   = [Console]::Out
  $row   = 1                      # screen row (1-based) where the next image starts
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
    $out.Write("${e}[${bold}${color}m${mark}[$($i + 1)] ${e}]8;;$($it.uri)${e}\$($it.name)${e}]8;;${e}\${e}[0m`r`n")
    $used += $need
    $row = $capRow + 1
    $shown = $i
  }
  # Footer, 4 rows, kept within 29 columns for the default pane. Key labels are light grey,
  # descriptions dark grey (incl. the [N] after open/delete), the selected number green (pasted) or blue (agent):
  #   13-15 of 26 | selected: [14]
  #   up down PgUp PgDn Home End
  #   1-9 open | Enter open [14]
  #   Del delete [14] | ^C close
  $out.Write("`r`n`r`n")                       # two blank lines above the footer
  $dim = "${e}[90m"; $key = "${e}[38;5;248m"; $off = "${e}[0m"
  $arrows = "$([char]0x2191) $([char]0x2193)"    # up and down arrow characters (file stays ASCII)
  if ($n -gt 0) {
    $selIt = $list[$script:sel]
    if ($selIt.source -eq 'user') { $selColor = '92' } else { $selColor = '96' }   # same as the selected caption
    $label = 'selected: '
    $plainText = "$($script:top + 1)-$($shown + 1) of $n | ${label}[$($script:sel + 1)]"
    if ($plainText.Length -gt [Console]::WindowWidth) { $label = '' }     # three-digit numbers: drop the word
    $out.Write("${dim}$($script:top + 1)-$($shown + 1) of $n | ${label}${e}[${selColor}m[$($script:sel + 1)]${off}`r`n")
  } else {
    $out.Write("${dim}0 of 0${off}`r`n")
  }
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
    while ([Console]::KeyAvailable) {
      $k = [Console]::ReadKey($true)
      switch ($k.Key) {
        'DownArrow' { $sel++ }
        'UpArrow'   { $sel-- }
        'PageDown'  { $sel += 3 }
        'PageUp'    { $sel -= 3 }
        'Spacebar'  { $sel += 3 }
        'Home'      { $sel = 0 }
        'End'       { $sel = $items.Count - 1 }
        'Enter'     { Open-Item $sel }
        'Delete'    { Remove-Selected }
        default {
          $c = [string]$k.KeyChar
          if ($c -eq 'b') { $sel -= 3 }
          elseif ($c -match '^[1-9]$') { Open-Item ([int]$c - 1) }
        }
      }
      $dirty = $true
    }

    # Pane resized: redraw, and tell show_image.py the new width.
    $sizeNow = "$([Console]::WindowWidth)x$([Console]::WindowHeight)"
    if ($sizeNow -ne $lastSize) { $lastSize = $sizeNow; Write-Geometry; $dirty = $true }

    if ($dirty) { $dirty = $false; Draw; Write-Selection }
    Start-Sleep -Milliseconds 150
  }
} finally {
  # Leave the terminal as we found it, and tell show_image.py we are gone.
  [Console]::Out.Write("${e}[0m${e}[?1007l${e}[?1049l")
  try { [Console]::CursorVisible = $true } catch {}
  Remove-Item -LiteralPath $heartbeat, $geometry, $selectedPath -ErrorAction SilentlyContinue
}
