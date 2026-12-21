"""Show images in a Windows Terminal side pane, drawn with Sixel graphics.

Claude Code strips terminal graphics escape sequences from command output, so
images cannot be drawn inline. This script keeps a small stack of images and
shows it in its own Windows Terminal pane (viewer.ps1), which writes the Sixel
data straight to the terminal.

Usage:
    python show_image.py <image> [--source user|agent] [--name TEXT]   add an image as #1
    python show_image.py --open            open the pane with the current stack
    python show_image.py --close           close the pane
    python show_image.py --clear           empty the stack
    python show_image.py --list            print every image in the pane, #1 = newest
    python show_image.py --selected        print the image selected in the pane
    python show_image.py --view [N]        open the selected image (or #N) in the default viewer
    python show_image.py --footer on|off   show or hide the footer's key-hint rows (option)
    python show_image.py --remove <image>  take one image out of the pane (the file stays)

Behaviour:
    * Up to MAX_ITEMS (100) images, newest on top as #1; the oldest falls off when a new
      one is added. In the pane, keys 1-9 open the top nine; Enter opens the selection.
    * Adding an image that is already in the stack moves it to the top.
    * The original image files are only ever read. The script deletes nothing but its own
      Sixel copies (img_<n>.six) inside this pane's state folder.
    * One pane at most: if the viewer is running it is updated, otherwise a
      new split pane opens next to the current one and focus returns to it.
    * Images are shrunk to fit the pane's real width, so nothing is cut off.
    * Safe to run concurrently (a lock file serialises updates).

Each Windows Terminal pane running Claude Code (identified by WT_SESSION) has its own
stack and viewer in %TEMP%\\claude-show-image\\<WT_SESSION>; shared settings live in
%TEMP%\\claude-show-image. Exit code 0 on success, 1 on error (one line on stderr),
2 on bad arguments.
"""
from __future__ import annotations

import sys

if sys.platform != "win32":
    sys.exit("show_image: Windows only (it draws in a Windows Terminal pane)")

import argparse
import json
import msvcrt
import os
import re
import shutil
import subprocess
import tempfile
import time
import unicodedata
import warnings
from contextlib import contextmanager
from pathlib import Path

try:
    from PIL import Image, ImageOps
except ImportError:  # pragma: no cover - environment problem, reported plainly
    sys.exit("show_image: Pillow is required (pip install pillow)")

# --- configuration -----------------------------------------------------------

HERE = Path(__file__).resolve().parent
VIEWER_PS1 = HERE / "viewer.ps1"
ROOT = Path(tempfile.gettempdir()) / "claude-show-image"   # shared settings and hook.log


def _session_key() -> str:
    """One stack and one viewer per terminal pane running Claude Code.

    Windows Terminal gives every pane a WT_SESSION GUID that child processes (Claude Code,
    its hooks and tools) inherit, so images from one Claude session never land in the
    viewer of another window. Only a well-formed GUID is used, so it is safe as a folder name.
    """
    v = os.environ.get("WT_SESSION", "")
    return v.lower() if re.fullmatch(r"[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}", v) else "default"


SESSION = _session_key()
STATE = ROOT / SESSION
ITEMS = STATE / "items.json"
HEARTBEAT = STATE / "heartbeat"      # touched every second by a running viewer
GEOMETRY = STATE / "geometry"        # "<columns> <cell width px>", written by the viewer
LAUNCHING = STATE / "launching"      # set while a new pane is starting up
CLOSE_FLAG = STATE / "close.flag"    # asks the viewer to exit
SELECTED = STATE / "selected.json"   # the image selected in the pane, written by the viewer
LOCK = STATE / "lock"

MAX_ITEMS = 100                      # the oldest image falls off beyond this
MAX_FILE_BYTES = 50 * 1024 * 1024    # refuse larger files outright
HEARTBEAT_MAX_AGE = 5.0              # seconds; older means the viewer is gone
LAUNCH_GRACE = 15.0                  # seconds a starting pane counts as alive
READY_WAIT = 10.0                    # seconds to wait for a new viewer to report in
ORPHAN_AGE = 120.0                   # seconds before unreferenced files are removed
STALE_SESSION_AGE = 3 * 24 * 3600    # stacks of panes unused this long are deleted
TRANSPARENT_BG = (48, 48, 48)        # what transparent pixels are drawn on

# Pillow 9.1 moved these constants into enums; fall back for older versions.
_LANCZOS = getattr(Image, "Resampling", Image).LANCZOS
_FLOYD = getattr(Image, "Dither", Image).FLOYDSTEINBERG

# Turn Pillow's decompression-bomb warning into an error: never expand huge images.
warnings.simplefilter("error", Image.DecompressionBombWarning)

# Sixel encodes 6 vertical pixels per character as chr(63 + bits).
_SIXEL_TABLE = bytes((63 + i) if i < 64 else 63 for i in range(256))
_RUN = re.compile(rb"(.)\1{3,}")     # 4+ repeats are shorter as "!<count><char>"


class ShowImageError(Exception):
    """A problem worth reporting to the caller in one line."""


# --- small file helpers ----------------------------------------------------------

def remove_quietly(path: str | Path) -> None:
    """Delete one of the script's own files; a file that is missing or in use is ignored."""
    try:
        os.remove(path)
    except OSError:
        pass


_SIX_NAME = re.compile(r"img_\d+\.six")


def remove_six(path: object) -> None:
    """Delete one of this pane's Sixel copies.

    The path comes from items.json. It is only trusted if it names an img_<n>.six file
    directly inside this pane's state folder, so a damaged or edited items.json can never
    make the script delete anything else (least of all the user's original images).
    """
    try:
        p = Path(str(path))
        if _SIX_NAME.fullmatch(p.name) and os.path.normcase(str(p.parent.resolve())) == os.path.normcase(str(STATE.resolve())):
            remove_quietly(p)
    except (OSError, ValueError):
        pass


def _mtime(path: Path) -> float:
    """Modification time, or 0.0 if the file does not exist."""
    try:
        return path.stat().st_mtime
    except OSError:
        return 0.0


def same_file_key(path: object) -> str:
    """A path in the form used to compare images: Windows paths ignore upper and lower case."""
    return os.path.normcase(str(path))


def _fresh(path: Path, max_age: float) -> bool:
    """True if the file was written less than max_age seconds ago."""
    return time.time() - _mtime(path) < max_age


# --- state file locking --------------------------------------------------------

@contextmanager
def state_lock(timeout: float = 30.0):
    """Serialise all state changes, so parallel runs (e.g. several pastes) cannot race.

    The lock is held while a new pane starts (up to READY_WAIT), so a second run waits
    for it instead of opening a second pane.
    """
    f = open(LOCK, "a+b")
    deadline = time.monotonic() + timeout
    try:
        while True:
            try:
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() > deadline:
                    raise ShowImageError("timed out waiting for another show_image run")
                time.sleep(0.05)
        yield
    finally:
        try:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
        except OSError:
            pass
        f.close()


# --- the image stack -------------------------------------------------------------

def load_items() -> list[dict]:
    """Read the stack; a missing or damaged file counts as empty."""
    try:
        data = json.loads(ITEMS.read_text(encoding="utf-8"))
        items = data["items"]
    except (OSError, ValueError, KeyError, TypeError):
        return []
    return [it for it in items if isinstance(it, dict) and it.get("six")] if isinstance(items, list) else []


def save_items(items: list[dict]) -> None:
    """Write atomically: the viewer reloads when this file's timestamp changes."""
    tmp = ITEMS.with_suffix(".tmp")
    tmp.write_text(json.dumps({"version": 2, "items": items}), encoding="utf-8")
    os.replace(tmp, ITEMS)


def prune(items: list[dict]) -> None:
    """Delete Sixel files no longer in the stack, and stacks of panes unused for days."""
    keep = {os.path.normcase(str(it.get("six", ""))) for it in items}
    now = time.time()
    for p in STATE.glob("img_*.six"):
        # The age check spares a file another run has just written but not yet listed.
        if os.path.normcase(str(p)) not in keep and now - _mtime(p) > ORPHAN_AGE:
            remove_quietly(p)
    for d in ROOT.iterdir():
        if d.is_dir() and d != STATE:
            newest = max(_mtime(d), _mtime(d / "items.json"), _mtime(d / "heartbeat"))
            if now - newest > STALE_SESSION_AGE:
                # WARNING: deletes a whole folder. Only folders directly inside this plugin's own
                # %TEMP%\\claude-show-image, holding Sixel copies and state, never originals.
                shutil.rmtree(d, ignore_errors=True)


# --- image preparation and Sixel encoding -----------------------------------------

def clean_name(name: str, limit: int = 40) -> str:
    """Make a file name safe to print in the pane, and shorten it.

    Removes control characters (Cc: they could inject terminal escape sequences) and
    format characters (Cf: bidi overrides could make a name look like another one).
    """
    name = "".join(ch for ch in name if unicodedata.category(ch) not in ("Cc", "Cf"))
    return name if len(name) <= limit else name[: limit - 1] + "\u2026"


def prepare(path: Path, max_w: int, max_h: int) -> Image.Image:
    """Open an image safely and return an RGB copy that fits max_w x max_h."""
    try:
        size = path.stat().st_size
    except OSError as exc:
        raise ShowImageError(f"cannot read {path}: {exc.strerror}") from None
    if size > MAX_FILE_BYTES:
        raise ShowImageError(f"{path.name} is larger than {MAX_FILE_BYTES // 2**20} MB")
    try:
        with Image.open(path) as im:
            im.draft("RGB", (max_w * 2, max_h * 2))   # fast reduced JPEG decode
            im.seek(0)                                  # first frame of animations
            im = ImageOps.exif_transpose(im)            # respect camera rotation
            if im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info):
                rgba = im.convert("RGBA")               # draw transparency on a dark grey
                bg = Image.new("RGBA", rgba.size, TRANSPARENT_BG + (255,))
                bg.alpha_composite(rgba)
                im = bg
            im = im.convert("RGB")
            im.thumbnail((max_w, max_h), _LANCZOS)      # only ever shrinks
            return im
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise ShowImageError(f"{path.name} has too many pixels to open safely") from None
    except Exception as exc:  # Pillow raises many types for bad files
        raise ShowImageError(f"cannot open {path.name} as an image ({exc.__class__.__name__})") from None


def to_sixel(im: Image.Image, ncolors: int = 64) -> str:
    """Encode an RGB image as a Sixel string (palette of up to ncolors)."""
    q = im.quantize(colors=ncolors, dither=_FLOYD)
    w, h = q.size
    data = q.tobytes()                      # one palette index per pixel
    pal = (q.getpalette() or []) + [0] * (3 * 256)
    out = ["\x1bPq", f'"1;1;{w};{h}']      # start Sixel, 1:1 pixel aspect, size
    for c in sorted(set(data)):             # define the colours used (RGB in percent)
        r, g, b = pal[3 * c: 3 * c + 3]
        out.append(f"#{c};2;{r * 100 // 255};{g * 100 // 255};{b * 100 // 255}")
    for y0 in range(0, h, 6):               # one band = 6 pixel rows
        # For each colour in the band, one byte per column with a bit per pixel row.
        bands: dict[int, bytearray] = {}
        for k in range(min(6, h - y0)):
            bit = 1 << k
            row = data[(y0 + k) * w: (y0 + k + 1) * w]
            for x, c in enumerate(row):
                band = bands.get(c)
                if band is None:
                    band = bands[c] = bytearray(w)
                band[x] |= bit
        for c in sorted(bands):
            s = bytes(bands[c]).translate(_SIXEL_TABLE)
            s = _RUN.sub(lambda m: b"!%d%c" % (len(m.group(0)), m.group(1)[0]), s)
            out.append(f"#{c}{s.decode('ascii')}$")   # "$" = back to band start
        out.append("-")                                  # "-" = next band
    out.append("\x1b\\")
    return "".join(out)


# --- the viewer pane ------------------------------------------------------------

def pane_alive() -> bool:
    """A viewer counts as alive if its heartbeat is fresh or it is still starting."""
    return _fresh(HEARTBEAT, HEARTBEAT_MAX_AGE) or _fresh(LAUNCHING, LAUNCH_GRACE)


def pane_width_px() -> int | None:
    """Usable image width of the running viewer pane, from the geometry it reports."""
    if not pane_alive():
        return None
    try:
        cols, cell_w = (int(v) for v in GEOMETRY.read_text(encoding="ascii").split()[:2])
    except (OSError, ValueError):
        return None
    width = (cols - 1) * cell_w                # one column spare at the right edge
    return width if width >= 16 else None


def launch_pane(size: float, window: bool) -> None:
    """Open viewer.ps1 in a new split pane (or window) of the current Windows Terminal."""
    wt = shutil.which("wt.exe") or shutil.which("wt")
    if not wt:
        raise ShowImageError("Windows Terminal (wt.exe) not found")
    if not VIEWER_PS1.is_file():
        raise ShowImageError(f"viewer script missing: {VIEWER_PS1}")
    for p in (VIEWER_PS1, STATE, ROOT, sys.executable, Path(__file__).resolve()):
        if ";" in str(p):  # wt treats ";" as its own command separator
            raise ShowImageError(f"path contains ';', which Windows Terminal cannot pass: {p}")
    ps = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
          "-File", str(VIEWER_PS1), "-StateDir", str(STATE), "-ConfigDir", str(ROOT),
          "-PyExe", sys.executable, "-ShowPy", str(Path(__file__).resolve())]
    if window:
        cmd = [wt, "-w", "new"] + ps
    else:
        # "-w 0" = the most recently used window; the standalone ";" starts a second
        # wt command that moves focus back to the pane the user was typing in.
        cmd = [wt, "-w", "0", "split-pane", "-V", "-s", f"{size:.2f}"] + ps + [";", "move-focus", "left"]
    # Mark the pane as starting before it does: the viewer removes the mark once it runs.
    LAUNCHING.write_text(str(time.time()), encoding="ascii")
    try:
        subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, close_fds=True)
    except OSError as exc:
        remove_quietly(LAUNCHING)
        raise ShowImageError(f"could not start Windows Terminal: {exc}") from None


def wait_until_ready(since: float) -> bool:
    """Wait for a new viewer to write its geometry, its first sign of life."""
    deadline = time.monotonic() + READY_WAIT
    while time.monotonic() < deadline:
        if _mtime(GEOMETRY) >= since:
            return True
        time.sleep(0.1)
    return False


def ensure_pane(size: float, window: bool) -> tuple[str, bool]:
    """Make sure this session's viewer runs. Returns (status text, viewer ready)."""
    if pane_alive():
        return "updated the viewer pane", True
    remove_quietly(CLOSE_FLAG)        # a stale flag would close the new pane at once
    since = time.time() - 1.0         # allow for coarse file timestamps
    launch_pane(size, window)
    return "opened the viewer pane", wait_until_ready(since)


def not_started_error(what: str) -> ShowImageError:
    """The error for a pane that never reported in; `what` says what did succeed."""
    return ShowImageError(
        f"{what}, but the viewer pane did not start within {READY_WAIT:.0f} s. "
        "Is Claude Code running in Windows Terminal, and is PowerShell allowed to run scripts?")


# --- commands ---------------------------------------------------------------------

def cmd_add(a: argparse.Namespace) -> str:
    """Add an image as #1: decode and shrink it, encode it as Sixel, update the stack.

    Order matters: the file is decoded before anything else, so a bad file is reported
    without opening a pane; the pane is started (or found) under the lock, so its width is
    known before encoding; and items.json is replaced last, which makes the viewer redraw.
    """
    path = Path(a.image).expanduser()
    try:
        path = path.resolve(strict=True)
    except OSError:
        raise ShowImageError(f"file not found: {a.image}") from None
    if not path.is_file():
        raise ShowImageError(f"not a file: {path}")

    # Decode first, so a bad file is reported before any pane opens.
    im = prepare(path, a.max_width, a.max_height)

    with state_lock():
        status, ready = ensure_pane(a.size, a.window)
        fit = pane_width_px()
        if fit and im.width > fit:                 # narrow pane: shrink so nothing is cut off
            im.thumbnail((fit, a.max_height), _LANCZOS)
        six = STATE / f"img_{time.time_ns()}.six"
        six.write_text(to_sixel(im), encoding="ascii")

        key = same_file_key(path)
        items = []
        for it in load_items():                    # same file again: move it to the top
            if same_file_key(it.get("src", "")) == key:
                remove_six(it["six"])
            else:
                items.append(it)
        items.insert(0, {
            "six": str(six),
            "src": str(path),
            "uri": path.as_uri(),                  # percent-encoded, safe in an OSC 8 link
            "name": clean_name(a.name or path.name),
            "h": im.height,
            "source": a.source,
            "added": time.time(),
        })
        for old in items[MAX_ITEMS:]:              # the oldest falls off
            remove_six(old["six"])
        items = items[:MAX_ITEMS]
        save_items(items)
        prune(items)

    if not ready:                                  # kept in the stack for the next try
        raise not_started_error(f"{path.name} was added")
    return f"{status}: #1 of {len(items)} is {path.name} ({a.source})"


def cmd_open(a: argparse.Namespace) -> str:
    """Open the pane (if it is not running) with the images already in the stack."""
    with state_lock():
        status, ready = ensure_pane(a.size, a.window)
        count = len(load_items())
    if not ready:
        raise not_started_error("tried to open the pane")
    return f"{status} ({count} images)"


def cmd_close(_: argparse.Namespace) -> str:
    """Ask the viewer to exit by creating close.flag; the stack is kept for next time."""
    # A viewer that is still starting picks the flag up as soon as its main loop runs.
    with state_lock():
        if pane_alive():
            CLOSE_FLAG.write_text("", encoding="ascii")
            return "asked the viewer pane to close"
        remove_quietly(CLOSE_FLAG)
        return "no viewer pane is open"


def cmd_clear(_: argparse.Namespace) -> str:
    """Empty the stack and delete its Sixel copies; an open pane shows "No images yet"."""
    with state_lock():
        for it in load_items():
            remove_six(it["six"])
        save_items([])
        prune([])
    return "cleared the image stack"


def selected_item(items: list[dict]) -> tuple[int, dict]:
    """The image selected in the pane (arrows / mouse wheel), as (its number, its entry in items)."""
    if not pane_alive():
        raise ShowImageError("no viewer pane is open")
    try:
        sel = json.loads(SELECTED.read_text(encoding="utf-8"))
        src, number = str(sel["src"]), int(sel["number"])
    except (OSError, ValueError, KeyError, TypeError):
        raise ShowImageError("the pane has not reported a selection yet")
    for i, it in enumerate(items, 1):              # the pane may be a moment behind the stack
        if same_file_key(it.get("src", "")) == same_file_key(src):
            return i, it
    raise ShowImageError(f"selected image #{number} is no longer in the stack")


def cmd_selected(_: argparse.Namespace) -> str:
    """Report the image the user has selected in the pane."""
    items = load_items()
    number, it = selected_item(items)
    src = str(it["src"])
    return f"selected: #{number} of {len(items)} is {it.get('name', Path(src).name)} ({src})"


def cmd_remove(a: argparse.Namespace) -> str:
    """Take one image out of the stack (Del in the pane) and delete its Sixel copy.

    The image is matched by its original path, as typed or with links followed (the form
    cmd_add stores). The original file is never touched: only the pane's own copy goes.
    """
    typed = os.path.abspath(os.path.expanduser(a.image))
    keys = {same_file_key(typed), same_file_key(os.path.realpath(typed))}
    removed = 0
    with state_lock():
        kept = []
        for it in load_items():
            if same_file_key(os.path.abspath(str(it.get("src", "")))) in keys:
                remove_six(it["six"])
                removed += 1
            else:
                kept.append(it)
        if removed:
            save_items(kept)
            prune(kept)
    return f"removed {removed} image from the pane" if removed else "that image is not in the pane"


IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff", ".ico"}


def cmd_view(a: argparse.Namespace) -> str:
    """Open a pane image full size in Windows' default image viewer, like Enter in the pane.

    "--view" (or "--view selected") opens the image selected in the pane; "--view N" opens
    image #N. Same rule as the pane: only an existing file with an image extension is handed
    to Windows, so this can never start a program or open a document.
    """
    items = load_items()
    if a.view == "selected":
        number, it = selected_item(items)   # raises unless the pane runs and the image is still there
        src = str(it["src"])
    else:
        try:
            number = int(a.view)
        except ValueError:
            raise ShowImageError(f"--view takes 'selected' or an image number, not {a.view!r}") from None
        if not 1 <= number <= len(items):
            raise ShowImageError(f"there is no image #{number} in the pane ({len(items)} images)")
        src = str(items[number - 1].get("src", ""))
    path = Path(src)
    if path.suffix.lower() not in IMAGE_EXTS:
        raise ShowImageError(f"#{number} is not an image file: {path.name}")
    if not path.is_file():
        raise ShowImageError(f"#{number} no longer exists on disk: {path}")
    try:
        os.startfile(str(path))                    # the user's default image viewer
    except OSError as exc:
        raise ShowImageError(f"could not open {path.name}: {exc.strerror}") from None
    return f"opened #{number} {path.name} in the default image viewer ({path})"


HINTS_OFF = ROOT / "hints.off"       # option: present = the footer's key-hint rows are hidden


def cmd_footer(a: argparse.Namespace) -> str:
    """Show or hide the key-hint rows of the pane's footer (a shared option, all panes).

    The first footer row (visible images and the selected one) always stays. The viewer
    checks hints.off on every tick, so a running pane changes at once, no restart needed.
    """
    if a.footer == "off":
        ROOT.mkdir(parents=True, exist_ok=True)
        HINTS_OFF.write_text("", encoding="ascii")
    elif a.footer == "on":
        remove_quietly(HINTS_OFF)
    state = "hidden" if HINTS_OFF.exists() else "shown"
    return f"footer key hints are {state} (the status row always stays)"


def cmd_list(_: argparse.Namespace) -> str:
    """List the pane's images (#1 is the newest) with their full paths."""
    items = load_items()
    if not items:
        return "the pane has no images"
    return "\n".join(f"#{i} {it.get('name', '')} ({it.get('src', '')})" for i, it in enumerate(items, 1))


def parse_args(argv: list[str]) -> argparse.Namespace:
    """Read the command line; a wrong combination prints how to use it and exits with code 2."""
    ap = argparse.ArgumentParser(description="Show images in a Windows Terminal side pane.")
    ap.add_argument("image", nargs="?", help="image file to add as #1")
    group = ap.add_mutually_exclusive_group()
    group.add_argument("--open", action="store_true", help="open the pane with the current stack")
    group.add_argument("--close", action="store_true", help="close the pane")
    group.add_argument("--clear", action="store_true", help="remove all images from the stack")
    group.add_argument("--selected", action="store_true", help="print the image currently selected in the pane")
    group.add_argument("--list", action="store_true", help="print every image in the pane, #1 = newest")
    group.add_argument("--view", nargs="?", const="selected", metavar="N",
                       help="open image #N (default: the selected image) in the default image viewer")
    group.add_argument("--footer", nargs="?", const="status", choices=("on", "off", "status"), metavar="on|off",
                       help="show or hide the footer's key-hint rows (no value: print the current state)")
    # --remove takes the image path as the positional argument, so it is not in the group.
    ap.add_argument("--remove", action="store_true", help="with an image path: remove it from the pane (the file stays)")
    ap.add_argument("--name", default=None, help="caption to show instead of the file name")
    ap.add_argument("--source", choices=("user", "agent"), default="agent",
                    help="who added it, shown by the colour of its caption: user (green: a pasted image) or agent (blue: shown by Claude)")
    ap.add_argument("--max-width", type=int, default=400, help="image width limit in pixels")
    ap.add_argument("--max-height", type=int, default=140, help="image height limit in pixels")
    ap.add_argument("--size", type=float, default=0.2, help="pane width as a fraction of the window")
    ap.add_argument("--window", action="store_true", help="open a new window instead of a split pane")
    a = ap.parse_args(argv)
    if a.remove and not a.image:
        ap.error("--remove needs an image path")
    action = (a.open or a.close or a.clear or a.selected or a.list
              or a.view is not None or a.footer is not None)
    if a.remove and action:
        ap.error("--remove cannot be combined with other actions")
    if bool(a.image) == action:
        ap.error("give either an image path or one of --open / --close / --clear / --list / "
                 "--selected / --view / --footer")
    if not 16 <= a.max_width <= 2000 or not 16 <= a.max_height <= 2000:
        ap.error("--max-width and --max-height must be between 16 and 2000")
    if not 0.05 <= a.size <= 0.9:
        ap.error("--size must be between 0.05 and 0.9")
    return a


def main(argv: list[str]) -> int:
    """Run one command and print one line; errors become one line on stderr and exit code 1."""
    # Windows would otherwise print in an old regional code page, which has no room for many
    # letters: showing an image with such a name worked, but then reported a failure.
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    a = parse_args(argv)
    try:
        STATE.mkdir(parents=True, exist_ok=True)
        if a.close:
            msg = cmd_close(a)
        elif a.clear:
            msg = cmd_clear(a)
        elif a.list:
            msg = cmd_list(a)
        elif a.remove:
            msg = cmd_remove(a)
        elif a.selected:
            msg = cmd_selected(a)
        elif a.view is not None:
            msg = cmd_view(a)
        elif a.footer is not None:
            msg = cmd_footer(a)
        elif a.open:
            msg = cmd_open(a)
        else:
            msg = cmd_add(a)
    except ShowImageError as exc:
        print(f"show_image: {exc}", file=sys.stderr)
        return 1
    except Exception as exc:  # never a traceback: callers (hook, agent) expect one line
        print(f"show_image: something unexpected went wrong, so nothing more was done "
              f"(details: {exc.__class__.__name__}: {exc})", file=sys.stderr)
        return 1
    print(msg)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
