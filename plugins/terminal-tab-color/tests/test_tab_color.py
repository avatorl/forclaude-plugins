# =====================================================================================================================
#  Regression tests for tab_color.py: which colour a session gets, what is saved, and how the chooser reacts to keys
# =====================================================================================================================
#  The cases use throw-away project folders. The parts that touch the screen (finding the tab, colouring it, opening the
#  chooser pane) are replaced by stand-ins that only note what they were asked to do, so no window or tab changes.
#  Whether Windows Terminal really shows the colour can only be checked by eye: start Claude in a new project.
#
#  Run, from the plugin's folder:  python -I -S tests/test_tab_color.py          (takes about a second)
# =====================================================================================================================
import contextlib, io, json, msvcrt, os, shutil, sys, tempfile, traceback

PLUGIN = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, os.path.join(PLUGIN, "scripts"))
import tab_color as tc  # noqa: E402

ROOT = tempfile.mkdtemp(prefix="tab-color-test-")
colored, panes = [], []  # what the stand-ins were asked to do

# Stand-ins for everything that would touch the real terminal.
tc.find_tab_process = lambda: 4321
tc.color_tab = lambda pid, name: colored.append((pid, name)) or True
tc.write_to_screen = lambda text: True
tc.open_chooser = lambda project, pid, current: panes.append((project, pid, current)) or True


def project(name, color=None):
    """Make a throw-away project folder, with a colour file if a colour is given."""
    folder = os.path.join(ROOT, name)
    os.makedirs(os.path.join(folder, ".claude") if color else folder)
    if color:
        with open(tc.color_file(folder), "w", encoding="utf-8") as f:
            f.write(color)
    return folder


def start(folder, source="startup", entry="cli", temp="C:\\no-such-temp-folder", pane=True):
    """Run the start-of-session hook for a folder. Returns the message it shows, or "" for none."""
    colored.clear(), panes.clear()
    os.environ.update(CLAUDE_PROJECT_DIR=folder, CLAUDE_CODE_ENTRYPOINT=entry)
    tc.tempfile.gettempdir = lambda: temp  # the test folders are in the temporary folder, which the hook skips
    sys.stdin, out = io.StringIO(json.dumps({"source": source, "cwd": folder})), io.StringIO()
    with contextlib.redirect_stdout(out):
        tc.session_start(allow_pane=pane)
    return json.loads(out.getvalue())["systemMessage"] if out.getvalue() else ""


def press(folder, current, *keys):
    """Run the chooser with the given key presses, in a pane that fits 7 swatches per row."""
    colored.clear()
    codes = {"left": "\xe0K", "right": "\xe0M", "up": "\xe0H", "down": "\xe0P", "enter": "\r", "esc": "\x1b"}
    waiting = list("".join(codes.get(k, k) for k in keys))
    msvcrt.kbhit, msvcrt.getwch = lambda: bool(waiting), lambda: waiting.pop(0)
    tc.os.get_terminal_size = lambda: os.terminal_size((120, 12))
    details = json.dumps({"project": folder, "tab": 77, "current": current}).encode()
    tc.pick(tc.base64.urlsafe_b64encode(details).decode())


def command(*args):
    """Run a command the way the skill does. Returns the exit code and the text it prints."""
    colored.clear(), panes.clear()
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = tc.run_command(list(args))
    return code, out.getvalue()


# ------------------------------------------------- start of a session -------------------------------------------------
def test_new_project_gets_a_saved_random_colour_and_the_chooser():
    folder = project("new; (1)")
    message, name = start(folder), tc.read_color(folder)
    assert name in tc.COLORS and name in message and "pane below" in message
    assert colored == [(4321, name)] and panes == [(folder, 4321, name)]


def test_known_project_gets_its_colour_silently():
    for source in ("startup", "resume", "clear", "compact"):
        folder = project("known-" + source, "Teal\n")  # capitals and line ends don't matter
        assert start(folder, source) == "" and colored == [(4321, "teal")] and not panes


def test_unknown_word_is_reported_and_kept():
    folder = project("odd", "sparkly")
    assert "sparkly" in start(folder) and tc.read_color(folder) == "sparkly" and not colored and not panes


def test_nothing_is_chosen_in_the_middle_of_work():
    for source in ("clear", "compact", "fork"):
        folder = project("middle-" + source)
        assert start(folder, source) == "" and not colored and not panes and os.listdir(folder) == []


def test_headless_runs_and_temporary_folders_are_skipped():
    folder = project("skipped")
    assert start(folder, entry="sdk-cli") == "" and start(folder, temp=ROOT) == ""
    assert not colored and not panes and os.listdir(folder) == []


def test_worktree_shares_the_colour_of_its_project():
    main = project("main", "navy")
    worktree = os.path.join(main, ".claude", "worktrees", "try-it")
    os.makedirs(worktree)
    assert start(worktree) == "" and colored == [(4321, "navy")]


def test_outside_windows_terminal_nothing_happens():
    folder, real = project("elsewhere"), tc.find_tab_process
    tc.find_tab_process = lambda: None
    try:
        assert start(folder) == "" and os.listdir(folder) == []
        assert command("set", "blue", "--project", folder)[0] == 1 and os.listdir(folder) == []
    finally:
        tc.find_tab_process = real


# ----------------------------------------------------- the chooser ----------------------------------------------------
def test_enter_saves_and_applies_the_selected_colour():
    folder = project("pick", "red")
    press(folder, "red", "right", "down", "enter")  # red, orange, then navy below it
    assert tc.read_color(folder) == "navy" and colored == [(77, "navy")]


def test_esc_changes_nothing():
    folder = project("esc", "red")
    press(folder, "red", "right", "right", "esc")
    assert tc.read_color(folder) == "red" and not colored


def test_edges_and_other_keys_are_ignored():
    folder = project("edges", "red")
    press(folder, "red", "left", "up", "f", "i", "x", "enter")  # nowhere to go from the first swatch
    assert tc.read_color(folder) == "red"


def test_chooser_closes_by_itself():
    folder, tc.PANE_SECONDS = project("idle", "red"), 0.2
    try:
        press(folder, "blue")
    finally:
        tc.PANE_SECONDS = 60
    assert tc.read_color(folder) == "red" and not colored


# ------------------------------------------------------ commands ------------------------------------------------------
def test_commands():
    folder = project("commands")
    code, text = command("set", "Blue", "--project", folder.replace("\\", "/"))
    assert code == 0 and "blue" in text and tc.read_color(folder) == "blue" and colored == [(4321, "blue")]
    assert command("choose", "--project", folder)[0] == 0 and panes == [(folder, 4321, "blue")]
    assert command("set", "beige", "--project", folder)[0] == 1 and tc.read_color(folder) == "blue"
    assert command("set", "red", "--project", os.path.join(ROOT, "missing"))[0] == 1
    assert "magenta" in command("list")[1]


if __name__ == "__main__":
    failed = 0
    tests = [(n, f) for n, f in list(globals().items()) if n.startswith("test_")]
    for name, test in tests:
        try:
            test()
            print("ok    ", name)
        except Exception:
            failed += 1
            print("FAILED", name)
            traceback.print_exc(file=sys.stdout)
    # WARNING: deletes a folder with everything in it. It is the throw-away folder this script made above.
    shutil.rmtree(ROOT, ignore_errors=True)
    print(f"{len(tests) - failed} of {len(tests)} passed")
    sys.exit(1 if failed else 0)
