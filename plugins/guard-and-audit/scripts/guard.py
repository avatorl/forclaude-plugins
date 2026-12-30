# =====================================================================================================================
#  guard.py: Claude Code's safety check that runs BEFORE a tool call
# =====================================================================================================================
#
#  WHAT IT IS
#  Before Claude runs a shell command or touches a file, Claude Code gives this script a description of what Claude is
#  about to do. The script looks at it and gives one of three answers:
#    - say nothing:   the action goes ahead (Claude's normal permission rules still apply).
#    - "ask":         Claude Code stops and asks YOU to approve or refuse the action. This is an approval prompt, not a block.
#                     If you don't answer in time, auto_approve.py approves it for you, unless it is one of the kinds you
#                     excluded (see AUTOMATIC APPROVAL below). The question says which of the two applies.
#    - "deny":        the action is blocked. Claude is told why and has to find another way. This is the only answer
#                     that prevents something.
#
#  WHAT IT IS NOT
#  It is a safety net against ordinary mistakes, not a locked door. It reads the TEXT of a command and the path of a
#  file. It cannot know what a script or program will do once it runs, so a command that hides its intent (paths built
#  from variables, encoded text, a helper script) can get past it. Real isolation needs file permissions or a separate
#  machine (virtual machine / container).
#
#  THE CHECKS, IN PLAIN WORDS (each is explained again where it is implemented below)
#    A. Private folders: anything aimed at the folders you list in guard.config.json is blocked.
#    B. Secret files: password, key and login files (".env" files, SSH keys, cloud login folders...) are blocked.
#       Certificate-style files (.pem, .key, .crt...) are blocked only if they really contain a private key.
#    C. Self-protection: changing Claude's settings, these hook scripts, instruction files (CLAUDE.md) or the global git
#       hooks asks you first, so Claude can't quietly switch the guard off. Paths are "resolved": shortcut folders (Windows
#       junctions) that point at the same files are recognized too. Reading those files, or mentioning them in a text, is
#       allowed.
#    D. Folder deletion: deleting a whole folder is blocked outside the project and the folders you added to it, and so is
#       deleting a whole project or its git history. In shared temp folders it asks; in Claude's own temp folder it is fine.
#    E. Dangerous commands: skipping git's safety checks, running a script straight from the internet, and formatting a
#       disk are blocked. Overwriting history on a server ("force push") and switching a plugin off with the claude
#       command line (which could switch this guard off) ask.
#    F. Committing secrets: before "git commit", the content about to be saved is scanned for real keys and tokens.
#       If the scan itself fails or can't cover everything, you are asked instead of it silently passing.
#    G. Blocked websites: opening a site you list in guard.config.json in Claude in Chrome, or fetching it with
#       WebFetch, is blocked.
#
#  Where several checks fire, "deny" always wins over "ask".
#
#  YOUR PERSONAL SETTINGS: guard.config.json
#  Every list of folders, files and names the guard protects lives in guard.config.json, so this script can be shared
#  as is. The plugin ships a default guard.config.json (the recommended starting set; it explains every option). To use
#  your own, copy it to ~/.claude/guard-and-audit/guard.config.json and edit that copy: it replaces the default
#  completely and survives plugin updates. A missing, unreadable or malformed config file (or an unknown or old option
#  name) makes the guard ask about EVERY call, with the error as reason, until it is fixed, so deleting the file or a
#  typo can't silently disable protection. Until then the last working version of your config applies: the guard keeps a
#  copy of it, last-working.config.json, next to yours. The plugin's own folder and ~/.claude/guard-and-audit are
#  always self-protected (check C): changing them asks you first.
#
#  AUTOMATIC APPROVAL OF UNANSWERED QUESTIONS
#  Settings auto_approve_asks (on by default), auto_approve_after_seconds (60) and auto_approve_never (the kinds of
#  question that always wait for you; ASK_KINDS below lists all kinds). When a question may be approved, this script
#  leaves a pending note (see hooklib.py); auto_approve.py does the waiting and approving, and logs it as AUTO.
#  A question can have several reasons. All of them are logged, and one that must wait makes the question wait.
#  Every question says what it found, in which file and part of the command, which rule and which entry of the config that
#  comes from, and whether it is approved automatically (see question()).
#
#  HOW IT IS WIRED (technical)
#  Registered by the plugin's hooks/hooks.json under PreToolUse for the tools Bash, PowerShell, Read, Edit, Write,
#  MultiEdit, NotebookEdit, Grep, Glob and WebFetch, and for three Claude in Chrome tools: navigate, javascript_tool and
#  browser_batch (not for other tools or MCP servers). Run as
#      python -I -S "${CLAUDE_PLUGIN_ROOT}/scripts/guard.py"
#  with "onFailure": "block": if this script can't start, crashes or takes longer than its 10-second timeout, Claude
#  Code blocks the tool call instead of letting it through ("fail closed"). Bugs caught inside the script become "ask".
#  Input: JSON on stdin (tool_name, tool_input, cwd = Claude's current folder). Output: JSON with permissionDecision.
#  Every deny/ask is also written to the diagnostic log ~/.claude/audit/YYYY-MM/<session id>.log (see hooklib.py).
#  Regression tests: tests/test_guard.py (python -I -S tests/test_guard.py, from the plugin's folder).
# =====================================================================================================================
import fnmatch, functools, json, os, posixpath, re, shlex, sys, time

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import hooklib  # noqa: E402  (log writing and secret redaction, shared with audit.py)

HOME = os.path.expanduser("~")
TEMP = os.environ.get("TEMP") or os.path.join(HOME, "AppData", "Local", "Temp")


# ---------------------------------------------------------------------------------------------------------------------
#  Turning any spelling of a path into one comparable form
# ---------------------------------------------------------------------------------------------------------------------
#  The same file can be written many ways: C:\Users\me\x, c:/users/me/x, ~/x, $env:USERPROFILE\x, /c/Users/me/x (Git Bash),
#  a path relative to the current folder, or a path through a "junction" (a Windows shortcut folder that points at
#  another folder). canon() turns all of them into one lower-case form with forward slashes and the junctions followed,
#  so a rule written once catches every spelling.

@functools.lru_cache(maxsize=None)
def canon(p):
    """Real location of a path: junctions/links followed, lower case, forward slashes, no trailing slash.
    Answers are remembered, and a path that doesn't exist is worked out from its parent folder: most "paths" in a long
    command are ordinary words, and asking Windows for the real location of each one took longer than the hook's
    timeout."""
    try:
        p = os.path.abspath(p)
        parent, name = os.path.split(p)
        if name and not os.path.lexists(p):
            return canon(parent) + "/" + name.lower()
        p = os.path.realpath(p)
    except (OSError, ValueError):
        pass
    return p.replace("\\", "/").rstrip("/").lower()


_HOME_VARS = ("$env:userprofile", "${env:userprofile}", "%userprofile%", "$env:home", "${home}", "$home", "~")
_TEMP_VARS = ("$env:temp", "${env:temp}", "%temp%", "$env:tmp", "${env:tmp}", "%tmp%", "/tmp")   # Bash's $TEMP: see fill_temp()


# Longer Windows spellings of an ordinary path, and what they are shortened to.
_LONG_FORMS = [
    (re.compile(r"^(?:microsoft\.powershell\.core/)?filesystem::", re.I), ""),           # PowerShell: FileSystem::C:/x
    (re.compile(r"^file:/{2,3}(?:localhost/)?(?=/?[a-z]:)", re.I), ""),                    # file:///C:/x
    (re.compile(r"^//[?.]/unc/", re.I), "//"),                                             # //?/UNC/server/share
    (re.compile(r"^//[?.]/"), ""),                                                         # //?/C:/x
    (re.compile(r"^//(?:localhost|127\.0\.0\.1|\.)/([a-z])\$(?=/|$)", re.I), r"\1:"),      # //localhost/c$/x
    (re.compile(r"^/([a-z]:)", re.I), r"\1"),                                              # /C:/x
    (re.compile(r"::\$data$", re.I), ""),                                                 # C:/x.txt::$DATA (same file)
]


@functools.lru_cache(maxsize=None)
def resolve(p, cwd):
    """A path as typed in a command or tool call -> canon() form. None if it depends on a variable we can't know."""
    p = p.strip().strip("\"'").replace("\\", "/")
    for rx, short in _LONG_FORMS:
        p = rx.sub(short, p)
    if not p:
        return None
    low = p.lower()
    for vars_, base in ((_HOME_VARS, HOME), (_TEMP_VARS, TEMP)):
        for var in vars_:
            if low == var or low.startswith(var + "/"):
                p = base.replace("\\", "/") + p[len(var):]
                break
        else:
            continue
        break
    if re.search(r"[$%`]", p):          # still contains a variable: unknown at this point
        return None
    m = re.match(r"^(?:/mnt|/cygdrive)?/([a-zA-Z])(/|$)(.*)", p)  # Git Bash / WSL style /c/Users -> c:/Users
    if m:
        p = f"{m.group(1)}:/{m.group(3)}"
    if not re.match(r"^[a-zA-Z]:", p):
        if p.startswith("//"):           # network folder //server/share: tidied as text, never contacted (slow)
            return "/" + posixpath.normpath(p[1:]).lower()
        if p.startswith("/"):            # other POSIX root paths (/usr, /etc): not a Windows place
            return "/" + p.strip("/").lower()
        p = os.path.join(cwd, p)
    return canon(p)


def inside(path, root):
    """True if path is root itself or anything under it."""
    return path == root or path.startswith(root + "/")


# ---------------------------------------------------------------------------------------------------------------------
#  Loading your personal settings (guard.config.json)
# ---------------------------------------------------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.realpath(__file__))
PLUGIN_DIR = os.path.dirname(SCRIPT_DIR)                              # the plugin's folder; scripts/ sits inside it
USER_CONFIG_DIR = os.path.join(HOME, ".claude", "guard-and-audit")    # your own config lives here (survives updates)


def find_config_file():
    """Your own ~/.claude/guard-and-audit/guard.config.json if it exists, else the default shipped next to this script.
    GUARD_AND_AUDIT_CONFIG overrides both, for the tests. It is honored only for a file inside the plugin's own
    (self-protected) folder, so an environment variable can't point the guard at a weaker config somewhere else."""
    override = os.environ.get("GUARD_AND_AUDIT_CONFIG")
    if override:
        plugin = os.path.realpath(PLUGIN_DIR).lower()
        if os.path.realpath(override).lower().startswith(plugin + os.sep):
            return override
    mine = os.path.join(USER_CONFIG_DIR, "guard.config.json")
    return mine if os.path.exists(mine) else os.path.join(SCRIPT_DIR, "guard.config.json")


CONFIG_FILE = find_config_file()
CONFIG_DEFAULTS = {"private_folders": [], "self_protected_paths": [], "self_protected_file_names": [],
                   "self_protected_text": [], "secret_folders": [], "secret_file_names": [],
                   "secret_file_name_exceptions": [], "key_file_names": [], "blocked_sites": []}
# Automatic approval of unanswered questions: the options and their values when the config doesn't mention them.
AUTO_DEFAULTS = {"auto_approve_asks": True, "auto_approve_after_seconds": 60,
                 "auto_approve_never": ["settings_change", "settings_unclear", "instruction_file", "git_settings",
                                        "plugin_disable", "force_push", "unchecked", "config_problem"]}
AUTO_SECONDS = (10, 540)   # allowed waiting times; the longest must stay below the hook's 600-second timeout
# The kinds of question, recognized by a text in the reason. The first one that fits counts.
ASK_KINDS = [("settings_unclear", "can't tell whether it changes them"),
             ("settings_change", "Claude settings or hook scripts"),
             ("instruction_file", "an instruction file for Claude"),
             ("git_settings", "git hooks or git settings"),
             ("plugin_disable", "disables or removes a Claude Code plugin"),
             ("force_push", "git force push"),
             ("recursive_delete", "recursive delete"),
             ("key_file", "could not be checked for a private key"),
             ("commit_scan", "secret scan of this commit is incomplete"),
             ("unchecked", "too long to check completely"),
             ("unchecked", "could not check this call"),
             ("config_problem", "guard.config.json")]
# Old key names: using one is an error (asks about every call) so a renamed rule can't silently stop working.
RENAMED_KEYS = {"extra_secret_file_names": "secret_file_names", "extra_secret_folders": "secret_folders"}


class Kind(str):
    """A kind of self-protected place ("settings_change"...), together with the paths it was found for. It compares like the
    plain text, so sets of kinds work as usual."""
    def __new__(cls, kind, places=()):
        self = super().__new__(cls, kind)
        self.places = tuple(places)
        return self


class Reason(str):
    """Why the guard asks or blocks, as text, together with what a question shows about it: places = the paths it is about,
    part = the part of the command that set it off."""
    def __new__(cls, text, places=(), part=None):
        self = super().__new__(cls, text)
        self.places, self.part = tuple(places), part
        return self


def joined(*groups):
    """Several sets of kinds as one. A kind that is in more than one of them keeps all its places."""
    places = {}
    for group in groups:
        for kind in group:
            places.setdefault(str(kind), []).extend(getattr(kind, "places", ()))
    return {Kind(kind, dict.fromkeys(found)) for kind, found in places.items()}


def merged(results):
    """A list of (decision, reason) with every finding only once: all its places, and the first part that set it off."""
    out = {}
    for decision, why in results:
        old = out.get((decision, str(why)))
        places = (*getattr(old, "places", ()), *getattr(why, "places", ()))
        out[decision, str(why)] = Reason(why, dict.fromkeys(places), getattr(old, "part", None) or getattr(why, "part", None))
    return [(decision, why) for (decision, _), why in out.items()]


def config_path(p):
    """A path from the config file: ~ and %VARIABLES% / $VARIABLES expanded."""
    return os.path.expanduser(os.path.expandvars(p))


def site_pattern(entry):
    """A "blocked_sites" entry -> the search pattern that finds that site in a web address or in program code.
    "example.com", "www.example.com" and "https://example.com/page" all mean example.com and everything under it
    (login.example.com). Raises ValueError for an entry that isn't a site, so a typo can't silently protect nothing."""
    site = re.sub(r"^[a-z][a-z0-9+.-]*://", "", entry.strip().lower())
    site = re.split(r"[/?#:]", site)[0].strip(".").removeprefix("www.")
    if not re.fullmatch(r"[\w*-]+(\.[\w*-]+)+", site) or not re.search(r"\w", site):
        raise ValueError(f'"blocked_sites" entry "{entry}" is not a site name such as example.com')
    # Names with non-English letters also have a plain-letter spelling (xn--...), which browsers accept too.
    spellings = {site} if site.isascii() else {site, site.encode("idna").decode("ascii")}
    names = "|".join(re.escape(s).replace(r"\*", "[a-z0-9.-]*") for s in sorted(spellings))
    # Whole names only: neither my-example.com nor example.com.other.net is example.com.
    return re.compile(rf"(?<![\w-])(?:{names})(?![\w-]|\.\w)")


LAST_WORKING = "last-working.config.json"


def parse_config(raw):
    """The settings in the bytes of a config file. Raises ValueError with an explanation if they can't be used."""
    data = json.loads(raw.decode("utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError("top level must be a JSON object { ... }")
    cfg = {**{k: list(v) for k, v in CONFIG_DEFAULTS.items()}, **AUTO_DEFAULTS}
    for key in data:
        if key in RENAMED_KEYS:
            raise ValueError(f'"{key}" was renamed to "{RENAMED_KEYS[key]}"')
        if not key.startswith("_") and key not in cfg:
            raise ValueError(f'unknown option "{key}" (comments must start with _)')
    for key in CONFIG_DEFAULTS:
        val = data.get(key, [])
        if not isinstance(val, list):
            raise ValueError(f'"{key}" must be a list [ ... ]')
        for item in val:
            if key == "private_folders":
                if not (isinstance(item, dict) and isinstance(item.get("path"), str) and item["path"].strip()):
                    raise ValueError('each "private_folders" entry needs a "path" text')
            elif not (isinstance(item, str) and item.strip()):
                raise ValueError(f'"{key}" entries must be non-empty texts')
            elif key == "blocked_sites":
                site_pattern(item)                                 # raises an error if it isn't a site name
        cfg[key] = val
    cfg.update({key: data[key] for key in AUTO_DEFAULTS if key in data})
    if not isinstance(cfg["auto_approve_asks"], bool):
        raise ValueError('"auto_approve_asks" must be true or false')
    seconds, (low, high) = cfg["auto_approve_after_seconds"], AUTO_SECONDS
    if type(seconds) is not int or not low <= seconds <= high:
        raise ValueError(f'"auto_approve_after_seconds" must be a whole number from {low} to {high}')
    never, kinds = cfg["auto_approve_never"], list(dict.fromkeys(k for k, _ in ASK_KINDS))
    if not isinstance(never, list) or any(k not in kinds for k in never):
        raise ValueError('"auto_approve_never" must be a list [ ... ] of: ' + ", ".join(kinds))
    return cfg


def load_config():
    """Returns (settings, error). With a missing, unreadable or malformed file there is an error message, and findings()
    asks about every call, so deleting the file or a typo can't silently switch protection off. The settings are then the
    last working version of your config or, without one, the plugin's default."""
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, "rb") as f:
                return parse_config(f.read()), None
        except (OSError, ValueError) as e:
            error = f"guard.config.json can't be used ({e})"
    else:
        error = f"guard.config.json is missing ({CONFIG_FILE}); reinstall the plugin or restore your own copy"
    for spare in (os.path.join(USER_CONFIG_DIR, LAST_WORKING), os.path.join(SCRIPT_DIR, "guard.config.json")):
        try:
            with open(spare, "rb") as f:
                return parse_config(f.read()), error
        except (OSError, ValueError):
            continue
    # Nothing usable at all: no lists, and nothing is approved automatically.
    return {**{k: list(v) for k, v in CONFIG_DEFAULTS.items()}, **AUTO_DEFAULTS, "auto_approve_asks": False}, error


CONFIG, CONFIG_ERROR = load_config()


def keep_working_copy():
    """Keep a copy of your own config while it works, for the day it has a typo (see load_config())."""
    if CONFIG_ERROR or os.path.dirname(CONFIG_FILE) != USER_CONFIG_DIR:
        return
    with open(CONFIG_FILE, "rb") as f:
        now = f.read()
    copy = os.path.join(USER_CONFIG_DIR, LAST_WORKING)
    if os.path.exists(copy):
        with open(copy, "rb") as f:
            if f.read() == now:
                return
    parse_config(now)                                              # raises an error if it was changed for the worse just now
    # WARNING: this replaces the older copy. It is written under another name first, so there is never half a copy.
    with open(f"{copy}.{os.getpid()}.tmp", "wb") as f:
        f.write(now)
    os.replace(f"{copy}.{os.getpid()}.tmp", copy)


def path_rules(entries):
    """Config paths -> rules. A plain path is resolved to its real location (junctions followed). A path with * or ?
    is a wildcard pattern matched against the full resolved path, e.g. */.git/hooks = a .git/hooks folder anywhere."""
    rules = []
    for e in entries:
        p = config_path(e)
        if any(c in p for c in "*?["):
            rules.append(("pattern", p.replace("\\", "/").rstrip("/").lower()))
        else:
            rules.append(("exact", canon(p)))
    return rules


def path_matches(path, rules):
    """True if path is one of the rules' files/folders or lies inside one."""
    return bool(path) and any(inside(path, r) if kind == "exact"
                              else fnmatch.fnmatchcase(path, r) or fnmatch.fnmatchcase(path, r + "/*")
                              for kind, r in rules)


def name_matches(name, patterns):
    """True if a file name (lower case) matches one of the wildcard patterns (lower case)."""
    return any(fnmatch.fnmatchcase(name, p) for p in patterns)


# ---------------------------------------------------------------------------------------------------------------------
#  Splitting a command line into pieces
# ---------------------------------------------------------------------------------------------------------------------
#  A single command line can run several commands, joined by ; && || or | (a "pipe" passes one command's output to the
#  next); a single & also separates commands (cmd, and "run in the background" in Bash). The guard looks at each part
#  separately. "Words" are the individual arguments of a command.

# A separator, a quote character, or neither. The & of 2>&1, >& and &> belongs to a redirection and is not a separator.
_SEPARATOR = r"&&|\|\||[;|\n]|(?<![<>&])&(?![&>])"
SEGMENT = re.compile(_SEPARATOR)
_SEPARATOR_OR_QUOTE = re.compile(_SEPARATOR + r"|[\"']")


def join_lines(cmd, powershell):
    """Undo line continuations (a trailing backslash in Bash, a trailing backtick in PowerShell), so that a command
    written over several lines is checked as the one command it is."""
    return re.sub(r"`\r?\n" if powershell else r"\\\r?\n", " ", cmd)


def split_command(cmd):
    """The separate commands in a command line. Separators inside quotes don't count: in grep "a|b" file the | is part
    of the search text. Quoted text is not ignored: check_shell() looks inside it as a possible nested command. If the
    quotes don't pair up (an apostrophe in a heredoc or comment), every separator counts, so nothing can hide."""
    parts, start, quote = [], 0, None
    for m in _SEPARATOR_OR_QUOTE.finditer(cmd):
        tok = m.group()
        if tok in "\"'":
            quote = tok if quote is None else None if quote == tok else quote
        elif quote is None:
            parts.append(cmd[start:m.start()])
            start = m.end()
    if quote:
        return SEGMENT.split(cmd)
    return parts + [cmd[start:]]


def words(seg, posix=True):
    """Split one command into its arguments, respecting quotes and keeping Windows backslashes."""
    try:
        lx = shlex.shlex(seg, posix=posix)
        lx.whitespace_split, lx.escape, lx.commenters = True, "", ""
        return [w.strip("\"'") for w in lx]
    except ValueError:
        return seg.split()


def path_candidates(seg):
    """Every piece of a command that could be a file or folder name. Quoted text is split further, so a path inside
    e.g. python -c "open('C:/x/y')" is found too. Over-collecting is fine: unrelated words simply match no rule."""
    out = {}                                                # a dictionary keeps the order and drops repeats
    for w in words(seg):
        for piece in re.split(r"[\s;|&<>()=,\"'`]+", w):
            if piece.startswith("-") and ":" in piece:      # PowerShell -Path:C:\x
                piece = piece.split(":", 1)[1]
            piece = piece.lstrip("@")                       # curl -d @file: the file's content is sent
            if piece and not piece.startswith("-") and ("://" not in piece or piece.lower().startswith("file:")):
                out[piece] = True
    return list(out)


# cd and its other names at the start of a command part, also behind "then", "(", "{" or PowerShell's if (...) {
_CD = re.compile(r"^\s*(?:(?:then|do|else|if|elif|while|until)\s+|[!({]\s*)*(?:(?:if|elseif|else|foreach|for|while|try|foreach-object|%)(?=[\s({])[^{}]*\{\s*)?"
                 r"(cd|chdir|sl|set-location|pushd|push-location|popd|pop-location)(?=[\s.\\)}]|$)(.*)$", re.I | re.S)
NOWHERE = "$?"   # stands for a folder that can't be known; resolve() gives None for it


def cd_target(seg):
    """If this part of the command changes the current folder, return (how, where to): how is "cd", "push" or "pop"."""
    m = _CD.match(seg)
    if not m:
        return None
    verb = m.group(1).lower()
    how = "pop" if verb.startswith("pop") else "push" if verb.startswith("push") else "cd"
    rest = re.sub(r"\s*(?<![-=])\d?>.*$", "", m.group(2), flags=re.S)           # cd x 2>/dev/null
    toks, skip = [], False
    for w in words(rest.replace("\\ ", "\0")):                                # Bash: cd My\ Folder is one word
        if skip or re.match(r"-\w", w):
            skip = not skip and w.lower() in ("-erroraction", "-ea", "-stackname")
        elif w != "--":
            toks.append(w.replace("\0", " "))
    if len(toks) > 1 and toks[0].lower() == "/d":                             # Command Prompt: cd /d D:\x
        toks = toks[1:]
    if not toks or not toks[0].strip(")}"):
        return how, "~" if how == "cd" else NOWHERE                            # cd alone goes to the home folder
    to = toks[0] if re.search(r"[({]", toks[0]) else toks[0].rstrip(")}")
    return how, NOWHERE if to[0] in "(@+" else to


class Place:
    """The current folder while a command line is read from left to right. here = the folder; known is False after a cd that
    couldn't be worked out (here is then the last known one); by_name is True if it was entered through a variable (cd "$S")."""

    def __init__(self, here, powershell, known=True, by_name=False):
        self.powershell, self.now = powershell, (here, known, by_name)
        self.last, self.pushed, self.brackets = None, [], []       # for cd -, for popd, and for the end of ( ... )

    here = property(lambda self: self.now[0])
    known = property(lambda self: self.now[1])
    by_name = property(lambda self: self.now[2])

    def _open_brackets(self, seg):
        """How many ( and ) of this part belong to another part. Those between quotes are text."""
        opened = closed = 0
        for c in re.sub(r"\"[^\"]*\"|'[^']*'|[^()]", "", seg):
            if c == "(":
                opened += 1
            elif opened:
                opened -= 1
            else:
                closed += 1
        return opened, closed

    def enter(self, seg, names=None):
        """Take note of a cd at the start of a command part. True if there is one."""
        if not self.powershell and "(" in seg:                     # Bash: what happens in ( ... ) ends with the bracket
            self.brackets += [self.now] * self._open_brackets(seg)[0]
        move = cd_target(seg)
        if not move:
            return False
        (how, to), before = move, self.now
        if how == "push":
            self.pushed.append(before)
        if how == "pop":
            self.now = self.pushed.pop() if self.pushed else (self.here, False, False)
        elif to == "-":
            self.now = self.last or (self.here, False, False)
        else:
            path = resolve(to, self.here)
            by_name = path is None or self.by_name and not is_absolute(to)
            path = path or (resolve(names.fill_in(to), self.here) if names else None)
            # A relative cd from an unknown folder leads to an unknown folder.
            known = bool(path) and (self.known or is_absolute(to))
            self.now = (path or self.here, known, by_name)
        self.last = before
        return True

    def leave(self, seg):
        """At the end of a command part: go back if it closes a Bash ( ... )."""
        if not self.powershell and ")" in seg:
            for _ in range(self._open_brackets(seg)[1]):
                self.now = self.brackets.pop() if self.brackets else self.now


def is_absolute(p):
    """True if a path as typed says by itself where it is, whatever the current folder."""
    return bool(re.match(r"[\"']?(?:[a-z]:|[/\\~$%])", p, re.I))


# =====================================================================================================================
#  CHECK A: private folders
# =====================================================================================================================
#  Two ways to notice them:
#   1. Text: the folder name appears anywhere in the command, ignoring spaces, slashes and capitals. Crude, but it also
#      catches paths split across quotes. A command that merely MENTIONS the name is blocked too (accepted trade-off).
#   2. Location: a path in the command or tool call, once resolved (relative paths, junctions), lies inside the folder.
#      This catches "cd <private folder>" followed by a plain relative file name, and junction aliases.
#  Method 1 is used only for folders with "match_name_in_text": true in guard.config.json.
#  Note: searching a PARENT folder (e.g. Grep over a whole drive) is not checked file by file.

def squash(s):
    """Lower case, only letters, digits and '!': 'E:\\!!! My_Docs' -> 'e!!!mydocs'."""
    return re.sub(r"[^a-z0-9!]", "", s.lower())


PROTECTED = {f["path"]: canon(config_path(f["path"])) for f in CONFIG["private_folders"]}
_PROTECTED_TEXT = {squash(os.path.basename(config_path(f["path"]).rstrip("/\\"))): f["path"]
                   for f in CONFIG["private_folders"] if f.get("match_name_in_text")}
_PROTECTED_TEXT.pop("", None)


def protected_text(s):
    """Method 1: the configured name of a private folder whose name appears anywhere in the text, else None."""
    squashed = squash(s)
    return next((name for key, name in _PROTECTED_TEXT.items() if key in squashed), None)


def protected_path(path):
    """Method 2: the configured name of the private folder a resolved path lies in, else None."""
    return next((name for name, root in PROTECTED.items() if path and inside(path, root)), None)


# =====================================================================================================================
#  CHECK B: secret files and login folders
# =====================================================================================================================
#  All lists come from guard.config.json (the default guard.config.json shipped with the plugin is the recommended set):
#    secret_file_names            blocked by name, any folder (.env files, SSH keys, saved-login files, key bundles)
#    secret_file_name_exceptions  names that look like secrets but are templates (.env.example ...): allowed
#    secret_folders               folders where tools keep logins (.ssh, .aws ...): everything inside is blocked
#    key_file_names               certificate-style files (.pem .key .crt ...): often harmless public certificates, so
#                                 the start of the file is checked: blocked only if it contains "PRIVATE KEY", and
#                                 you are asked if it can't be checked
#  Because paths are resolved first, "cat credentials" while already inside ~/.aws is caught too.
#  Limits: secrets kept under ordinary file names (notes.txt) can't be recognized; broad searches are not checked
#  file by file.

SECRET_DIRS = path_rules(CONFIG["secret_folders"])
SECRET_NAMES = [p.lower() for p in CONFIG["secret_file_names"]]
SECRET_EXCEPTIONS = [p.lower() for p in CONFIG["secret_file_name_exceptions"]]
KEY_NAMES = [p.lower() for p in CONFIG["key_file_names"]]


def holds_private_key(path):
    """True / False after reading the start of the file; None if it can't be read (missing, folder, no access)."""
    try:
        with open(path, "rb") as f:
            return b"PRIVATE KEY" in f.read(262144)
    except OSError:
        return None


@functools.lru_cache(maxsize=None)
def secret_check(path, unknown_cert="ask"):
    """Rule B for one resolved path. unknown_cert: answer when a certificate-style file can't be inspected."""
    if not path:
        return None
    if path_matches(path, SECRET_DIRS):
        return "deny", Reason(f"credentials folder ({path})", (path,))
    name = path.rsplit("/", 1)[-1].lower()
    if name_matches(name, SECRET_NAMES) and not name_matches(name, SECRET_EXCEPTIONS):
        return "deny", Reason(f"secrets file ({name})", (path,))
    if name_matches(name, KEY_NAMES):
        pk = holds_private_key(path)
        if pk:
            return "deny", Reason(f"private key file ({name})", (path,))
        if pk is None and unknown_cert:
            return unknown_cert, Reason("key/certificate file that could not be checked for a private key", (path,))
    return None


# =====================================================================================================================
#  CHECK C: self-protection (Claude's settings, hook scripts, instruction files, git's hooks and settings)
# =====================================================================================================================
#  An AI agent should not be able to silently rewrite the rules that watch it. Any CHANGE to these asks you first:
#    - the plugin's folder (scripts, hooks.json, default config) and ~/.claude/guard-and-audit (your own config):
#      ALWAYS, even if the config forgets them
#    - "self_protected_paths" in guard.config.json: files/folders, plain or wildcard (*/.git/hooks = any repository's
#      hooks). The default config lists Claude's settings, ~/.claude/hooks, ~/.claude.json, ~/.gitconfig, .git/hooks
#      and .git/config (all can switch Claude's or git's checks off)
#    - "self_protected_file_names": file names in ANY folder (e.g. CLAUDE.md: instructions Claude follows)
#  Paths are compared by their REAL location, so a junction or symlink that leads to ~/.claude/hooks under another
#  name is recognized as the same folder. For spellings that can't be resolved (paths built from variables), any
#  words listed under "self_protected_text" in guard.config.json also count.
#
#  Which question you get depends on what is touched and how (each is a separate kind for auto_approve_never):
#    settings_change    Claude's own config is changed: its settings, hook scripts, installed plugins, this guard, and
#                       ~/.claude/CLAUDE.md, the instructions for all projects
#    settings_unclear   a program the guard doesn't know is given a file of Claude's config: it may read or change it
#    instruction_file   CLAUDE.md, SKILL.md and the like, in a project or a skill
#    git_settings       git's hooks and git's own settings
#  A command that only READS these places, or only mentions them in a text it writes somewhere else (a document, a
#  commit message, a search term), asks nothing. To tell the difference, the guard looks at each command separately: which
#  program it is, which of its words are files, what the variables in it stand for, and where its output goes.

GUARD_DIR = canon(PLUGIN_DIR)                                       # the safety floor: always protected
CLAUDE_DIR = canon(os.path.join(HOME, ".claude"))
CFG_PATHS = [("exact", GUARD_DIR), ("exact", canon(USER_CONFIG_DIR))] + path_rules(CONFIG["self_protected_paths"])
CFG_NAMES = [p.lower() for p in CONFIG["self_protected_file_names"]]
# Text fallback for spellings the path resolver can't see (e.g. inside a variable-built path). / and \ are the same.
# Whole names only: claude-hooks is not found in claude-hooks-notes.md.
def text_rule(entry):
    """The search pattern for one "self_protected_text" entry."""
    parts = [re.escape(part) for part in re.split(r"[/\\]+", entry.lower())]
    return (r"(?<![\w-])" if entry[0].isalnum() else "") + r"[/\\]+".join(parts) + r"(?![\w-])"


_CFG_WORDS = [text_rule(w) for w in CONFIG["self_protected_text"]]
CFG_TEXT = re.compile("|".join(_CFG_WORDS)) if _CFG_WORDS else None
# A protected place that belongs to git: .git, .gitconfig, or a folder called git-hooks, githooks and the like.
_GIT_PLACE = re.compile(r"(?:^|/)\.?git(?:[-_.]?(?:hooks|config))?(?:/|$)")

SETTINGS, UNCLEAR, INSTRUCTIONS, GIT = "settings_change", "settings_unclear", "instruction_file", "git_settings"
WHAT = {SETTINGS: "Claude settings or hook scripts", INSTRUCTIONS: "an instruction file for Claude",
        GIT: "git hooks or git settings"}
COMMAND_REASON = {SETTINGS: f"command changes {WHAT[SETTINGS]}",
                  UNCLEAR: f"command uses {WHAT[SETTINGS]}, and the guard can't tell whether it changes them",
                  INSTRUCTIONS: f"command may change {WHAT[INSTRUCTIONS]}", GIT: f"command may change {WHAT[GIT]}"}


DOC_NAMES = {"readme.md", "readme.txt", "changelog.md", "license", "license.md", "license.txt"}


def no_config(path):
    """True for a path that can't be config although its folder or name looks like it:
    - documentation such as README.md, which no program follows (unless your config lists that very file);
    - a copy in the temp folder, where no program looks for settings. Claude's real folder and the guard's own always
      count, wherever they are."""
    if path.rpartition("/")[2] in DOC_NAMES and ("exact", path) not in CFG_PATHS:
        return True
    return inside(path, TEMP_ROOT) and not any(inside(path, r) for r in (GUARD_DIR, CLAUDE_DIR, CLAUDE_DIR + ".json"))


def config_kind(path):
    """What a resolved path is, if it is self-protected: SETTINGS, INSTRUCTIONS or GIT (as a Kind), else None."""
    if not path or no_config(path):
        return None
    folder, _, name = path.rpartition("/")
    if path_matches(path, CFG_PATHS):
        # Everything protected in ~/.claude and the guard's own folders is Claude's config, a repository in there too.
        claude = any(inside(path, r) for r in (GUARD_DIR, CLAUDE_DIR, CLAUDE_DIR + ".json"))
        return Kind(GIT if _GIT_PLACE.search(path) and not claude else SETTINGS, (path,))
    if name_matches(name, CFG_NAMES):
        return Kind(SETTINGS if folder == CLAUDE_DIR else INSTRUCTIONS, (path,))
    return None


def text_kinds(text):
    """The same question for text that isn't a clear path: which protected places it names ("self_protected_text")."""
    hits = {m.group().replace("\\", "/") for m in CFG_TEXT.finditer(text.lower())} if CFG_TEXT else set()
    return joined(*({Kind(GIT if _GIT_PLACE.search(h) or "git-hooks" in h else
                          INSTRUCTIONS if h.endswith("claude.md") else SETTINGS, (h,))} for h in sorted(hits)))


# ---- What the programs do ------------------------------------------------------------------------------------------
# Only read, search, print or steer the command line. (Shell words such as "for" and "if" count as harmless programs.)
READ_ONLY_CMDS = set("""
    : cat type get-content gc head tail less more grep egrep fgrep rg findstr select-string sls ls dir get-childitem gci
    get-item gi test-path diff fc cmp comm wc stat file realpath readlink get-filehash resolve-path echo printf dirname
    basename pwd cygpath jq sort uniq cut tr nl tac tree du df md5sum sha1sum sha256sum which where command test [ [[ ]
    awk gawk find sed column paste xxd od strings date seq sleep true false whoami hostname uname ps jobs
    cd pushd popd chdir sl set-location push-location pop-location export local declare readonly set unset shift read
    return exit break continue wait trap for foreach in do done then else elif fi if while until case esac function param
    begin process end try catch finally switch throw ? % where-object foreach-object set-strictmode set-variable new-object
    new-timespan new-guid add-type add-member clear-host out-string out-host out-null out-default import-module start-sleep
    """.split())
READ_ONLY_VERB = re.compile(r"(?:get|select|sort|group|measure|format|convertfrom|convertto|compare|test|resolve|join|split|write|"
                            r"read|show|find)-\w+$")
WRITE_CMDS = set("""
    rm mv tee touch mkdir rmdir ln chmod chown truncate dd install patch unlink shred unzip robocopy xcopy move ren rename del
    erase rd md mklink icacls attrib ri mi rni ac ni clc sponge out-file tee-object
    """.split())
WRITE_VERB = re.compile(r"(?:set|add|clear|remove|move|rename|new|export|expand|update|unblock)-\w+$")
CONTENT_CMDS = {"set-content", "add-content", "clear-content", "out-file", "ac", "clc", "tee-object", "export-csv",
                "export-clixml", "new-item", "ni"}          # their other words are the text to write, not files
DOWNLOADS = {"curl", "wget", "iwr", "invoke-webrequest", "irm", "invoke-restmethod"}
COPY_CMDS = {"cp", "copy", "copy-item", "cpi", "rsync", "scp"}           # change only the place they copy TO
GIT_KEEPS = {"diff", "log", "status", "show", "blame", "ls-files", "ls-tree", "rev-parse", "cat-file", "grep", "shortlog",
             "describe", "check-ignore", "add", "stage", "commit", "push", "fetch", "tag"}   # none of them changes your files
GIT_CHANGES = {"checkout", "restore", "reset", "pull", "merge", "apply", "am", "rm", "mv", "clean", "stash", "rebase",
               "cherry-pick", "revert", "switch", "clone", "init", "submodule", "worktree"}
SHELLS = {"bash", "sh", "zsh", "pwsh", "powershell", "cmd", "wsl", "ssh", "eval", "iex", "invoke-expression", "source", "."}
INTERPRETERS = {"python", "python3", "py", "pythonw", "node", "deno", "bun", "perl", "ruby", "php", "uv", "tsx"}
TEXT_CMDS = {"git", "gh", "tee"}                             # may get long texts, which are messages or documents
# Calls in program code (Python, JavaScript) that write, move or delete a file, with the position of the word that says
# which one. .write_text and the like stand behind the file they write: see write_targets().
CODE_CALLS = [(re.compile(rx, re.I), places) for rx, places in (
    (r"(?<![.\w])open\(", (0,)), (r"\b(?:io|codecs|gzip)\.open\(", (0,)),
    (r"\bos\.(?:remove|unlink|rmdir|removedirs|makedirs|mkdir|truncate|chmod)\(", (0,)),
    (r"\bos\.(?:rename|replace|renames|link|symlink)\(|\bshutil\.move\(", (0, 1)),
    (r"\bshutil\.(?:copy\w*|unpack_archive)\(", (1,)), (r"\bshutil\.rmtree\(", (0,)),
    (r"\b(?:write|append)file(?:sync)?\(|\bcreatewritestream\(|\b(?:unlink|truncate|rm|rmdir|mkdir)sync\(", (0,)),
    (r"\b(?:copyfile|rename|cp|symlink)sync\(|\bcopyfile\(", (0, 1)), (r"\.save\(", (0,)))]
_CODE_METHOD = re.compile(r"((?:\b[\w.]+|\bPath\([^()]*(?:\([^()]*\))?[^()]*\)|\))(?:\s*/\s*\w+)?)\.(?:write_text|write_bytes|unlink|rename|touch|rmdir)\(")
_WRITE_MODE = re.compile(r"\s*(?:mode\s*=\s*)?[\"'][rbt]*[wax+][bt+]*[\"']")
# Code that starts other programs or runs text as code: what it does to files can't be seen.
_CODE_RUNS = re.compile(r"\bsubprocess\b|\bos\.(?:system|popen|exec\w*|spawn\w*|startfile)\b|(?<![.\w])(?:exec|eval)\(|child_process|"
                        r"\bfileinput\b|\b(?:set|add|clear|remove|move|rename|copy|new)-(?:content|item)\b|\bout-file\b|"
                        r"\]::(?:write|append|delete|move|copy|replace|create)\w*\(", re.I)
_NET_FILE = re.compile(r"\[(?:system\.)?io\.(?:file|directory)\]::(\w+)\(\s*([^,)]*)(?:,\s*([^,)]*))?", re.I)

# The start of a command inside another one: $( ... ) or <( ... ), up to the next bracket, or ` ... ` in Bash.
_NESTED = re.compile(r"(?:[$<]\(|`(?=[^`]*`))\s*([^()`]*)")
_VARIABLE = re.compile(r"\$\{?(?:env:|script:|global:)?(\w+)\}?", re.I)
_TOKEN = re.compile(r"(?:\"[^\"]*\"|'[^']*'|[^\s\"'])+|[\"']")
# Programs that only start another one: timeout 60 grep x.
WRAPPERS = {"xargs", "env", "timeout", "nice"}
# Words after which a new command starts within one part: if ...; then rm ..., if (...) { Remove-Item ... }, sudo rm ...
STARTERS = {"then", "do", "else", "!", "&", "sudo", "command", "time", "nohup", "exec"}


class Variables:
    """What the variables of one command line stand for, as far as the text shows it: S=C:/x; rm -rf "$S/y".
    value = the text, or None if it can't be known (a loop, the output of a program, two different values);
    kinds = the self-protected places the variable may point at."""

    def __init__(self, powershell):
        self.powershell, self.known = powershell, {}
        self.functions = set()                                     # names of the functions the command line defines,
        self.deadline = time.monotonic() + CHECK_BUDGET             # when to stop looking things up
        self.writes = False                                        # and whether anything in it can write to a variable place

    def _key(self, name):
        return name.lower() if self.powershell else name          # PowerShell doesn't care about capitals, Bash does

    def set(self, name, value, kinds):
        old = self.known.get(self._key(name))
        if old:
            value, kinds = value if value == old[0] else None, kinds | old[1]
        self.known[self._key(name)] = (value, kinds)

    def kinds(self, text):
        """The self-protected places that the variables in a text may point at. A variable whose value is known is left
        out: fill_in() puts the value in the text, where it is judged like any other path."""
        looked_up = [self.known.get(self._key(m.group(1)), ("", set())) for m in _VARIABLE.finditer(text)]
        return set().union(*(kinds for value, kinds in looked_up if value is None))

    def fill_temp(self, text):
        """The text with Bash's $TEMP, $TMP and $TMPDIR replaced by the temp folder, unless the command gives them another
        value. PowerShell has no such variables of its own: $tmp is anything there."""
        if self.powershell or "$T" not in text and "${T" not in text:
            return text
        return _BASH_TEMP.sub(lambda m: m.group() if (m.group(1) or m.group(2)) in self.known else TEMP.replace("\\", "/"), text)

    def fill_in(self, text):
        """The text with every variable replaced whose value is known. Others stay as they are."""
        if "$" not in text or not self.known:
            return text

        def value(m):
            v = self.known.get(self._key(m.group(1)), (None,))[0]
            return m.group() if v is None or ":" in m.group() else v
        return _VARIABLE.sub(value, text)


_BASH_TEMP = re.compile(r"\$(?:(TMPDIR|TEMP|TMP)\b|\{(TMPDIR|TEMP|TMP)(?::?-[^{}]*)?\})")


def bare(token):
    """A word without the brackets around it and without quotes: '("C:/x")' -> 'C:/x'. $NAME keeps its $."""
    t = re.sub(r"^(?:[@$<]?\(|[{!&])+", "", token)
    if "(" not in t and "{" not in t:
        t = t.rstrip(")};,")
    return t.rstrip(",").replace('"', "").replace("'", "")


def join_paths(seg):
    """PowerShell's (Join-Path a b) written as the path it stands for: "a/b"."""
    return _JOIN_PATH.sub(lambda m: f'"{bare(m.group(1))}/{bare(m.group(2))}"', seg)


_JOIN_PATH = re.compile(r"\(\s*Join-Path\s+(?:-Path\s+)?([^\s()]+)\s+(?:-ChildPath\s+)?(\"[^\"()]*\"|'[^'()]*'|[^\s()]+)\s*\)", re.I)


def commands_in(seg, names):
    """The commands in one part of a command line as (program, its words). There can be several, for example in
    if (Test-Path x) { Remove-Item x }. The program is in lower case, without folder and .exe; it is empty for a
    PowerShell expression such as "some text" or $x.Length."""
    if names.powershell:
        seg = re.sub(r"\b(if|elseif|foreach|for|while|switch|catch|until)\(", r"\1 (", seg, flags=re.I)
    toks, out, start, outer = _TOKEN.findall(seg), [], True, None
    for i, tok in enumerate(toks):
        before = toks[i - 1].lower() if i else ""
        first = (start or before in STARTERS or before in ("=", "-exec", "-execdir") or before.endswith(("{", "("))
                 or re.match(r"(?:[$<]?\(|[{&])+[^\s)}]", tok))
        start = False
        # What $( ... ) prints becomes a word of the command around it: rm $(ls x) removes x. So its words count for both.
        # PowerShell writes it as ( ... ).
        if re.match(r"[$<]?\(" if names.powershell else r"[$<]\(", tok) and out:
            outer = out[-1][1]
        if outer is not None:
            outer.append(tok)
        if not first and out and out[-1][1] is not outer:
            out[-1][1].append(tok)
        if ")" in tok:
            outer = None
        if not first:
            continue
        setting = re.match(r"[A-Za-z_]\w*=(\"?\$\(|`)?", tok)
        if setting and not setting.group(1):                   # NAME=value in front of a program
            start = True
            continue
        word = tok[setting.end():] if setting else tok
        expression = names.powershell and before not in ("&", ".") and re.match(r"(?:[$<@]?\(|\{)*[\"'$@]", word)
        prog = names.fill_in(bare(word)).lower().replace("\\", "/").rstrip("/").split("/")[-1]
        out.append(("" if expression else re.sub(r"\.(?:exe|cmd)$", "", prog), []))
    # xargs, env, timeout and the like start the command that follows their own options.
    for prog, args in list(out):
        if prog in WRAPPERS:
            k = next((k for k, a in enumerate(args) if not re.match(r"-|\d|\{\}|\w+=", a)), None)
            if k is not None:
                out.append((bare(args[k]).lower().split("/")[-1], args[k + 1:]))
    return out


def file_kinds(word, here, names):
    """The self-protected places a word of a command stands for. A word with spaces counts only if all of it is a path:
    otherwise it is a text that mentions one."""
    found, word = names.kinds(word), names.fill_in(word)
    if re.search(r"[$<]\(|`", word):
        return found | mentioned_kinds(word, here, names)      # the output of a command: any place it names may be in it
    if " " in word.strip():
        # A path further on in the words means that this is a text: "see ~/.claude/settings.json".
        text = re.search(r"\s(?:~|[a-z]:|\.{0,2}[/\\]|[$%.])", bare(word), re.I)
        return found if text else found | {config_kind(resolve(bare(word), here))} - {None}
    return found | places_in(word, here)


def places_in(text, here):
    """The self-protected places among all the paths in a text. A path that is none of them by its location still counts if
    it contains one of the "self_protected_text" entries."""
    found = []
    for piece in path_candidates(text):
        path = resolve(piece, here)
        kind = config_kind(path)
        if kind:
            found.append({kind})
        elif not (path and no_config(path)):
            named = text_kinds(path or piece)
            found.append({Kind(k, (path,)) for k in named} if path else named)
    return joined(*found) if found else set()


def mentioned_kinds(text, here, names):
    """Every self-protected place that is named anywhere in a text."""
    found, text = names.kinds(text), names.fill_in(text)
    return found | places_in(text, here)


def output_files(seg):
    """The files that a command part sends its output to with > or >>. A > inside quotes is text."""
    hidden = re.sub(r"\"[^\"]*\"|'[^']*'", lambda m: "_" * len(m.group()), seg)
    for m in re.finditer(r">>?(?![&(])\s*", hidden):
        target = _TOKEN.match(seg, m.end())
        if target and not re.match(r"(?:/dev/null|\$null|nul)\b", target.group(), re.I):
            yield bare(re.split(r"[;|&<>]", target.group())[0])


# PowerShell options that take no value, and options whose value is never the file that gets changed.
SWITCHES = {"-nonewline", "-force", "-append", "-passthru", "-noclobber", "-confirm", "-whatif", "-asbytestream", "-recurse", "-verbose"}
VALUE_OPTS = {"-erroraction", "-ea", "-filter", "-include", "-exclude", "-encoding", "-warningaction"}


def content_target(args):
    """The word that names the file for Set-Content, Out-File and the like: -Path, else the first word that belongs to no
    option. The other words are the text to write."""
    plain = []
    for i, w in enumerate(args):
        low = w.lower()
        if low in ("-path", "-literalpath", "-filepath") and i + 1 < len(args):
            return [args[i + 1]]
        if low.startswith(("-path:", "-literalpath:", "-filepath:")):
            return [w.split(":", 1)[1]]
        if not w.startswith("-") and not (i and args[i - 1].startswith("-") and args[i - 1].lower() not in SWITCHES):
            plain.append(w)
    return plain[:1]


def copy_target(args):
    """The words that say where a copy goes to: the value of -Destination or -t, else the last file named."""
    plain = []
    for i, w in enumerate(args):
        low = w.lower()
        if low in ("-t", "-destination", "--target-directory") and i + 1 < len(args):
            return [args[i + 1]]
        if low.startswith(("--target-directory=", "-destination:")):
            return [w]
        if re.match(r"[\d&]?>", w):
            break
        if not w.startswith("-") and not (i and args[i - 1].lower() in VALUE_OPTS):
            plain.append(w)
    return plain[-1:]


def command_kinds(prog, args, here, names, code):
    """What one command does to self-protected places: a set of kinds, empty if it changes none.
    code: program text that the command gets from a heredoc, else None."""
    def kinds(words_):
        return joined(*(file_kinds(w, here, names) for w in words_ if "<<text" not in w))

    at = {config_kind(here)} - {None}                          # the command runs inside a protected folder
    if prog == "sed" and any(re.match(r"-[a-zA-Z]*i|--in-place", a) for a in args):
        # sed -i changes files. Its first plain word is the replacement rule, unless the rules come with -e or -f.
        files = [a for i, a in enumerate(args) if not a.startswith("-") and (not i or args[i - 1] not in ("-e", "-f"))]
        return kinds(files if "-e" in args or "-f" in args else files[1:])
    if prog == "find" and "-delete" in args:
        return kinds(args) | at
    if not prog or prog[0] in "$[-" and prog != "[" or prog in READ_ONLY_CMDS or prog in WRAPPERS or READ_ONLY_VERB.match(prog):
        return set()                                           # [IO.File]::... in PowerShell: see _NET_FILE below
    if prog == "git":
        sub = (from_sub_command(args) or [""])[0].lower()
        if sub in GIT_KEEPS or not sub:
            return kinds(a for a in args if a.startswith("--output"))
        return kinds(args) | at if sub in GIT_CHANGES else unclear(kinds(args) | at)
    if prog in COPY_CMDS:
        return kinds(copy_target(args))
    if prog == "tar" and re.match(r"-{0,2}[ct]", args[0] if args else ""):       # packs or lists, doesn't unpack
        return set()
    if prog in CONTENT_CMDS:
        return kinds(content_target(args))
    if prog in DOWNLOADS:                                      # change the file they save to
        return kinds(args[i + 1] for i, a in enumerate(args[:-1])
                     if a.lower() in ("-o", "--output", "--output-document", "-outfile"))
    if prog in names.functions:                                # a function that the same command defines
        return kinds(args) if names.writes else unclear(kinds(args))
    if prog in WRITE_CMDS or WRITE_VERB.match(prog):
        return kinds(args)
    if prog in INTERPRETERS:
        if prog in ("perl", "ruby") and any(re.match(r"-[a-z]*i", a) for a in args):
            return kinds(args)
        inline = [a for a in args if re.search(r"\s|\(", a) and not a.startswith("$(")]
        files = [a for a in args if a not in inline]
        if inline or code is not None:
            return code_kinds("\n".join([code or ""] + inline), kinds(files), here, names)
        if "json.tool" in args:
            return set()
        args = files
    if prog in INTERPRETERS or prog in SHELLS:
        # Running an installed plugin's own script is not a change to it. What the script is given is still checked.
        script = next((a for i, a in enumerate(args) if not a.startswith("-") and (not i or args[i - 1].lower() not in
                                                                                  ("-executionpolicy", "-ep"))), None)
        real = resolve(names.fill_in(bare(script)), here) if script else None
        if real and real.endswith((".py", ".ps1", ".sh")) and inside(real, PLUGIN_CACHE):
            args = [a for a in args if a is not script]
        return unclear(kinds(args))
    return unclear(kinds(args) | at)


def call_words(text, start):
    """The words between the brackets of a call in program code, split at the commas that belong to it. start = the
    position after the opening bracket."""
    words_, depth, quote, begin = [], 0, None, start
    for i in range(start, min(len(text), start + 4000)):
        c = text[i]
        if quote:
            quote = None if c == quote and text[i - 1] != "\\" else quote
        elif c in "\"'`":
            quote = c
        elif c in "([{":
            depth += 1
        elif c in ")]}" and depth:
            depth -= 1
        elif c == ")" or c == "," and not depth:
            words_.append(text[begin:i].strip())
            begin = i + 1
            if c == ")":
                break
    return words_


def write_targets(text):
    """The expressions in program code that say which files it writes, moves or deletes."""
    for rx, places in CODE_CALLS:
        for m in rx.finditer(text):
            words_ = call_words(text, m.end())
            if m.group().lower().endswith("open(") and not any(_WRITE_MODE.fullmatch(w) for w in words_[1:]):
                continue                                       # opened for reading
            yield from (words_[k] for k in places if k < len(words_))
    yield from (m.group(1) for m in _CODE_METHOD.finditer(text))


_TEXT_OR_NAME = re.compile(r"[rbuf]{0,2}(\"\"\".*?\"\"\"|'''.*?'''|\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`[^`]*`)"
                           r"|(?<!\.)\b([A-Za-z_]\w*)|(?<=\.)(argv)\b", re.I | re.S)
# Names in an expression that are no variables, only the usual ways to put a path together.
_PATH_WORDS = set("os path join sys str Path pathlib expanduser expandvars abspath realpath resolve dirname basename home cwd getcwd"
                  " environ get env process parent name stem suffix with_suffix with_name fs glob iglob rglob listdir sorted encoding"
                  " utf newline for in if else not and or None True False format replace strip lower tempfile gettempdir mkdtemp".split())


class Code:
    """One piece of program code and what its variables may stand for. Answers are remembered: scripts use the same few
    names over and over."""

    def __init__(self, text, given, here, names):
        self.text, self.given, self.here, self.names = text, given, here, names
        self.known, self.functions = {}, {}
        for m in re.finditer(r"(?:\bdef\s+|\bfunction\s+)(\w+)\s*\(([^()]*)\)|(?:const|let|var)\s+(\w+)\s*=\s*\(([^()]*)\)\s*=>", text):
            params = (m.group(2) or m.group(4) or "").split(",")
            self.functions[m.group(1) or m.group(3)] = [re.split(r"[=:]", q)[0].strip(" *") for q in params]

    def values(self, name):
        """Everything the code gives a variable: name = ..., for name in ..., and what a function of the code is called with:
        def edit(path): ... edit("C:/x"). None stands for a value that isn't in the code."""
        found = [m.group(1) for m in re.finditer(
            rf"(?:^|[;\n(,]|\b(?:const|let|var|for)\b)[ \t]*(?:\w+[ \t]*,[ \t]*)*\b{name}(?:[ \t]*,[ \t]*\w+)*[ \t]*(?:=(?![=>])|\bin\b|\bof\b)[ \t]*([^\n;]+)",
            self.text)]
        for func, params in self.functions.items():
            if name in params:
                k = params.index(name)
                calls = [call_words(self.text, m.end()) for m in re.finditer(rf"(?<!def )(?<!function )\b{func}\(", self.text)]
                found += [c[k] for c in calls if len(c) > k]
        return list(dict.fromkeys(found)) or [None]

    def variable(self, name, depth):
        """(places, path text) for one variable."""
        if name not in self.known:
            self.known[name] = (set(), "")                         # for a variable that is made from itself: s = s + "x"
            found, texts = set(), set()
            for v in self.values(name):
                f, t = self.places(v, depth + 1) if v is not None else ({"?"}, "")
                found |= f
                texts.add(t)
            self.known[name] = (found, texts.pop() if len(texts) == 1 else "")
        return self.known[name]

    def places(self, expr, depth=0):
        """The self-protected places an expression may stand for, and the expression as path text as far as it is known.
        The places contain "?" if a part can't be known."""
        if depth > 6 or len(expr) > 2000:
            return {"?"}, ""
        if time.monotonic() > self.names.deadline:                 # no time left to look: count what is named as changed
            raise TimeoutError
        found, pieces = set(), []
        # Go through texts and names in their order, so that join(H, "settings.json") gives the whole path.
        for m in _TEXT_OR_NAME.finditer(expr):
            if m.group(1):
                piece = m.group(1).strip("\"'`")
                for inner in set(re.findall(r"\{(\w+)\}", piece)):      # f"{folder}/x"
                    f, t = self.variable(inner, depth)
                    found |= f
                    piece = piece.replace("{" + inner + "}", t)
                pieces.append(piece)
            elif "argv" in (m.group(2), m.group(3)):
                found |= self.given                                 # the words the program was started with
            elif m.group(2) not in _PATH_WORDS and m.group(2) not in self.functions:
                f, t = self.variable(m.group(2), depth)
                found |= f
                pieces.append(t)
        path = "/".join(q for q in pieces if q)
        for text in dict.fromkeys([path, *pieces]):
            if text and len(text) < 500 and "\n" not in text:
                found = joined(found, mentioned_kinds(text, self.here, self.names))
        return found, path


def code_kinds(text, given, here, names):
    """Check C for program code (Python, JavaScript...). given: the protected places the program gets as arguments.
    Code that names a protected place and only reads it is fine, and so is code that writes other files. If the guard can't
    tell which file is written, or the code starts other programs, the kinds are the "can't tell" ones."""
    touched = given | mentioned_kinds(text, here, names)
    if not touched and ".claude" not in text.lower() and not config_kind(here):
        return set()
    code, found = Code(text, given, here, names), set()
    try:
        for target in dict.fromkeys(write_targets(text)):
            found = joined(found, code.places(target)[0])
    except TimeoutError:
        return touched
    if "?" in found or _CODE_RUNS.search(text):
        found |= unclear(touched)
    return found - {"?"}


def unclear(kinds):
    """The kinds for a program the guard can't judge: it may only read."""
    return {Kind(UNCLEAR, getattr(k, "places", ())) if k == SETTINGS else k for k in kinds}


def settings_use(seg, here, names, code=None, piped=()):
    """Check C for one part of a command line: the kinds of question it raises (a set, usually empty). piped: the
    protected places that the part before it hands on with a pipe, as in ls ~/.claude/hooks | xargs rm."""
    found = set()
    commands = commands_in(seg, names)
    if commands and commands[0][0] == "find" and any(p in WRITE_CMDS for p, _ in commands[1:]):        # find x -exec rm {} +
        found |= mentioned_kinds(" ".join(commands[0][1]), here, names) | {config_kind(here)} - {None}
    if piped and any((p in WRITE_CMDS or WRITE_VERB.match(p)) and p not in CONTENT_CMDS and p != "tee"
                     and (commands[0][0] == "xargs" or names.powershell and all(a.startswith("-") for a in args))
                     for p, args in commands):
        found |= set(piped)
    for target in output_files(seg):
        found |= file_kinds(target, here, names)
    for method, first, second in _NET_FILE.findall(seg):
        method = method.lower()
        targets = ([second] if method == "copy" else [first, second] if method in ("move", "replace")
                   else [first] if re.match(r"write|append|delete|create|open(?!read|text)|set", method) else [])
        for t in targets:
            found |= file_kinds(bare(t), here, names)
    # Commands inside $( ... ) count as well. Those between quotes are not seen as separate words, so look for them here.
    for part in [seg] + [n for n in _NESTED.findall(seg) if n and not n.startswith("$")]:
        for prog, args in commands_in(part, names):
            found = joined(found, command_kinds(prog, args, here, names, code))
    return found


def assignment(seg, here, names, pipe_follows=False):
    """If this command part gives a variable its value (S=C:/x, $s = 'C:/x', for f in ..., foreach ($f in ...)), remember it.
    True if the part does nothing else. pipe_follows: the value goes through a pipe first ($s = 'a' | ForEach-Object ...), so
    what the variable gets in the end isn't known."""
    m = re.match(r"\s*(?:for\s+(\w+)\s+in\b|foreach\s*\(\s*\$(\w+)\s+in\b)(.*)", seg, re.I | re.S)
    if m:
        # The loop variable takes one value after another, so only the places it may point at are remembered.
        names.set(m.group(1) or m.group(2), None, mentioned_kinds(m.group(3).split("{")[0], here, names))
        return False
    if names.powershell:
        m = re.match(r"\s*[{(]*\s*(?:\[[\w.\[\]]+\]\s*)?\$(?:script:|global:)?(\w+)\s*\+?=(?!=)\s*(.*)", seg, re.S)
    else:
        m = re.match(r"\s*(?:(?:export|local|readonly|declare)\s+(?:-\w+\s+)*)?([A-Za-z_]\w*)=(.*)", seg, re.S)
    if not m:
        return False
    name, text = m.group(1), m.group(2).strip()
    toks = _TOKEN.findall(text)
    if re.fullmatch(r"\"?(?:\$\(\s*pwd(?:\s+-\w)?\s*\)|\$PWD|\(Get-Location\)(?:\.Path)?)\"?", text, re.I):
        names.set(name, here, {config_kind(here)} - {None})
        return True
    if re.fullmatch(r"\"?\$\(\s*mktemp\s[^()]*-d[^()]*\)\"?", text):
        names.set(name, CLAUDE_TEMP + "/s/mktemp", set())      # a new empty temp folder of the command's own
        return True
    joined = re.fullmatch(r"\(?Join-Path\s+(?:-Path\s+)?(\S+)\s+(?:-ChildPath\s+)?(\"[^\"]*\"|'[^']*'|\S+?)\)?", text, re.I)
    if joined:
        text = '"' + bare(joined.group(1)) + "/" + bare(joined.group(2)) + '"'
        toks = [text]
    simple = bool(toks) and not re.search(r"[(`]", toks[0]) and (not names.powershell or len(toks) == 1 and text[:1] in "\"'")
    several = names.powershell and simple and re.search(r"[\"'],", toks[0])        # $s = 'a','b'
    value = None if pipe_follows or several else names.fill_in(bare(toks[0])) if simple else None if toks else ""
    names.set(name, value, mentioned_kinds(toks[0] if simple else text, here, names))
    return len(toks) <= 1 and (simple or not toks)


PLUGIN_CACHE = canon(os.path.join(HOME, ".claude", "plugins", "cache"))   # where installed plugins' files live
TEMP_ROOT = canon(TEMP)
CLAUDE_TEMP = canon(os.path.join(TEMP, "claude"))


# ---- Texts inside a command: heredocs and here-strings ----------------------------------------------------------------
#  cat > notes.md <<'EOF' ... EOF (Bash) and @' ... '@ (PowerShell) put a whole text into a command. Usually it is a
#  document or a script being written, not something that runs now, so its lines must not be read as commands.

def take_out_texts(cmd, powershell):
    """Separate a command line from the texts inside it. Returns (command line, texts). In the command line each text is
    replaced by <<text0, <<text1...; each text is (its lines, True if $( ) inside it is carried out). Only a text with a
    proper end mark is taken out: otherwise its lines stay and are checked as commands, so nothing can hide."""
    if ("@" if powershell else "<<") not in cmd:
        return cmd, []
    out, texts, open_, waiting, i = [], [], [], [], 0        # open_: the quotes and brackets we are inside of
    escape = "`" if powershell else "\\"
    while i < len(cmd):
        c, top = cmd[i], open_[-1] if open_ else ""
        step = 1
        if top == "'":
            if c == "'":
                open_.pop()
        elif c == escape:
            step = 2
        elif cmd.startswith("$(", i):
            open_.append("(")
            step = 2
        elif top == '"':
            if c == '"':
                open_.pop()
        elif powershell and _HERE_STRING.match(cmd, i):
            begin = cmd.index("\n", i) + 1
            end = re.compile(rf"^{cmd[i + 1]}@", re.M).search(cmd, begin)
            if end:
                out.append(f"'<<text{len(texts)}'")
                texts.append((cmd[begin:end.start()], cmd[i + 1] == '"'))
                i = end.end()
                continue
        elif c in "\"'(":
            open_.append(c)
        elif c == ")" and top == "(":
            open_.pop()
        elif c == "#" and (i == 0 or cmd[i - 1] in " \t\n;"):   # a comment; it may hold a lone apostrophe
            end = cmd.find("\n", i)
            step = (end if end >= 0 else len(cmd)) - i
        elif not powershell and _HEREDOC.match(cmd, i):
            m = _HEREDOC.match(cmd, i)
            waiting.append((m.group(3), m.group(1), not m.group(2), len(out)))
            step = m.end() - i
        elif c == "\n" and waiting:
            # The texts start on this next line, one after the other. Find the end mark of each.
            pos, found = i + 1, []
            for mark, tabs, expands, place in waiting:
                end = re.compile(("^\t*" if tabs else "^") + re.escape(mark) + r"[ \t\r]*$", re.M).search(cmd, pos)
                if not end:
                    break
                found.append((place, cmd[pos:end.start()], expands))
                pos = end.end()
            if len(found) == len(waiting):
                for place, text, expands in found:
                    out[place] = f"<<text{len(texts)}"
                    texts.append((text, expands))
                step = pos - i
                out.append("")
                i += step
                waiting = []
                continue
            waiting = []
        out.append(cmd[i:i + step])
        i += step
    return "".join(out), texts


_HERE_STRING = re.compile(r"@[\"'][ \t]*\r?\n")
_HEREDOC = re.compile(r"(?<!<)<<(?!<)(-?)[ \t]*(\\|[\"']?)([A-Za-z_][\w-]*)[\"']?")
_SAVED_TEXT = re.compile(r"\.(?:md|txt|json|jsonc|html?|css|csv|ya?ml|xml|svg|toml|ini|cfg|log|tex|sql|dax|tmdl)$", re.I)


def text_role(number, line, names):
    """What happens to text <<textN of a command line: "shell" = a shell carries it out, "code" = Python, Node... runs it,
    "other" = a program the guard doesn't know gets it, "text" = it is only written down or shown."""
    mark = re.compile(rf"<<text{number}(?!\d)")
    row = next((r for r in line.split("\n") if mark.search(r)), "")
    row_progs = [c[0] for part in split_command(row) for c in commands_in(part, names)]
    if any(p in SHELLS for p in row_progs):
        return "shell"
    if any(p in INTERPRETERS for p in row_progs):
        return "code"
    if names.powershell:
        # The text usually goes into a variable first, so any program in the command that runs code may get it.
        return "code" if any(c[0] in SHELLS or c[0] in INTERPRETERS
                             for part in split_command(line) for c in commands_in(part, names)) else "text"
    # Saved as a script that the same command mentions again, most likely to run it.
    others = line.replace(row, " ")
    for part in split_command(row):
        saved = list(output_files(part)) + [bare(a) for p, args in commands_in(part, names) if p == "tee" for a in args]
        for f in saved:
            name = f.replace("\\", "/").split("/")[-1]
            if len(name) > 2 and name in others and not _SAVED_TEXT.search(name):
                return "code" if re.search(r"\.\w+$", name) and not re.search(r"\.(?:sh|bash|ps1|bat|cmd)$", name) else "shell"
    known = all(not p or p in READ_ONLY_CMDS or READ_ONLY_VERB.match(p) or p in TEXT_CMDS or p in COPY_CMDS or p in WRITE_CMDS
                or p in names.functions for p in row_progs)
    return "text" if known else "other"


# =====================================================================================================================
#  CHECK D: deleting whole folders
# =====================================================================================================================
#  Recognizes the usual "delete a folder and everything in it" commands:
#    rm -r / rm -rf (Linux style), Remove-Item -Recurse (PowerShell; also -Recurse:$true and short forms like -r),
#    rd /s and rmdir /s (Windows Command Prompt).
#  Allowed: targets inside the project or a folder you added to it, and in Claude's own temp folder (%TEMP%\claude).
#  Asks:    targets elsewhere in a temp folder, or targets that can't be worked out (built from variables, after a "cd").
#  Blocks:  everything else, and also a whole project or added folder, its git history (.git), and a whole temp folder.
#           Deleting everything in a folder (rm -rf x/*) counts as deleting the folder.
#  "cd" doesn't change what the project is: after cd C:/x, a delete of "y" is judged as C:/x/y.
#  Targets are resolved, so a junction inside the project that points elsewhere is judged by where it really points.
#  PowerShell can also hand the targets over with a pipe: Get-ChildItem x | Remove-Item -Recurse. They are then looked up in
#  the part before the pipe (see piped_items()).
#  Limits: deleting things INSIDE the project is allowed; wildcards and scripts are not fully understood.

PS_RM = {"remove-item", "rm", "ri", "del", "erase", "rd", "rmdir"}
PS_VALUE_PARAMS = ("-include", "-exclude", "-filter", "-credential", "-stream", "-erroraction", "-ea")


def recursive_targets(seg, powershell):
    """If this command part deletes recursively, return the list of targets (or [""] if it names none), else None."""
    toks = [t.rstrip(",") for t in words(seg, not powershell)]
    out = []
    for i, tok in enumerate(toks):
        # Look only where a command can start: at the beginning, after a starter word, an opening bracket or a
        # NAME=value setting.
        if i:
            before = toks[i - 1].lower()
            if not (before in STARTERS or before.endswith(("{", "(")) or re.match(r"^\w+=", before)):
                continue
        rest = [re.sub(r"^[$({!]+", "", tok)] + toks[i + 1:]
        while len(rest) > 1 and rest[0].lower() in ("cmd", "cmd.exe") and rest[1].lower() in ("/c", "/k"):
            rest = rest[2:]
        out += delete_targets(rest, powershell) or []
    return out or None


def delete_targets(toks, powershell):
    """The targets of one command, given as words, if it is a recursive delete ([""] if it names none), else None."""
    if not toks:
        return None
    prog = toks[0].lower().replace("\\", "/").split("/")[-1].removesuffix(".exe")
    if prog not in PS_RM:
        return None
    args = []
    for a in toks[1:]:
        # The closing bracket of { ... } or ( ... ) ends the command; brackets that belong to a name stay.
        bare = a if "(" in a or "{" in a else a.rstrip(")}")
        if bare:
            args.append(bare)
        if bare != a:
            break
    rec, targets, skip = False, [], False
    if prog == "rm" and not powershell:
        for a in args:
            if a == "--recursive" or re.match(r"^-[a-zA-Z]*[rR][a-zA-Z]*$", a):
                rec = True
            elif not a.startswith("-"):
                targets.append(a)
    else:
        for a in args:
            al = a.lower()
            if skip:
                skip = False
                continue
            name, _, value = al.partition(":")
            if al in ("/s", "-s") or (name.startswith("-r") and "recurse".startswith(name[1:])):
                rec = value not in ("$false", "false", "0")      # -Recurse:$false means NOT recursive
            elif al.startswith(PS_VALUE_PARAMS):
                skip = ":" not in al
            elif al.startswith("-") or (al.startswith("/") and len(al) == 2):
                continue
            else:
                targets.append(a)
    if not rec:
        return None
    return targets or [""]


# The temp folders that all programs share, and Claude's own one with its folder of sessions. None of them may be deleted whole.
_WINDOWS, _DRIVE = os.environ.get("SystemRoot") or "C:/Windows", os.environ.get("SystemDrive") or "C:"
TEMP_FOLDERS = tuple(dict.fromkeys((TEMP_ROOT, canon(_WINDOWS + "/Temp"), canon(_DRIVE + "/temp"), canon(_DRIVE + "/tmp"))))
WHOLE_TEMP = (*TEMP_FOLDERS, CLAUDE_TEMP, CLAUDE_TEMP + "/s")


def added_folders(project):
    """The folders you added to the project (permissions.additionalDirectories) in your own settings, in the project's
    settings.local.json, or in your organization's settings. The project's settings.json is left out on purpose: it can come
    with a downloaded repository, which must not decide where Claude may delete. Folders added with /add-dir for one session
    only are not in any file, so they are not known here."""
    found = []
    for folder, name in ((CLAUDE_DIR, "settings.json"), (project + "/.claude", "settings.local.json"),
                         ((os.environ.get("ProgramFiles") or "C:/Program Files") + "/ClaudeCode", "managed-settings.json")):
        try:
            with open(f"{folder}/{name}", encoding="utf-8-sig") as f:
                listed = json.load(f)["permissions"]["additionalDirectories"]
            found += [resolve(config_path(p), project) for p in listed if isinstance(p, str) and p.strip()]
        except (OSError, ValueError, KeyError, TypeError):
            continue                                               # no such file, or no such list in it
    # A whole drive or a folder that holds your home folder is too much to be treated as a project.
    return [p for p in found if p and not re.fullmatch(r"[a-z]:", p) and not inside(canon(HOME), p)]


def worktrees(project):
    """The project's git worktrees: more checkouts of the same repository in other folders (git worktree add). The repository
    lists them, and each has a .git file that points back. Both must fit, so that a downloaded repository can't claim a folder."""
    found, listed = [], project + "/.git/worktrees"
    try:
        for name in os.listdir(listed):
            with open(f"{listed}/{name}/gitdir", encoding="utf-8") as f:
                link = resolve(f.read().strip(), f"{listed}/{name}")               # <worktree>/.git
            with open(link, encoding="utf-8") as f:
                back = f.read().strip().removeprefix("gitdir:")
            if resolve(back, os.path.dirname(link)) == canon(f"{listed}/{name}"):
                found.append(os.path.dirname(link))
    except (OSError, ValueError, TypeError):
        pass                                                       # no worktrees, or one that is gone: those found so far count
    return found


@functools.lru_cache(maxsize=None)
def project_folders(base):
    """The folders Claude works in: the one the session was started in, its git worktrees, those you added, and the current one
    of the session (base) if it is somewhere else or a git repository of its own. Things in them may be deleted, but not the
    folders themselves."""
    started_in = resolve(os.environ.get("CLAUDE_PROJECT_DIR") or "", base)     # Claude Code tells every hook
    project = started_in or base
    folders = [project, *worktrees(project), *added_folders(project)]
    # Claude's shell stays in a subfolder after a cd. That doesn't make build/ a project, but a repository in there is one.
    if (not any(inside(base, f) for f in folders) or os.path.lexists(base + "/.git")) and not inside(base, CLAUDE_TEMP):
        folders.append(base)
    return tuple(dict.fromkeys(folders))


_EVERYTHING = re.compile(r"(?:/(?:\*+|\*\.\*|\.\*|\.\[!\.\]\*|\{\*,\.\*\}))+$")      # x/*, x/*.*, x/.*


def delete_check(target, here, known, folders):
    """Decision for one recursive-delete target (None = allowed). known is False after a "cd" that couldn't be resolved: a
    relative target is then of unknown location. folders: see project_folders()."""
    path = resolve(target, here)
    if path is None or not (known or is_absolute(target)):
        # A folder in Claude's own temp folder whose name holds a variable ("<scratchpad>/run-$n") is still in there.
        sure = re.split(r"[$%`]", target)[0].replace("\\", "/")
        parent = resolve(sure[:sure.rfind("/") + 1], here) if ".." not in target and (known or is_absolute(sure)) else None
        if parent and inside(parent, CLAUDE_TEMP) and parent not in WHOLE_TEMP:
            return None
        return "ask", f"recursive delete; can't tell where '{target}' is"
    whole = _EVERYTHING.sub("", path)

    def of(what):
        return Reason(f"recursive delete {what}: '{target}'", (path,))

    if any(inside(f, whole) for f in folders):                     # one of the project folders is in what gets deleted
        return "deny", of("of a whole project folder" if any(inside(whole, f) for f in folders) else "outside the project")
    if whole in WHOLE_TEMP:
        return "deny", of("of a whole temp folder")
    if any(inside(path, f) for f in folders):
        return ("deny", of("of a project's git history")) if re.search(r"/\.git(?:/objects|/refs)?$", whole) else None
    if inside(path, CLAUDE_TEMP):
        return None
    if any(inside(path, t) for t in TEMP_FOLDERS):
        return "ask", of("in the shared temp folder")
    return "deny", of("outside the project")


# ---- Deletes that get their targets from a pipe ------------------------------------------------------------------------
LISTS_FOLDER = {"get-childitem", "gci", "dir", "ls"}
NAMES_ITEMS = {"get-item", "gi", "resolve-path", "rvpa", "convert-path"}
LIST_OPTIONS = ("path", "literalpath", "filter", "include", "exclude", "depth", "attributes", "erroraction", "recurse", "directory",
                "file", "force", "hidden", "readonly", "system", "name")
LIST_SHORT = {"s": "recurse", "r": "recurse", "ad": "directory", "af": "file", "ah": "hidden", "ar": "readonly", "as": "system", "ea": "erroraction",
              "lp": "literalpath", "pspath": "literalpath"}
_PIPED_ITEM = re.compile(r"(?:\$\()?\$(?:_|psitem)(?:\.(?:fullname|pspath|path))?\)?", re.I)      # $_, $_.FullName, $($_.FullName)
_QUOTED_OR_VAR = r"(?:\"[^\"]*\"|'[^']*'|\$\w+)"
_LITERAL_LIST = re.compile(rf"[\s@(]*({_QUOTED_OR_VAR}(?:\s*,\s*{_QUOTED_OR_VAR})*)[\s)]*")


def some_of(paths):
    """The same paths after a filter: of "everything in x" only something is left."""
    return [_EVERYTHING.sub("", p.replace("\\", "/")) + "/[some items]" if _EVERYTHING.search(p.replace("\\", "/")) else p for p in paths]


def list_call(args, names):
    """The words of a Get-ChildItem or Get-Item as {option: [values]}; "path" holds what it looks at. None if there is a word
    this script doesn't understand."""
    out, option, more = {}, None, False                            # more: a comma says that the list goes on
    for word in args:
        if re.match(r"\d?>", word):                                # 2>$null
            continue
        if word.startswith(",") and not more:
            return None
        if re.match(r"-[a-z]", word, re.I) and not more:
            name, _, value = word[1:].lower().rstrip(")}").partition(":")
            fits = [LIST_SHORT[name]] if name in LIST_SHORT else [o for o in LIST_OPTIONS if o == name] or [
                o for o in LIST_OPTIONS if o.startswith(name)]
            if len(fits) != 1 or value:
                return None
            out.setdefault(fits[0], [])
            option = fits[0] if LIST_OPTIONS.index(fits[0]) < LIST_OPTIONS.index("recurse") else None
            continue
        if not option and not more:
            option = "filter" if "path" in out or "literalpath" in out else "path"      # the first word is the folder, the second a filter
        values = [names.fill_in(bare(v)) for v in re.findall(r"(?:\"[^\"]*\"|'[^']*'|[^,\"'])+", word)]
        out.setdefault(option, []).extend(v for v in values if v)
        more = word.endswith(",")
        last = option
        option = last if more else None
    return out


def piped_items(seg, piped, names):
    """What a part of a PowerShell command hands on through a pipe, as (paths, sure). paths is None if that can't be told, sure
    is False if a variable is involved. piped: what this part itself got from a pipe, or None.
        Get-ChildItem x -> x/*        Get-ChildItem x -Filter a* -> x/a*        ... | Where-Object {...} -> x/[some items]"""
    unknown, seg = (None, False), join_paths(seg)
    sure = names.fill_in(seg) == seg
    texts = _LITERAL_LIST.fullmatch(seg)
    if texts and not piped:                                        # 'C:/x', $y | Remove-Item -Recurse
        return [names.fill_in(bare(t)) for t in re.findall(_QUOTED_OR_VAR, texts.group(1))], sure
    commands = [c for c in commands_in(seg, names) if c[0]]
    if not commands:
        return unknown
    prog, args = commands[-1]
    low = " ".join(args).lower()
    if piped:
        paths, was_sure = piped
        if paths is None:
            return unknown
        if prog in ("where-object", "where", "?") or prog in ("select-object", "select") and re.match(r"-(?:first|last|skip|index)\b", low):
            return some_of(paths), was_sure
        same = prog in ("sort-object", "sort") or prog in ("select-object", "select") and re.fullmatch(r"-exp\w*\s+fullname\s*", low)
        return (paths, was_sure) if same else unknown
    call = list_call(args, names) if prog in LISTS_FOLDER | NAMES_ITEMS else None
    if call is None or "name" in call:                             # -Name gives names without their folder
        return unknown
    folders = call.get("path", []) + call.get("literalpath", [])
    if prog in NAMES_ITEMS:
        return (folders or None), sure
    chosen = call.get("filter", []) + call.get("include", [])
    paths = []
    for folder in folders or ["."]:
        if re.search(r"[*?]", folder):                             # Get-ChildItem x/a*: the folder already says which ones
            paths.append(folder)
        else:
            paths += [f"{folder}/{name}" for name in chosen or ["*"]]
    return (some_of(paths) if "exclude" in call or "attributes" in call else paths), sure


def delete_results(seg, here, known, by_name, names, base, only_text=False, piped=None):
    """Check D for one part of a command line. here = the current folder at this point, base = the current folder of the
    session, piped = what a pipe hands to this part (see piped_items()), or None. only_text: the part only might be a command.
    Such a text says nothing about where it would run, so only paths that are clearly outside count: the current folder is
    treated like a project.
    A folder that is only known through a variable (S=C:/x; rm -rf "$S/y") is looked up. As the variable might have
    another value than the text suggests, such a target never blocks: at worst you are asked."""
    targets = recursive_targets(names.fill_in(seg), names.powershell)
    if not targets:
        return []
    literal, results = recursive_targets(seg, names.powershell) or [], []
    folders = (*project_folders(base), here) if only_text else project_folders(base)
    for x in dict.fromkeys(targets):
        paths, sure = [x or "."], x in literal                     # also for $HOME and the like: they have only one value
        if piped and (not x or _PIPED_ITEM.fullmatch(x)):
            paths, sure = piped
            if paths is None:
                results.append(("ask", "recursive delete; can't tell where the items from the pipe are"))
                continue
            if x and re.search(r"\bif\b", seg, re.I):              # ForEach-Object { if (...) { Remove-Item $_ -Recurse } }
                paths = some_of(paths)
        for p in paths:
            if only_text and not is_absolute(p) and (resolve(p, here) or "").startswith(here + "/"):
                continue                                           # "rm -rf .git" in a document
            r = delete_check(p, here, known, folders)
            if r and r[0] == "deny":
                if sure and (is_absolute(p) or not by_name):
                    r = "deny", Reason(f"{r[1]} ({r[1].places[0]})", r[1].places)
                else:
                    r = "ask", r[1]
            if r:
                results.append(r)
    return results


# =====================================================================================================================
#  CHECK E: dangerous commands
# =====================================================================================================================
#  Git runs "hooks" (small check scripts) before commits and pushes, for example a secret scanner. These rules stop
#  Claude from switching them off, from disabling this plugin through the claude command line, and from a few
#  commands that can't be undone. They match command TEXT, so quoting such a command in a document can trigger them
#  too.

DANGEROUS = [  # (pattern on the lower-case command, explanation shown to Claude and you); these are blocked
    # git commit --no-verify / -n, git push --no-verify: run without the safety checks.
    # (git also accepts the shortened --no-veri; the optional quote covers "--no-verify".)
    (r"\bgit\b[^;&|\n]*\s[\"']?--no-veri(f|fy)?\b", "git --no-verify skips git's safety checks (hooks)"),
    (r"\bgit\b[^;&|\n]*\scommit\b[^;&|\n]*\s-[a-z]*n[a-z]*\b", "git commit -n skips git's safety checks (hooks)"),
    # git -c core.hooksPath=... (one-off) or git config core.hooksPath ... (permanent) points git at other/no hooks.
    (r"\bgit\b[^;&|\n]*\s[\"']?(-c\s*|--config-env[= ])[\"']?core\.hookspath", "overriding core.hooksPath switches off git's safety checks"),
    (r"\bgit\b[^;&|\n]*\sconfig\b[^;&|\n]*(--unset(-all)?\s+core\.hookspath|\score\.hookspath\s*[=\s]\s*[^\s;&|-])",
     "changing core.hooksPath switches off git's safety checks"),
    (r"\bgit_config_(parameters|count|key_\d+)\b[^\n]*hookspath", "overriding core.hooksPath switches off git's safety checks"),
    # Downloading a script and running it straight away, without anyone seeing it.
    (r"\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^;\n]*\|\s*(sudo\s+)?(sh|bash|zsh|iex|invoke-expression|pwsh|powershell|python3?)\b",
     "download piped straight into a shell"),
    (r"\b(iex|invoke-expression)\s*\(?\s*(\(\s*)?(irm|iwr|invoke-restmethod|invoke-webrequest|new-object\s+(system\.)?net\.webclient)",
     "download executed with Invoke-Expression"),
    # The same thing written as bash <(curl ...), sh -c "$(curl ...)" or [scriptblock]::Create((irm ...)).
    (r"\b(sh|bash|zsh|eval|source)\s+(-\w+\s+)*[\"']?\s*[<$]\(\s*(curl|wget)\b", "download executed by a shell"),
    (r"\[scriptblock\]::create\(\s*\(?\s*(irm|iwr|invoke-restmethod|invoke-webrequest)\b", "download executed as a script block"),
    # Wiping a disk.
    (r"(^|[\s;&|(])(format\s+[a-z]:|format-volume\b|clear-disk\b|initialize-disk\b|diskpart\b|mkfs(\.\w+)?\b)",
     "disk formatting"),
]

def from_sub_command(args):
    """The words of git or claude from the sub-command on (push, commit, plugin...), without the options in front of it.
    A word with spaces is a text, for example a commit message, and is left out."""
    k = 0
    while k < len(args) and args[k].startswith("-"):
        k += 2 if args[k] in ("-C", "-c") else 1
    return [bare(a) for a in args[k:] if not re.search(r"\s", a)]


RISKY = [      # (program, pattern on its words from the sub-command on, explanation); these ask
    # Force push: replaces history on the server; others' work can be lost. "+branch" is the short form;
    # --force-with-lease is the safer variant and is allowed.
    ("git", r"push\b.*(\s--force(?!-with-lease)\b|\s-[a-z]*f[a-z]*\b|\s\+\S|\s--mirror\b)",
     "git force push (rewrites history on the server)"),
    # "claude plugin disable/uninstall ..." or "claude plugin marketplace remove ..." switches plugins off without
    # touching a protected file by name, so this guard could be turned off that way. Applies to every plugin.
    ("claude", r"plugins?\s+(disable|uninstall|remove|rm|marketplace\s+(remove|rm))\b(?!.*\s(?:--help|-h)\b)",
     "command disables or removes a Claude Code plugin (could switch this guard off)"),
]


# =====================================================================================================================
#  CHECK F: scanning a commit for secrets before it is made
# =====================================================================================================================
#  "git commit" saves changes into the project's history; once pushed, a leaked key is public and hard to remove.
#  When a command contains "git commit", the guard asks git which lines are about to be committed and looks for
#  well-known key formats (private keys, AWS/GitHub/GitLab/npm/
#  Anthropic/OpenAI/Slack/Google/Stripe/Azure keys) and secret file names.
#    - found:                                  deny
#    - git couldn't be asked, timed out, or the content was too big to scan fully: ask (never silently "clean")
#  This is an EARLY WARNING only: it guesses the content from the command text before the commit exists, and only
#  for commits Claude makes. For a real check of every commit, also run a dedicated secret scanner (for example
#  gitleaks) as a git pre-commit hook. Broad "looks like a password" rules are left out on purpose: they mostly flag
#  test data, and dedicated scanners handle generic secrets with better rules and allow-lists.

SECRET_STRONG = [
    ("private key", re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY")),
    ("AWS access key", re.compile(r"\bA(?:KI|SI)A[0-9A-Z]{16}\b")),
    ("GitHub token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{50,}")),
    ("Anthropic/OpenAI key", re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}")),
    ("Slack token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}")),
    ("Google API key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b")),
    ("GitLab token", re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}")),
    ("npm token", re.compile(r"\bnpm_[A-Za-z0-9]{36}\b")),
    ("Stripe live key", re.compile(r"\b[rs]k_live_[A-Za-z0-9]{20,}")),
    ("Azure storage key", re.compile(r"AccountKey=[A-Za-z0-9+/=]{40,}")),
    ("PuTTY private key", re.compile(r"\bPuTTY-User-Key-File-\d+: ?\S")),
]
MAX_UNTRACKED, MAX_FILE, MAX_DIFF = 200, 1_000_000, 5_000_000
# The hook is stopped after 10 seconds, which blocks the tool call. These two limits keep the total below that.
CHECK_BUDGET = 3.0  # seconds for looking through the command text; when they run out you are asked
GIT_BUDGET = 5.0    # seconds for all git calls together
# How the changes are listed: added lines only, moved files in full, and no helper programs from the repository's settings
DIFF_OPTS = ["-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/"]
# git options that take a value as the NEXT word (so that word is not mistaken for a file name)
COMMIT_VALUE_OPTS = {"--message", "--file", "--reuse-message", "--reedit-message", "--author", "--date", "--template",
                     "--fixup", "--squash", "--cleanup", "--trailer", "--pathspec-from-file"}
GIT_GLOBAL_VALUE_OPTS = {"-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"}


class ScanIncomplete(Exception):
    """The scan couldn't cover everything; the message says why. Turns into "ask", never into "clean"."""


def commits_worktree(args):
    """True if a "git commit" with these arguments also saves changes that were not staged with "git add" first:
    -a / --all, -p / --patch, or files named on the command line."""
    k = 0
    while k < len(args):
        a = args[k]
        k += 1
        if a == "--":
            return k < len(args)
        if a.startswith("--"):
            name, has_value = a.split("=")[0], "=" in a
            if name in ("--all", "--only", "--include", "--patch", "--interactive", "--pathspec-from-file"):
                return True
            if name in COMMIT_VALUE_OPTS and not has_value:
                k += 1
        elif a.startswith("-") and len(a) > 1:
            # Short options can be joined: -am "text" is -a plus -m with the next word as its value.
            for i, letter in enumerate(a[1:], 2):
                if letter in "aoip":
                    return True
                if letter in "mFCct":                              # takes a value: the rest of the word, or the next one
                    k += i == len(a)
                    break
                if letter in "Su":                                 # takes an optional value, only in the same word
                    break
        elif a:
            return True
    return False


def git_commits(cmd, cwd, powershell, depth=0):
    """Find every 'git ... commit ...' in the command. Yields (repo_or_None, scan_worktree, scan_untracked).
    repo is None when the folder can't be worked out (it depends on a variable)."""
    place = Place(cwd, powershell)
    added = False
    for seg in split_command(join_lines(cmd, powershell)):
        moves = place.enter(seg)
        here, known = place.here, place.known
        place.leave(seg)
        if moves:
            continue
        w = words(seg, not powershell)
        for i, tok in enumerate(w):
            if tok.lower().replace("\\", "/").split("/")[-1].removesuffix(".exe") != "git":
                continue
            repo, ok, j = here, known, i + 1
            while j < len(w) and w[j].startswith("-"):           # git's own options, before the sub-command
                o = w[j]
                if o == "-C" and j + 1 < len(w):                   # -C <folder>: run in that folder (capital C!)
                    r = resolve(w[j + 1], repo)
                    repo, ok = (r, ok) if r else (repo, False)
                    j += 2
                    continue
                j += 2 if o.split("=")[0] in GIT_GLOBAL_VALUE_OPTS and "=" not in o else 1
            sub = w[j].lower() if j < len(w) else ""
            if sub in ("add", "stage"):
                added = True
            elif sub == "commit":
                yield (repo if ok else None), (added or commits_worktree(w[j + 1:])), added
        if depth < 2:                                             # commands nested in powershell -c "..." etc.
            for tok in w:
                if " " in tok.strip() and "commit" in tok.lower():
                    yield from git_commits(tok, here, powershell, depth + 1)
                    yield from git_commits(tok, here, not powershell, depth + 1)


def git_out(repo, deadline, *args):
    """Run git in repo and return its output, within the time left until deadline. Any failure = ScanIncomplete.
    File names are returned unescaped, and the repository's own settings can't make git start a helper program."""
    import subprocess   # loaded only here: it is slow to load, and most calls are not commits
    left = deadline - time.monotonic()
    if left <= 0.2:
        raise ScanIncomplete("ran out of time asking git")
    try:
        r = subprocess.run(["git", "-c", "core.quotePath=off", "-c", "core.fsmonitor=false", "-C", repo, *args],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=left)
    except subprocess.TimeoutExpired:
        raise ScanIncomplete("git took too long")
    except OSError as e:
        raise ScanIncomplete(f"git could not be started ({e})")
    if r.returncode != 0:
        raise ScanIncomplete(f"git {args[0]} failed: {' '.join(r.stderr.split())[:200]}")
    return r.stdout


def scan_text(text, fname, found):
    """Add "<file>: <kind of key>" to found for every well-known key format in text."""
    for name, rx in SECRET_STRONG:
        if rx.search(text):
            found.add(f"{fname}: {name}")


def commit_scan(cmd, cwd, powershell):
    """Check F for a whole command: deny if a commit in it would save a secret, ask if the scan is incomplete."""
    found, problems = set(), []
    deadline = time.monotonic() + GIT_BUDGET
    seen = set()
    for repo, worktree, untracked in git_commits(cmd, cwd, powershell):
        if (repo, worktree, untracked) in seen:
            continue
        seen.add((repo, worktree, untracked))
        if repo is None:
            problems.append("can't tell which repository the commit runs in")
            continue
        try:
            diff = git_out(repo, deadline, "diff", "--cached", *DIFF_OPTS)
            if worktree:       # files staged by the same command, commit -a, or commit <files>/--only
                diff += git_out(repo, deadline, "diff", *DIFF_OPTS)
            if len(diff) > MAX_DIFF:
                problems.append(f"changes too large to scan fully (over {MAX_DIFF:,} characters)")
            # Split at real line ends only: splitlines() also splits at rare characters such as a form feed, and the
            # rest of such a line would lose its "+" and be skipped.
            fname, added = "?", {}
            for ln in diff[:MAX_DIFF].split("\n"):
                if ln.startswith("+"):
                    added.setdefault(fname, []).append(ln)
                if ln.startswith("+++ "):
                    fname = ln[4:].strip().strip('"').removeprefix("b/")
                    r = secret_check(canon(os.path.join(repo, fname)), unknown_cert=None)
                    if r and r[0] == "deny":
                        found.add(f"{fname} (secrets file)")
            for f, lines in added.items():
                scan_text("\n".join(lines), f, found)
            if untracked:      # new files that "git add" in the same command will pick up
                files = git_out(repo, deadline, "ls-files", "--others", "--exclude-standard", "-z").split("\0")
                files = [f for f in files if f and not f.endswith("/")]   # "name/" = another repository inside this one
                if len(files) > MAX_UNTRACKED:
                    problems.append(f"{len(files)} new files; only the first {MAX_UNTRACKED} were scanned")
                for f in files[:MAX_UNTRACKED]:
                    p = os.path.join(repo, f)
                    r = secret_check(canon(p), unknown_cert=None)
                    if r and r[0] == "deny":
                        found.add(f"{f} (secrets file)")
                    try:
                        if os.path.getsize(p) > MAX_FILE:
                            problems.append(f"{f} is too large to scan")
                            continue
                        with open(p, "rb") as fh:
                            data = fh.read()
                    except OSError as e:
                        problems.append(f"{f} could not be read ({e.strerror})")
                        continue
                    if b"\0" in data[:8192]:
                        continue  # binary file: no text secrets to match (key bundles are caught by name above)
                    scan_text(data.decode("utf-8", errors="replace"), f, found)
        except ScanIncomplete as e:
            problems.append(str(e))
    if found:
        return "deny", "commit contains secrets: " + "; ".join(sorted(found)[:8])
    if problems:
        return "ask", Reason("secret scan of this commit is incomplete: " + "; ".join(problems[:4]),
                             [repo for repo, _, _ in seen if repo])
    return None


# =====================================================================================================================
#  CHECK G: blocked websites
# =====================================================================================================================
#  Sites in "blocked_sites" can't be opened in Claude in Chrome or fetched with WebFetch. The site's name is looked for
#  ANYWHERE in the address, so a link that leads there through another site (search?q=example.com, a redirect address,
#  a web archive) is blocked too. Code that Claude runs in a page (javascript_tool) is blocked if it names the site.
#  Limits: most browser actions carry only a tab number, so the guard can't see that a click or a redirect leads to a
#  blocked site, or that a tab already shows one. Shell commands (curl, opening an address from a terminal) are not
#  checked either.

BLOCKED_SITES = [(entry, site_pattern(entry)) for entry in CONFIG["blocked_sites"]]
CHROME = "mcp__claude-in-chrome__"


def blocked_site(text):
    """The configured name of a blocked site that appears in the text, else None. Spellings a browser would accept are
    undone first: %-codes (twice, for an address inside an address), look-alike full-width letters, line breaks."""
    import unicodedata, urllib.parse   # loaded only here: most calls are not web calls, and the guard must start fast
    text = str(text)
    plain = urllib.parse.unquote(urllib.parse.unquote(text))
    plain = re.sub(r"[\t\r\n\u00ad\u200b]", "", unicodedata.normalize("NFKC", plain)).replace("\u3002", ".")
    # The unchanged text is searched too: in code, joining lines could glue a site's name to the next word.
    return next((name for name, rx in BLOCKED_SITES if rx.search(plain.lower()) or rx.search(text.lower())), None)


def check_web(tool, ti):
    """Check G for one web tool call. browser_batch holds a list of browser actions; each is checked as its own call."""
    tool = tool.removeprefix(CHROME)
    if not isinstance(ti, dict):
        text = json.dumps(ti, ensure_ascii=False)              # unexpected layout: look through all of it
    elif tool == "browser_batch":
        actions = ti.get("actions")
        if isinstance(actions, list) and all(isinstance(a, dict) for a in actions):
            return [r for a in actions for r in check_web(str(a.get("name", "")), a.get("input") or {})]
        text = json.dumps(actions, ensure_ascii=False)
    else:
        text = ti.get({"navigate": "url", "WebFetch": "url", "javascript_tool": "text"}.get(tool, "")) or ""
    name = blocked_site(text)
    return [("deny", f"blocked site {name}")] if name else []


# =====================================================================================================================
#  Putting it together
# =====================================================================================================================

def check_command(cmd, cwd, powershell):
    """All checks for a shell command (Bash or PowerShell). Returns a list of (decision, reason)."""
    results, low = [], join_lines(cmd, powershell).lower()
    name = protected_text(cmd)
    if name:
        results.append(("deny", f"command mentions the private folder {name}"))
    results += [("deny", why) for rx, why in DANGEROUS if re.search(rx, low)]
    results += check_shell(cmd, cwd, powershell, cwd)
    results = merged(results)
    if ("ask", COMMAND_REASON[SETTINGS]) in results:         # a certain change says more than "can't tell"
        results = [r for r in results if r != ("ask", COMMAND_REASON[UNCLEAR])]
    return results


# A command that carries out a text it was given: eval "...", iex $x, bash -c "$x", ... | sh
_RUNS_TEXT = re.compile(r"\b(?:eval|iex|invoke-expression)\b|\b(?:bash|sh|zsh|pwsh|powershell|cmd)(?:\.exe)?\s[^\n;|]*(?:-c|-command|/c)"
                        r"\s+[\"']?\$|\|\s*(?:sudo\s+)?(?:bash|sh|zsh|pwsh|powershell|iex)\b", re.I)


# A command that writes to a place given by a variable: rm "$1", sed -i ... $f, Set-Content $p, > $out.
_WRITES_VARIABLE = re.compile(r"(?:\b(?:rm|mv|cp|tee|touch|sed\s+-i|(?:set|add|clear|remove|move|copy|rename|new)-(?:content|item)|out-file)\b"
                              r"[^\n;|]*|>\s*[\"']?|\]::(?:write|append|delete|move|copy|replace|create)\w*\(\s*[\"']?)\$", re.I)


def settings_reasons(kinds, code=None):
    """The questions for these kinds. code: the program text they come from; its line that names the file is then shown."""
    return [("ask", Reason(COMMAND_REASON[k], getattr(k, "places", ()), code and code_line(code, getattr(k, "places", ()))))
            for k in sorted(kinds)]


def code_line(code, places):
    """The first line of program text that names one of these files, else None. Comments only count if nothing else does."""
    names = [p.rstrip("/").rsplit("/", 1)[-1] for p in places]
    lines = [ln.strip() for ln in code.splitlines() if any(n and n in ln.lower() for n in names)]
    return next((ln for ln in lines if not ln.startswith(("#", "//", "*"))), lines[0] if lines else None)


def add_part(results, start, seg):
    """Remember for every new finding (from number start on) which part of the command it comes from."""
    part = re.sub(r"<<text\d+", "<<...", seg).strip()
    for i in range(start, len(results)):
        decision, why = results[i]
        if not getattr(why, "part", None):
            results[i] = decision, Reason(why, getattr(why, "places", ()), part)


def check_shell(cmd, cwd, powershell, base, depth=0, seen=None, deadline=None, names=None, denies=False, start=(True, False)):
    """The checks that look at each part of a command line. Calls itself for quoted commands and for texts inside the
    command; depth, seen and deadline then say how deep it is, which pieces were already checked, and when to stop.
    cwd: the current folder where the command starts, start: whether it is known and was entered through a variable (see
    Place). base: the current folder of the session, which stays the same however deep it goes.
    names: what the variables stand for. denies: the text only might be a command (a document, a message), so
    only findings that block count, and nothing in it raises a question."""
    results, later = [], []
    seen = set() if seen is None else seen
    deadline = deadline or time.monotonic() + CHECK_BUDGET
    names = names or Variables(powershell)
    names.deadline = deadline
    line, texts = (cmd, []) if denies else take_out_texts(join_lines(cmd, powershell), powershell)
    names.functions |= {a or b for a, b in re.findall(r"\bfunction\s+([\w-]+)|(?:^|[\s;])([\w-]+)\s*\(\)\s*\{", line.lower())}
    names.writes = names.writes or bool(names.functions and _WRITES_VARIABLE.search(line))
    runs_text = bool(_RUNS_TEXT.search(line))
    place = Place(cwd, powershell, *start)
    offset, handed_on = 0, set()
    # items: what a pipe hands to the next part. each: the same for a ForEach-Object { ... } that goes on over several parts,
    # braces: how many of its { are still open.
    items, each, braces = None, None, 0
    # At the deepest level quoted text isn't opened any further, so there every separator counts, quoted or not.
    for seg in (split_command(line) if depth < 2 else SEGMENT.split(line)):
        # A single | in front of this part hands on what the part before it lists; PowerShell calls each item $_.
        if not (offset and line[offset - 1] == "|" and line[max(0, offset - 2):offset] != "||"):
            handed_on, items = set(), None
        names.known["_"] = (None, handed_on)
        end, first_new = offset + len(seg), len(results)
        offset = end + (2 if line[end:end + 2] in ("&&", "||") else 1)
        as_typed, seg = seg, seg if denies else names.fill_temp(seg)
        if time.monotonic() > deadline:
            results.append(("ask", "this command is too long to check completely"))
            named = [] if denies else [k for k in text_kinds(line) if k == SETTINGS]
            if named:
                results.append(("ask", Reason(f"command names {WHAT[SETTINGS]} and could not be checked to the end", named[0].places)))
            add_part(results, first_new, as_typed)
            break
        moves = place.enter(seg, names)
        here, known, by_name = place.now
        # A/B: look at every word that could be a path, resolved against the current folder at that point.
        paths = [p for p in (resolve(c, here) for c in path_candidates(seg)) if p]
        if not moves:
            paths.append(here)  # a command run INSIDE a private or secret place counts as touching it
        for p in paths:
            name = protected_path(p)
            if name:
                results.append(("deny", f"command touches the private folder {name}"))
            # A bare name such as k.key that is no file in the current folder is almost always program code, not a key
            # file, so it doesn't ask. It still asks when the current folder isn't certain, or when the name holds a
            # wildcard or brace (*.key), because the shell may turn that into real files.
            folder, _, name = p.rpartition("/")
            not_a_file = known and folder == here and not re.search(r"[*?\[\]{}]", name) and not os.path.lexists(p)
            r = secret_check(p, unknown_cert=None if p == here or not_a_file else "ask")
            if r:
                uses = "command uses a " if r[0] == "ask" else "command touches a "
                results.append((r[0], Reason(uses + r[1], getattr(r[1], "places", ()))))
        # D: recursive deletes
        if items and re.search(r"(?:%|\bforeach(?:-object)?)\s*\{", seg, re.I):
            each, braces = items, 0
        results += delete_results(seg, here, known, by_name, names, base, denies, items or each)
        items = piped_items(seg, items, names) if line[end:end + 1] == "|" and line[end:end + 2] != "||" else None
        if each:
            shown = re.sub(r"\"[^\"]*\"|'[^']*'", "", seg)
            braces += shown.count("{") - shown.count("}")
            each = each if braces > 0 else None
        progs = []
        view = join_paths(seg) if names.powershell else seg
        if not denies:
            # C: changes to Claude's settings, instruction files and git's settings
            only_sets = assignment(view, here, names, line[end:end + 1] == "|" and line[end:end + 2] != "||")
            code = None
            for n in map(int, re.findall(r"<<text(\d+)", seg)):
                text, expands = texts[n]
                role = text_role(n, line, names)
                if role == "shell":
                    results += check_shell(text, here, powershell, base, depth, seen, deadline, names, start=(known, by_name))
                    continue
                if role == "code":
                    code = (code or "") + text
                    if not any(c[0] in INTERPRETERS for c in commands_in(seg, names)):
                        results += settings_reasons(code_kinds(text, set(), here, names), text)
                elif role == "other":
                    results += settings_reasons(unclear(mentioned_kinds(text, here, names)), text)
                if expands:                                        # $( ... ) in the text is carried out right away
                    for inner in _NESTED.findall(text):
                        if depth < 2:
                            results += check_shell(inner, here, powershell, base, depth + 1, seen, deadline, names, start=(known, by_name))
                later.append((text, here))
            if not only_sets:
                results += settings_reasons(settings_use(view, here, names, code, handed_on), code)
            handed_on = handed_on | mentioned_kinds(seg, here, names)
            commands = commands_in(seg, names)
            progs = [c[0] for c in commands]
            results += [("ask", why) for prog, rx, why in RISKY for c, args in commands
                        if c == prog and re.match(rx, " ".join(from_sub_command(args)).lower())]
        # Quoted text may be a command of its own: powershell -c "...", bash -c '...', cmd /c "...". Which shell will read
        # it is not known, so it is checked as both. For programs that only take it as a message, a search term or program
        # code, it is checked for blocked things only.
        only_text = denies or not any(p in SHELLS for p in progs) and not runs_text and all(
            not p or p in INTERPRETERS or p in TEXT_CMDS or p in READ_ONLY_CMDS or READ_ONLY_VERB.match(p) or p in WRITE_CMDS
            or p in CONTENT_CMDS or p in COPY_CMDS or WRITE_VERB.match(p) or p[0] in "$[" for p in progs)
        if depth < 2:
            for w in words(seg, not powershell):
                if " " not in w.strip():
                    continue
                w = w if only_text else re.sub(r"^\w+=", "", w)      # C="rm x"; eval $C
                for ps in (powershell, not powershell):
                    if (w, here, known, ps, only_text) not in seen:
                        seen.add((w, here, known, ps, only_text))
                        results += check_shell(w, here, ps, base, depth + 1, seen, deadline, None if only_text else names, only_text,
                                               (True, False) if only_text else (known, by_name))
        add_part(results, first_new, as_typed)
        place.leave(seg)
    # The texts last: they can be long, and the commands themselves matter more if the time runs out.
    for text, at in later:
        results += check_shell(text, at, powershell, base, depth, seen, deadline, None, True)
    if denies:
        # Running out of time is still worth a question: a part of the text was not looked at.
        return [r for r in results if r[0] == "deny" or "too long" in r[1]]
    return results


def ask_kind(reason):
    """Which kind of question a reason belongs to (see ASK_KINDS), or None if it fits none (it then waits for you)."""
    return next((kind for kind, text in ASK_KINDS if text in reason), None)


def may_auto_approve(kinds, cfg):
    """True if a question with these kinds may be approved when nobody answers. One excluded or unknown kind is enough
    to make it wait for you."""
    return bool(cfg["auto_approve_asks"] and kinds
                and all(k and k not in cfg["auto_approve_never"] for k in kinds))


def decide(d):
    """The guard's answer for one hook input: ("deny" | "ask", reason), or None to let the call go ahead."""
    return strongest(findings(d))


def strongest(results):
    """The finding that counts: "deny" beats "ask"; within the same decision, the first one found."""
    return next((r for r in results if r[0] == "deny"), results[0] if results else None)


def findings(d):
    """Everything the checks have to say about one hook input: a list of ("deny" | "ask", reason)."""
    tool, ti = d.get("tool_name", ""), d.get("tool_input") or {}
    cwd = canon(d.get("cwd") or os.getcwd())
    results = [("ask", Reason(CONFIG_ERROR + "; fix it to stop these questions", (canon(CONFIG_FILE),)))] if CONFIG_ERROR else []
    if tool in ("Bash", "PowerShell"):
        cmd = ti.get("command") or ""
        results += check_command(cmd, cwd, tool == "PowerShell")
        if "git" in cmd.lower() and "commit" in cmd.lower():
            r = commit_scan(cmd, cwd, tool == "PowerShell")
            if r:
                results.append(r)
    elif tool == "WebFetch" or tool.startswith(CHROME):
        results += check_web(tool, ti)
    else:
        # File tools: check every argument that names a file, folder or search location.
        writes = tool in ("Edit", "Write", "MultiEdit", "NotebookEdit")
        for key in ("file_path", "notebook_path", "path", "glob", "pattern"):
            v = ti.get(key)
            if not isinstance(v, str) or not v or (key == "pattern" and tool == "Grep"):  # Grep pattern = search text
                continue
            name = protected_text(v)
            if name:
                results.append(("deny", f"private folder {name}"))
            p = resolve(v, cwd)
            if not p:
                continue
            name = protected_path(p)
            if name:
                results.append(("deny", f"private folder {name}"))
            r = secret_check(p, unknown_cert="ask" if tool == "Read" else None)
            if r:
                results.append(r)
            kind = config_kind(p) if writes and key in ("file_path", "notebook_path") else None
            if kind:
                results.append(("ask", Reason(f"edit to {WHAT[kind]}", (p,))))
    return results


def real_name(path):
    """A path the way Windows shows it: with its capital letters, as far as it exists, and with backslashes."""
    try:
        shown = os.path.realpath(path)
    except (OSError, ValueError):
        shown = path
    return (shown if canon(shown) == path else path).replace("/", os.sep)


def shown_places(why, call):
    """The files or folders a reason is about, the most telling ones first, as [(label, text, path)]. A file that is only
    known by a piece of its path (built from a variable) is described with that piece."""
    paths, pieces = [], []
    for p in getattr(why, "places", ())[:40]:
        inner = re.search(r"/([a-z]:/.*)", p)                      # two paths that were glued together: the second one counts
        p = inner.group(1) if inner else p
        (paths if re.match(r"[a-z]:/|//", p) else pieces).append(p)
    exists = {p: os.path.lexists(p) for p in paths}
    keep = []
    for p in sorted(exists, key=lambda p: not exists[p]):
        same_name = any(k.rsplit("/", 1)[-1] == p.rsplit("/", 1)[-1] for k in keep)
        if not (any(q.startswith(p + "/") for q in paths) or same_name and not exists[p]):      # not the folder of another one
            keep.append(p)
    out = []
    for p in keep:
        shown = real_name(p)
        if not exists[p]:                                          # not on the disk: use the capital letters of the command
            whole = re.search(r"[/\\]+".join(map(re.escape, p.split("/"))), call, re.I)
            head, sep, name = shown.rpartition(os.sep)
            typed = re.search(re.escape(name), call, re.I)
            shown = re.sub(r"[/\\]+", re.escape(os.sep), whole.group()) if whole else head + sep + (typed.group() if typed else name)
        out.append(("Folder" if os.path.isdir(p) or ask_kind(why) == "recursive_delete" else "File", shown, p))
    pieces = [t for t in pieces if not any(t in p for p in keep)]
    return out + [("File", f'not known exactly, its path contains "{t}"', t) for t in pieces[:1]]


def config_entry(why, places):
    """The config field and value that a reason comes from, as 'field: "value"'. None for a rule that is built in."""
    listed = re.search(r"\b(private folder|blocked site) (.+)$", why)
    if listed:
        return {"private folder": "private_folders", "blocked site": "blocked_sites"}[listed.group(1)] + f': "{listed.group(2)}"'

    def name_is(p, entry):
        return name_matches(p.rsplit("/", 1)[-1], [entry.lower()])

    def path_is(p, entry):
        return path_matches(p, path_rules([entry]))

    if ask_kind(why) in ("settings_change", "settings_unclear", "instruction_file", "git_settings"):
        fields = [("self_protected_paths", path_is), ("self_protected_file_names", name_is),
                  ("self_protected_text", lambda p, entry: re.search(text_rule(entry), p))]
    elif ask_kind(why) == "key_file" or "private key file" in why:
        fields = [("key_file_names", name_is)]
    elif "credentials folder" in why:
        fields = [("secret_folders", path_is)]
    elif "secrets file" in why:
        fields = [("secret_file_names", name_is)]
    else:
        return None
    for p in places:
        for field, fits in fields:
            for entry in CONFIG[field]:
                if fits(p, entry):
                    return f'{field}: "{entry}"'
    return None


MAX_PART = 140  # characters of the command shown in a question


def shown_part(why, call):
    """The part of the command that set off a question, shortened around the file name or word it is about. None if that is
    the whole command, which Claude Code shows anyway."""
    part = " ".join((getattr(why, "part", None) or "").split())
    if not part or part == " ".join(call.split()) and len(part) <= MAX_PART:
        return None
    part = re.sub(r"^(?:(?:do|then|else)\s|[{(]\s*)+", "", part)
    look_for = [p.rsplit("/", 1)[-1] for p in getattr(why, "places", ())] + re.findall(r"'([^']+)'", why)
    look_for += {"force_push": ["push"], "plugin_disable": ["plugin"]}.get(ask_kind(why), [])
    at = next((k for k in (part.lower().find(w.lower()) for w in look_for if w) if k >= 0), 0)
    start = max(0, at - MAX_PART // 2) if at > MAX_PART * 2 // 3 else 0
    return ("..." if start else "") + part[start:start + MAX_PART] + ("..." if len(part) > start + MAX_PART else "")


def details(why, call):
    """What a question says about one reason, as [(label, text)]: the file or folder, the part of the command, and the
    rule with the config entry it comes from."""
    places = shown_places(why, call)
    lines = [(label, text) for label, text, _ in places[:2]]
    if len(places) > 2:
        lines.append(("Also", f"{len(places) - 2} more"))
    part = shown_part(why, call)
    if part:
        lines.append(("Stopped at" if "too long" in why else "Found in", part))
    entry = config_entry(why, [p for _, _, p in places])
    return lines + [("Rule", (ask_kind(why) or "other") + (f", from {entry}" if entry else " (built in)"))]


MAX_REASONS = 4  # reasons shown in one question; the log has them all


def question(reasons, call, answer):
    """The text you see when the guard asks: what it found, in which file, by which rule and config entry, and whether the
    call is approved automatically. Short lines, so that it can be read at a glance."""
    groups = {}
    for why in reasons:                                            # rm -rf a b c: one reason, not three
        groups.setdefault((ask_kind(why), getattr(why, "part", None) or why), []).append(why)
    head, out = "\U0001F536 GUARD ASKS", []
    for n, same in enumerate(list(groups.values())[:MAX_REASONS], 1):
        text = same[0] + (f" (and {len(same) - 1} more like this)" if len(same) > 1 else "")
        out.append(f"{head}: {text}" if len(groups) == 1 else f"{n}. {text}")
        out += [f"{'' if len(groups) == 1 else '   '}{label}: {text}" for label, text in details(same[0], call)]
    if len(groups) > 1:
        out.insert(0, f"{head}, for {len(groups)} reasons:")
    if len(groups) > MAX_REASONS:
        out.append(f"...and {len(groups) - MAX_REASONS} more, see the log")
    own = os.path.join(USER_CONFIG_DIR, "guard.config.json")
    # The plugin's default is replaced by every update, so changes belong in a copy.
    where = real_name(canon(CONFIG_FILE)) + ("" if canon(CONFIG_FILE) == canon(own) else f" (the default; to change it, copy it to {own})")
    return hooklib.redact("\n".join([*out, f"Auto-approve: {answer}", f"Config: {where}"]))


def log_text(why, call):
    """One reason with its details, for the log: all on one line."""
    return f"{why} (" + "; ".join(f"{label.lower()}: {text}" for label, text in details(why, call)) + ")"


def approval_text(kinds, cfg):
    """Whether a question is approved automatically, and which config field and value decide that."""
    if not cfg["auto_approve_asks"]:
        return "no, because auto_approve_asks is false"
    never = [f'"{k}"' for k in kinds if k in cfg["auto_approve_never"]]
    if never:
        return f"no, because auto_approve_never contains {' and '.join(never)}"
    if not may_auto_approve(kinds, cfg):
        return "no, this question always waits"
    listed = " and ".join(f'"{k}"' for k in kinds) + (" is not" if len(kinds) == 1 else " are not") + " in auto_approve_never"
    return f"yes, if you don't answer (auto_approve_after_seconds: {cfg['auto_approve_after_seconds']}; {listed})"


def deny_hint(reason):
    """Plain advice appended to a DENY message (shown to Claude, not written to the log), so Claude knows WHY it was
    blocked and does not retry the same command. Matched on the start of the reason text."""
    if "private key file" in reason:
        return ("This file contains a private key. Do not read it or print it; ask the user.")
    if "credentials folder" in reason:
        return ("Everything inside this folder (SSH, AWS, Azure, GPG, kube, gh logins) is off limits. Do not retry or "
                "work around it; ask the user.")
    if "secrets file" in reason:
        return ("The guard matched a whole file NAME (shown in brackets, from secret_file_names in "
                "guard.config.json, e.g. .env, id_rsa, *.pfx) in the command or path. It also matches "
                "when the name is only mentioned as text (a search pattern, a comment, a test string). Retrying "
                "unchanged will be blocked again. If the name is just text, leave it out or reword it (for a test, "
                "use a different file name). If you really need the file, do not access it; ask the user.")
    if "private folder" in reason:
        return ("This folder is private and must not be read, listed or changed, and a command that merely mentions "
                "its name is blocked too. Do not retry or work around it (other commands, helper scripts, "
                "variables); ask the user.")
    if reason.startswith("blocked site"):
        return ("The user has put this website off limits. Do not open it another way (links, redirects, search "
                "results, scripts, shell commands, another browser) and do not use a tab that already shows it; ask the "
                "user. An address that only mentions the site, such as a web search for its name, is blocked too.")
    if "recursive delete of" in reason:
        return ("This would delete a whole project, its git history or a whole temp folder. Delete only the folders in it that "
                "are no longer needed, by name, or ask the user to do it.")
    if "recursive delete" in reason:
        return ("Recursive deletes are only allowed inside the project, the folders the user added to it, and Claude's own temp "
                "folder. Delete specific files, or ask the user to delete this folder.")
    if reason.startswith("download"):
        return ("Download to a file first, read it, then run it separately. If the 'pipe' is only text inside a "
                "quoted search pattern, change the pattern. Retrying unchanged will be blocked again.")
    if reason.startswith(("git ", "changing core", "overriding core")):
        return "Do not skip git's safety checks; run the normal command instead, or ask the user."
    if reason.startswith("commit contains secrets"):
        return "Remove the listed secrets from the staged changes, then commit again. Do not bypass the scan."
    return "Do not retry the same command unchanged; change the approach or ask the user."


def main():
    """Read the hook input, decide, print the answer for Claude Code, then write the decision to the log."""
    d, results = {}, []
    try:
        d = hooklib.read_hook_input()
        results = findings(d)
    except Exception as e:  # a bug in this script must never silently allow: ask the human instead
        results = [("ask", "the guard ran into a problem and could not check this call, so please judge it yourself "
                           f"(details: {type(e).__name__}: {e})")]
        # A change to Claude's settings must not slip through as merely "not checked".
        if d.get("tool_name") not in ("Read", "Grep", "Glob") and SETTINGS in text_kinds(json.dumps(d.get("tool_input"))):
            results.append(("ask", f"it names {WHAT[SETTINGS]}"))
    r = strongest(results)
    if r:
        # Every reason for this decision, not only the first: one of them may be why a question has to wait.
        reasons = [reason for decision, reason in merged(results) if decision == r[0]]
        why = "; ".join(reasons)
        outcome = ""
        if r[0] == "ask":
            outcome, answer = "waits for your answer", "no, waits for you"
            call = str(hooklib.call_text(d))
            try:
                why = "; ".join(log_text(reason, call) for reason in reasons)
                kinds = sorted({ask_kind(reason) or "" for _, reason in results})
                answer = approval_text(kinds, CONFIG)
            except Exception:
                pass  # the reasons without the details
            try:
                # The note must exist before Claude Code opens the prompt, so it is written before the answer.
                kinds = sorted({ask_kind(reason) or "" for _, reason in results})
                if may_auto_approve(kinds, CONFIG):
                    hooklib.save_note(d, why, kinds)
                    outcome = f"approved automatically after {CONFIG['auto_approve_after_seconds']} s without an answer"
            except Exception:
                answer = "no, waits for you"                      # without a note the question simply waits for you
        else:
            entries = [config_entry(reason, getattr(reason, "places", ())) for reason in reasons]
            why += "".join(f" | config: {entry}" for entry in dict.fromkeys(entries) if entry)
        # The answer is printed before the log line is written, so a slow log write can never delay it past the hook's timeout.
        # The symbol makes guard prompts easy to tell apart from Claude Code's own permission prompts.
        msg = f"⛔ GUARD DENIED (guard.py): {why} | {deny_hint(r[1])}"
        if r[0] == "ask":
            try:
                msg = question(reasons, call, answer)
            except Exception:                                    # a plain text is better than no question
                msg = f"\U0001F536 GUARD ASKS: {'; '.join(reasons)}\nAuto-approve: {answer}"
        json.dump({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": r[0],
                                          "permissionDecisionReason": msg}}, sys.stdout)
        sys.stdout.flush()
        try:
            hooklib.append_log([d.get("session_id", ""), r[0].upper(), d.get("tool_name", ""), d.get("cwd", ""),
                                hooklib.redact(hooklib.call_text(d))[:2000], d.get("tool_use_id", ""),
                                "# " + hooklib.redact(why) + (f" | {outcome}" if outcome else "")])
        except Exception:
            pass  # the log is diagnostic only; a failed write must not change the decision
    try:
        keep_working_copy()
    except Exception:
        pass  # no spare copy this time; the next call tries again
    sys.exit(0)


if __name__ == "__main__":
    main()
