# =====================================================================================================================
#  tab_color.py: gives each project its own Windows Terminal tab colour
# =====================================================================================================================
#
#  WHAT IT DOES
#  When a Claude session starts, this script looks for the project's colour in a small file in the project folder:
#      <project>\.claude\tab-color.txt        (it holds one word, for example: green)
#    - File found: the tab gets that colour.
#    - No file (a new project): a random colour is picked, saved and shown. A small pane then opens below Claude with
#      all the colours, where you can choose another one. Ignore it and it closes by itself; the random one stays.
#
#  HOW THE COLOUR REACHES THE TAB
#  Windows Terminal changes a tab's colour when it receives a short code ("DECAC") from the program in that tab.
#  Claude Code runs hooks away from the visible tab, so this script first joins the tab's own console, then writes the
#  code there. No profile or terminal settings file is changed. Microsoft does not document this for tab colours, so a
#  future Windows Terminal update could stop it from working; the only effect would be uncoloured tabs.
#
#  FAILURE
#  Outside Windows Terminal (VS Code, desktop app, background or "claude -p" runs) it does nothing. It never blocks a
#  session: on any unexpected problem it stays quiet and the tab keeps its colour.
#
#  HOW IT IS USED (technical)
#  - Hook: the plugin's hooks/hooks.json, SessionStart. Session details arrive as JSON on standard input. It is started
#    directly ("args"), not through a shell: Git Bash breaks the chain of parent programs that leads to the tab.
#      python -I -S tab_color.py                                      (--no-pane never opens the chooser; for tests)
#  - By hand, or by Claude through the /tab-color skill:
#      python -I -S tab_color.py choose --project <folder>            open the chooser pane
#      python -I -S tab_color.py set <colour> --project <folder>      set and save a colour
#      python -I -S tab_color.py list                                 list the colour names
#  - "pick <data>" is internal: it is what runs inside the chooser pane.
# =====================================================================================================================
import base64, ctypes, json, os, random, subprocess, sys, tempfile, time
from ctypes import wintypes

# The colours on offer. The number is the colour's position in the standard 256-colour terminal palette.
COLORS = {
    "red": 160, "orange": 208, "yellow": 220, "lime": 112, "green": 28, "teal": 30, "cyan": 44,
    "blue": 26, "navy": 18, "purple": 91, "magenta": 200, "pink": 211, "brown": 94, "gray": 245,
}
DARK_TEXT = {"orange", "yellow", "lime", "cyan", "pink", "gray"}  # light colours that need black text on top

PANE_SECONDS = 60  # the chooser closes by itself after this long without a key press

# ---------------------------------------------------------------------------------------------------------------------
#  Windows functions used below. Their input and result types are declared so that values are passed correctly.
# ---------------------------------------------------------------------------------------------------------------------
k32 = ctypes.WinDLL("kernel32", use_last_error=True)
k32.CreateFileW.restype = wintypes.HANDLE
k32.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID, wintypes.DWORD,
                            wintypes.DWORD, wintypes.HANDLE]
k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
k32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
k32.GetConsoleMode.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
k32.SetConsoleMode.argtypes = [wintypes.HANDLE, wintypes.DWORD]
k32.WriteConsoleW.argtypes = [wintypes.HANDLE, wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
                              wintypes.LPVOID]
k32.CloseHandle.argtypes = [wintypes.HANDLE]
k32.AttachConsole.argtypes = [wintypes.DWORD]
INVALID_HANDLE = wintypes.HANDLE(-1).value


class ProcessEntry(ctypes.Structure):
    """One line of Windows' list of running programs (its layout is fixed by Windows)."""
    _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("pid", wintypes.DWORD),
                ("heap", ctypes.c_size_t), ("module", wintypes.DWORD), ("threads", wintypes.DWORD),
                ("parent", wintypes.DWORD), ("priority", wintypes.LONG), ("flags", wintypes.DWORD),
                ("name", wintypes.WCHAR * 260)]


k32.Process32FirstW.argtypes = k32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(ProcessEntry)]


# ---------------------------------------------------------------------------------------------------------------------
#  Finding the tab and colouring it
# ---------------------------------------------------------------------------------------------------------------------
def find_tab_process():
    """Return the number of the program Windows Terminal started for this tab, or None if we are not in such a tab."""
    # Ask Windows for all running programs, and note each one's parent and name.
    snapshot = k32.CreateToolhelp32Snapshot(2, 0)
    if snapshot == INVALID_HANDLE:
        return None
    running, entry = {}, ProcessEntry()
    entry.dwSize = ctypes.sizeof(ProcessEntry)
    more = k32.Process32FirstW(snapshot, ctypes.byref(entry))
    while more:
        running[entry.pid] = (entry.parent, entry.name.lower())
        more = k32.Process32NextW(snapshot, ctypes.byref(entry))
    k32.CloseHandle(snapshot)

    # Walk up from this script, parent by parent, until the parent is Windows Terminal.
    pid, seen = os.getpid(), set()
    while pid in running and pid not in seen:
        seen.add(pid)
        parent = running[pid][0]
        if running.get(parent, (0, ""))[1] == "windowsterminal.exe":
            return pid
        pid = parent
    return None


def color_code(name):
    """The code that colours a tab: "2" stands for the window frame (shown as the tab), 15 is white text."""
    return f"\x1b[2;15;{COLORS[name]},|"


def write_to_screen(text):
    """Write a code to the screen of the console this script is joined to. True if it was accepted."""
    screen = k32.CreateFileW("CONOUT$", 0xC0000000, 3, None, 3, 0, None)
    if screen == INVALID_HANDLE:
        return False
    try:
        mode, written = wintypes.DWORD(), wintypes.DWORD()
        if not k32.GetConsoleMode(screen, ctypes.byref(mode)):
            return False
        # The screen must be set to understand such codes (setting 5), or the code would appear as stray text.
        # If it isn't, switch that on just for this write and then put the old setting back.
        if mode.value & 5 != 5 and not k32.SetConsoleMode(screen, mode.value | 5):
            return False
        ok = k32.WriteConsoleW(screen, text, len(text), ctypes.byref(written), None)
        if mode.value & 5 != 5:
            k32.SetConsoleMode(screen, mode.value)
        return bool(ok)
    finally:
        k32.CloseHandle(screen)


def color_tab(tab_pid, name):
    """Colour the tab that the given program runs in. True if the code was accepted."""
    # A program can be joined to only one console, so leave our own hidden one before joining the tab's.
    k32.FreeConsole()
    if not k32.AttachConsole(tab_pid):
        return False
    try:
        return write_to_screen(color_code(name))
    finally:
        k32.FreeConsole()


# ---------------------------------------------------------------------------------------------------------------------
#  The colour file in the project folder
# ---------------------------------------------------------------------------------------------------------------------
def main_project(folder):
    """The project's main folder. Claude's extra working copies ("worktrees") share the colour of their project."""
    folder = os.path.abspath(folder)
    cut = folder.lower().find("\\.claude\\worktrees\\")
    return folder[:cut] if cut > 0 else folder


def color_file(project):
    return os.path.join(project, ".claude", "tab-color.txt")


def read_color(project):
    """Return the text in the project's colour file, or None if there is no file or it is empty."""
    try:
        with open(color_file(project), encoding="utf-8-sig", errors="replace") as f:
            return f.read(100).strip().lower() or None
    except OSError:
        return None


def save_color(project, name):
    """Save the colour in the project folder. True if it worked."""
    # WARNING: this replaces the previous content of tab-color.txt. The file only ever holds one colour name, and no
    # other file is touched. A read-only or missing project folder just means that nothing is saved.
    try:
        os.makedirs(os.path.dirname(color_file(project)), exist_ok=True)
        with open(color_file(project), "w", encoding="utf-8") as f:
            f.write(name + "\n")
        return True
    except OSError:
        return False


# ---------------------------------------------------------------------------------------------------------------------
#  The chooser pane
# ---------------------------------------------------------------------------------------------------------------------
def open_chooser(project, tab_pid, current):
    """Open a small pane in the current terminal tab that shows all the colours. True if it could be started."""
    # The details are packed into one plain word, so folder names with spaces or semicolons can't confuse the terminal.
    details = {"project": project, "tab": tab_pid, "current": current}
    packed = base64.urlsafe_b64encode(json.dumps(details).encode()).decode()
    # Ask Windows Terminal to split the tab in use ("-w 0" is the current window) and run this script there.
    # Windows Terminal reads ";" as "next command", so one in this script's or Python's own path must be marked as text.
    python, script = (path.replace(";", "\\;") for path in (sys.executable, os.path.abspath(__file__)))
    command = ["wt.exe", "-w", "0", "split-pane", "--horizontal", "--size", "0.35", "--title", "Tab colour",
               python, "-I", "-S", script, "pick", packed]
    try:
        subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except OSError:
        return False


def draw_chooser(project, names, selected, columns):
    """Draw the colour swatches, with a marker on the selected one."""
    out = ["\x1b[H\x1b[2J", f" Tab colour for \x1b[1m{os.path.basename(project) or project}\x1b[0m\r\n\r\n"]
    for start in range(0, len(names), columns):
        row = names[start:start + columns]
        for line in ("swatch", "gap"):
            for n in row:
                if line == "swatch":
                    text = 16 if n in DARK_TEXT else 231  # black or white letters
                    label = f"> {n} <" if n == names[selected] else n
                    out.append(f" \x1b[48;5;{COLORS[n]};38;5;{text}m{label:^13}\x1b[0m")
            out.append("\r\n")
    out.append(" Arrow keys: move (the tab shows the colour)   Enter: use it   Esc: keep the current colour\r\n")
    out.append(f" Closes by itself after {PANE_SECONDS} seconds without a key press.")
    return "".join(out)


def pick(packed):
    """Runs inside the chooser pane: let the user move through the colours, then save and apply the chosen one."""
    import msvcrt
    details = json.loads(base64.urlsafe_b64decode(packed))
    project, names = details["project"], list(COLORS)
    selected = names.index(details["current"]) if details["current"] in names else 0
    write_to_screen("\x1b[?25l")  # hide the blinking cursor

    deadline = time.monotonic() + PANE_SECONDS
    redraw = True
    while time.monotonic() < deadline:
        # As many swatches per row as fit in the pane, at most 7.
        columns = max(1, min(7, os.get_terminal_size().columns // 14))
        if redraw:
            # This pane is in the same tab, so sending the code here previews the colour on the tab itself.
            write_to_screen(draw_chooser(project, names, selected, columns) + color_code(names[selected]))
            redraw = False
        if not msvcrt.kbhit():
            time.sleep(0.03)
            continue
        key = msvcrt.getwch()
        deadline, redraw = time.monotonic() + PANE_SECONDS, True
        if key in ("\x00", "\xe0"):  # an arrow key arrives as two codes; the second says which arrow
            step = {"K": -1, "M": 1, "H": -columns, "P": columns}.get(msvcrt.getwch(), 0)
            if 0 <= selected + step < len(names):
                selected += step
        elif key == "\r":  # Enter: save the choice, then colour Claude's own pane
            if not save_color(project, names[selected]):
                write_to_screen("\x1b[H\x1b[2J The colour could not be saved, because the project folder can't be "
                                "written to.\r\n It is used for this session only.")
                time.sleep(4)
            color_tab(details["tab"], names[selected])
            return
        elif key in ("\x1b", "\x03"):  # Esc or Ctrl+C: close without changing anything
            return


# ---------------------------------------------------------------------------------------------------------------------
#  Start of a session (hook), and commands
# ---------------------------------------------------------------------------------------------------------------------
def session_start(allow_pane):
    """Colour the tab when a session starts, choosing a colour first if the project has none."""
    data = json.load(sys.stdin)
    # Only sessions you type in: "claude -p" and other programs that run Claude are skipped.
    if os.environ.get("CLAUDE_CODE_ENTRYPOINT", "cli") != "cli":
        return
    folder = os.environ.get("CLAUDE_PROJECT_DIR", "")
    project = main_project(folder if os.path.isdir(folder) else data.get("cwd") or ".")
    tab_pid = find_tab_process()
    if not tab_pid:
        return

    name = read_color(project)
    if name in COLORS:
        color_tab(tab_pid, name)
        return
    if name:  # the file holds something else: leave it alone and say so
        print(json.dumps({"systemMessage": f"The tab colour was not set: {color_file(project)} says \"{name[:30]}\", "
                          f"which is not one of the known colours. Use one of: {', '.join(COLORS)}."}))
        return

    # No colour yet. Only a real start or a reopened session picks one: /clear and compaction happen in the middle of
    # work, where a pane popping up would be in the way. Temporary folders are skipped, as they are not projects.
    temp = os.path.normcase(os.path.realpath(tempfile.gettempdir())) + os.sep
    if data.get("source") not in ("startup", "resume") or os.path.normcase(os.path.realpath(project)).startswith(temp):
        return
    name = random.choice(list(COLORS))
    if not color_tab(tab_pid, name):
        return
    saved = save_color(project, name)
    pane = allow_pane and open_chooser(project, tab_pid, name)
    print(json.dumps({"systemMessage":
          f"This project's tab colour is now {name}, picked at random. "
          + ("Choose another in the pane below, or type /tab-color at any time." if pane
             else "Type /tab-color to choose another.")
          + ("" if saved else " It could not be saved, because the project folder can't be written to.")}))


def run_command(args):
    """Handle the commands typed by hand or run by Claude: list, set and choose."""
    if args[0] == "list":
        print(", ".join(COLORS))
        return 0
    project = main_project(args[args.index("--project") + 1] if "--project" in args[:-1] else os.getcwd())
    if not os.path.isdir(project):
        print(f"The project folder {project} was not found. Check the path after --project.")
        return 1
    tab_pid = find_tab_process()
    if not tab_pid:
        print("This session doesn't run in a Windows Terminal tab, so there is no tab to colour.")
        return 1

    if args[0] == "choose":
        if open_chooser(project, tab_pid, read_color(project)):
            print("The colour chooser is open in a pane below. Use the arrow keys and Enter there.")
            return 0
        print("The colour chooser could not be opened, because Windows Terminal (wt.exe) could not be started.")
        return 1

    if args[0] == "set" and len(args) > 1 and args[1].lower() in COLORS:
        name = args[1].lower()
        saved = save_color(project, name)
        # Typed directly in the tab: this script is already joined to it. Run by Claude: it has to join the tab first.
        shown = write_to_screen(color_code(name)) if sys.stdout.isatty() else color_tab(tab_pid, name)
        print(f"Tab colour {name}: " + ("shown on this tab" if shown else "could NOT be shown on this tab") + ", "
              + (f"saved in {color_file(project)}." if saved else "but NOT saved: the project folder can't be written to."))
        return 0 if saved and shown else 1

    print(f"Unknown command or colour. Use: set <colour>, choose or list. Colours: {', '.join(COLORS)}.")
    return 1


if __name__ == "__main__":
    arguments = [a for a in sys.argv[1:] if a != "--no-pane"]
    if arguments and arguments[0] == "pick":
        pick(arguments[1])
    elif arguments:
        sys.exit(run_command(arguments))
    else:
        try:
            session_start(allow_pane="--no-pane" not in sys.argv)
        except Exception:
            pass  # convenience hook: never get in the way of starting a session
