# =====================================================================================================================
#  guard.py: Claude Code's safety check that runs BEFORE a tool call
# =====================================================================================================================
#
#  WHAT IT IS
#  Before Claude runs a shell command or touches a file, Claude Code gives this script a description of what Claude is
#  about to do. The script looks at it and gives one of three answers:
#    - say nothing:   the action goes ahead (Claude's normal permission rules still apply).
#    - "ask":         Claude Code stops and asks YOU to approve or refuse the action. This is an approval prompt, not a block.
#                     If you don't answer within a minute, auto_approve.py approves it for you, unless it is one of the
#                     kinds you excluded (see AUTOMATIC APPROVAL below).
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
#    C. Self-protection: changing Claude's settings, these hook scripts, or the global git hooks asks you first, so
#       Claude can't quietly switch the guard off. Paths are "resolved": shortcut folders (Windows junctions) that point
#       at the same files are recognized too. Simply reading those files is allowed.
#    D. Folder deletion: deleting a whole folder outside the project Claude is working in is blocked.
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
#  typo can't silently disable protection. The plugin's own folder and ~/.claude/guard-and-audit are always
#  self-protected (check C): changing them asks you first.
#
#  AUTOMATIC APPROVAL OF UNANSWERED QUESTIONS
#  Settings auto_approve_asks (on by default), auto_approve_after_seconds (60) and auto_approve_never (by default:
#  changes to Claude's settings, switching plugins off, force pushes). When a question may be approved, this script
#  leaves a pending note (see hooklib.py); auto_approve.py does the waiting and approving, and logs it as AUTO.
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
_TEMP_VARS = ("$env:temp", "${env:temp}", "%temp%", "$tmpdir", "${tmpdir}", "/tmp")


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
                 "auto_approve_never": ["settings_change", "plugin_disable", "force_push"]}
AUTO_SECONDS = (10, 540)   # allowed waiting times; the longest must stay below the hook's 600-second timeout
# The kinds of question, recognized by a text in the reason. A reason that matches none (a guard problem, a broken
# config, a command too long to check completely) means the call wasn't fully checked: it always waits for you.
ASK_KINDS = [("settings_change", "Claude settings, hook scripts or git hooks"),
             ("plugin_disable", "disables or removes a Claude Code plugin"),
             ("force_push", "git force push"),
             ("recursive_delete", "recursive delete"),
             ("key_file", "could not be checked for a private key"),
             ("commit_scan", "secret scan of this commit is incomplete")]
# Old key names: using one is an error (asks about every call) so a renamed rule can't silently stop working.
RENAMED_KEYS = {"extra_secret_file_names": "secret_file_names", "extra_secret_folders": "secret_folders"}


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


def load_config():
    """Returns (settings, error). Missing, unreadable or malformed file = empty settings + error message (decide()
    then asks about every call, so deleting the file or a typo can't silently switch protection off)."""
    broken = {k: list(v) for k, v in CONFIG_DEFAULTS.items()}
    broken.update(AUTO_DEFAULTS, auto_approve_asks=False)       # an unusable config never approves anything
    cfg = dict(broken, **AUTO_DEFAULTS)
    if not os.path.exists(CONFIG_FILE):
        return broken, f"guard.config.json is missing ({CONFIG_FILE}); reinstall the plugin or restore your own copy"
    try:
        with open(CONFIG_FILE, encoding="utf-8-sig") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            raise ValueError("top level must be a JSON object { ... }")
        for key in data:
            if key in RENAMED_KEYS:
                raise ValueError(f'"{key}" was renamed to "{RENAMED_KEYS[key]}"')
            if not key.startswith("_") and key not in CONFIG_DEFAULTS and key not in AUTO_DEFAULTS:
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
                    site_pattern(item)                      # raises an error if it isn't a site name
            cfg[key] = val
        cfg.update({key: data[key] for key in AUTO_DEFAULTS if key in data})
        if not isinstance(cfg["auto_approve_asks"], bool):
            raise ValueError('"auto_approve_asks" must be true or false')
        seconds, (low, high) = cfg["auto_approve_after_seconds"], AUTO_SECONDS
        if type(seconds) is not int or not low <= seconds <= high:
            raise ValueError(f'"auto_approve_after_seconds" must be a whole number from {low} to {high}')
        never, kinds = cfg["auto_approve_never"], [k for k, _ in ASK_KINDS]
        if not isinstance(never, list) or any(k not in kinds for k in never):
            raise ValueError('"auto_approve_never" must be a list [ ... ] of: ' + ", ".join(kinds))
        return cfg, None
    except (OSError, ValueError) as e:
        return broken, f"guard.config.json can't be used ({e})"


CONFIG, CONFIG_ERROR = load_config()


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


def cd_target(seg):
    """If this part of the command changes the current folder (cd / Set-Location / pushd), return where to."""
    m = re.match(r"^\s*(?:cd|pushd|set-location|sl|chdir)(?:\s+(?:-path|-literalpath)\b)?\s+(.+?)\s*$", seg, re.I)
    return m.group(1).strip().strip("\"'") if m else None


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
        return "deny", f"credentials folder ({path})"
    name = path.rsplit("/", 1)[-1].lower()
    if name_matches(name, SECRET_NAMES) and not name_matches(name, SECRET_EXCEPTIONS):
        return "deny", f"secrets file ({name})"
    if name_matches(name, KEY_NAMES):
        pk = holds_private_key(path)
        if pk:
            return "deny", f"private key file ({name})"
        if pk is None and unknown_cert:
            return unknown_cert, f"key/certificate file {name} could not be checked for a private key"
    return None


# =====================================================================================================================
#  CHECK C: self-protection (Claude's settings, hook scripts, global git hooks)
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
#  Shell commands: a command part that names one of these places asks, unless it only READS (cat, type, Get-Content,
#  grep, ls, git diff/log/status...) and writes no file (no ">"). Reading with the Read tool is never affected.

GUARD_DIR = canon(PLUGIN_DIR)                                       # the safety floor: always protected
CFG_PATHS = [("exact", GUARD_DIR), ("exact", canon(USER_CONFIG_DIR))] + path_rules(CONFIG["self_protected_paths"])
CFG_NAMES = [p.lower() for p in CONFIG["self_protected_file_names"]]
# Text fallback for spellings the path resolver can't see (e.g. inside a variable-built path). / and \ are the same.
_CFG_WORDS = [r"[/\\]+".join(re.escape(part) for part in re.split(r"[/\\]+", w.lower()))
              for w in CONFIG["self_protected_text"]]
CFG_TEXT = re.compile("|".join(_CFG_WORDS)) if _CFG_WORDS else None
READ_ONLY_CMDS = {"cat", "type", "get-content", "gc", "head", "tail", "less", "more", "grep", "rg", "findstr",
                  "select-string", "sls", "ls", "dir", "get-childitem", "gci", "get-item", "gi", "test-path", "diff",
                  "fc", "wc", "stat", "file", "realpath", "readlink", "get-filehash", "resolve-path", "echo",
                  "dirname", "basename", "pwd", "cygpath"}
READ_ONLY_GIT = {"diff", "log", "status", "show", "blame", "ls-files", "rev-parse"}


def is_config(path):
    """True if a resolved path is self-protected: inside a protected folder, or a protected file name."""
    if not path:
        return False
    name = path.rsplit("/", 1)[-1].lower()
    return path_matches(path, CFG_PATHS) or name_matches(name, CFG_NAMES)


# The start of a command inside another one: $( ... ) or <( ... ), up to the next bracket, or ` ... ` in Bash.
_NESTED = re.compile(r"(?:[$<]\(|`(?=[^`]*`))\s*([^()`]*)")


def read_only(seg):
    """True if this command part only reads: a known read-only program, no output redirection (> or >>), and no other
    program started inside it with $( ... ): "echo $(rm file)" does more than echo."""
    seg = re.sub(r"[0-9]?>&[0-9]|[0-9]>\s*(?:/dev/null|\$null|nul)\b", " ", seg, flags=re.I)  # 2>&1, 2>/dev/null
    w = words(seg)
    if not w or ">" in seg:
        return False
    if any(x and not x.startswith("$") and not read_only(x) for x in _NESTED.findall(seg)):
        return False
    prog = w[0].lower().replace("\\", "/").split("/")[-1].removesuffix(".exe")
    if prog == "git":
        sub = next((x for x in w[1:] if not x.startswith("-")), "")
        return sub.lower() in READ_ONLY_GIT and not any(x.startswith("--output") for x in w)   # --output writes a file
    return prog in READ_ONLY_CMDS


def only_stages(seg):
    """True if this command part is a plain "git add ...": it copies files into git's list for the next commit and
    changes none of them. Strict on purpose: no redirection, variable or command inside it."""
    w = words(re.sub(r"[0-9]?>&[0-9]", " ", seg))
    return (len(w) > 2 and w[0].lower().removesuffix(".exe") == "git" and w[1] == "add"
            and not re.search(r"[<>$`(){}]", re.sub(r"[0-9]?>&[0-9]", " ", seg)))


def instruction_file(path):
    """True if a path is protected only for its file NAME (CLAUDE.md and the like), not for the folder it is in."""
    return name_matches(path.rsplit("/", 1)[-1].lower(), CFG_NAMES) and not path_matches(path, CFG_PATHS)


PLUGIN_CACHE = canon(os.path.join(HOME, ".claude", "plugins", "cache"))   # where installed plugins' files live
PYTHON_PROGS = {"python", "python3", "py", "pythonw"}


def plugin_cache_script(seg, cwd):
    """If this command part is just "python <script.py> <plain arguments>" and the script really sits inside the plugin
    cache (~/.claude/plugins/cache), return the script's word as written, else None. Used so that running an installed
    plugin's script (e.g. the image viewer) is not mistaken for a change to Claude's settings.
    WARNING: this skips the "plugins folder" part of check C, so it is deliberately strict: no flags before the
    script, a .py file, no redirection / variables / backticks / sub-commands / extra '&' anywhere in the part, and the
    script's REAL location (.. segments, junctions and links resolved) must be inside the cache. Anything else, e.g.
    "python x.py > settings.json", falls through to the normal checks. Other arguments are still checked by the caller."""
    if re.search(r"[<>&`$%(){}\r\n]", seg):
        return None
    w = words(seg)
    if len(w) < 2 or w[0].lower().replace("\\", "/").split("/")[-1].removesuffix(".exe") not in PYTHON_PROGS:
        return None
    script = w[1]
    if not script.lower().endswith(".py") or script.startswith("-"):
        return None
    real = resolve(script, cwd)
    if not real or not inside(real, PLUGIN_CACHE) or real == PLUGIN_CACHE:
        return None
    return script


# =====================================================================================================================
#  CHECK D: deleting whole folders
# =====================================================================================================================
#  Recognizes the usual "delete a folder and everything in it" commands:
#    rm -r / rm -rf (Linux style), Remove-Item -Recurse (PowerShell; also -Recurse:$true and short forms like -r),
#    rd /s and rmdir /s (Windows Command Prompt).
#  Allowed: targets inside the folder Claude is working in, and Claude's own temp area (%TEMP%\claude).
#  Asks:    targets elsewhere in %TEMP%, or targets that can't be worked out (built from variables, after a "cd").
#  Blocks:  everything else, and deleting the working folder itself.
#  Targets are resolved, so a junction inside the project that points elsewhere is judged by where it really points.
#  Limits: deleting things INSIDE the project is allowed; wildcards and scripts are not fully understood.

PS_RM = {"remove-item", "rm", "ri", "del", "erase", "rd", "rmdir"}
PS_VALUE_PARAMS = ("-include", "-exclude", "-filter", "-credential", "-stream")
TEMP_ROOT = canon(TEMP)
CLAUDE_TEMP = canon(os.path.join(TEMP, "claude"))


# Words after which a new command starts within one part: if ...; then rm ..., if (...) { Remove-Item ... }, sudo rm ...
STARTERS = {"then", "do", "else", "!", "&", "sudo", "command", "time", "nohup", "exec"}


def recursive_targets(seg, powershell):
    """If this command part deletes recursively, return the list of targets (or ["."]), else None."""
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
    """The targets of one command, given as words, if it is a recursive delete (["."] if it names none), else None."""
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
    return targets or ["."]


def delete_check(target, cwd, cwd_known):
    """Decision for one recursive-delete target (None = allowed). cwd_known is False after a "cd" that couldn't be
    resolved: a relative target is then of unknown location."""
    path = resolve(target, cwd)
    if path is None or (not cwd_known and not re.match(r"^([a-z]:|[/\\~$%])", target, re.I)):
        return "ask", f"recursive delete; can't tell where '{target}' is"
    if path == cwd or not (inside(path, cwd) or inside(path, TEMP_ROOT)) or path == TEMP_ROOT:
        return "deny", f"recursive delete outside the project: '{target}' ({path})"
    if inside(path, TEMP_ROOT) and not inside(path, CLAUDE_TEMP) and not inside(path, cwd):
        return "ask", f"recursive delete in the shared temp folder: '{target}'"
    return None


# =====================================================================================================================
#  CHECK E: dangerous commands
# =====================================================================================================================
#  Git runs "hooks" (small check scripts) before commits and pushes, for example a secret scanner. These rules stop
#  Claude from switching them off, from disabling this plugin through the claude command line, and from a few
#  commands that can't be undone. They match command TEXT, so quoting such a command in a document can trigger them
#  too.

DANGEROUS = [  # (pattern on the lower-case command, decision, explanation shown to Claude and you)
    # git commit --no-verify / -n, git push --no-verify: run without the safety checks.
    # (git also accepts the shortened --no-veri; the optional quote covers "--no-verify".)
    (r"\bgit\b[^;&|\n]*\s[\"']?--no-veri(f|fy)?\b", "deny", "git --no-verify skips git's safety checks (hooks)"),
    (r"\bgit\b[^;&|\n]*\scommit\b[^;&|\n]*\s-[a-z]*n[a-z]*\b", "deny",
     "git commit -n skips git's safety checks (hooks)"),
    # git -c core.hooksPath=... (one-off) or git config core.hooksPath ... (permanent) points git at other/no hooks.
    (r"\bgit\b[^;&|\n]*\s[\"']?(-c\s*|--config-env[= ])[\"']?core\.hookspath", "deny",
     "overriding core.hooksPath switches off git's safety checks"),
    (r"\bgit\b[^;&|\n]*\sconfig\b[^;&|\n]*(--unset(-all)?\s+core\.hookspath|\score\.hookspath\s*[=\s]\s*[^\s;&|-])",
     "deny", "changing core.hooksPath switches off git's safety checks"),
    (r"\bgit_config_(parameters|count|key_\d+)\b[^\n]*hookspath", "deny",
     "overriding core.hooksPath switches off git's safety checks"),
    # Downloading a script and running it straight away, without anyone seeing it.
    (r"\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^;\n]*\|\s*(sudo\s+)?(sh|bash|zsh|iex|invoke-expression|pwsh|powershell|python3?)\b",
     "deny", "download piped straight into a shell"),
    (r"\b(iex|invoke-expression)\s*\(?\s*(\(\s*)?(irm|iwr|invoke-restmethod|invoke-webrequest|new-object\s+(system\.)?net\.webclient)",
     "deny", "download executed with Invoke-Expression"),
    # The same thing written as bash <(curl ...), sh -c "$(curl ...)" or [scriptblock]::Create((irm ...)).
    (r"\b(sh|bash|zsh|eval|source)\s+(-\w+\s+)*[\"']?\s*[<$]\(\s*(curl|wget)\b", "deny",
     "download executed by a shell"),
    (r"\[scriptblock\]::create\(\s*\(?\s*(irm|iwr|invoke-restmethod|invoke-webrequest)\b", "deny",
     "download executed as a script block"),
    # Wiping a disk.
    (r"(^|[\s;&|(])(format\s+[a-z]:|format-volume\b|clear-disk\b|initialize-disk\b|diskpart\b|mkfs(\.\w+)?\b)",
     "deny", "disk formatting"),
    # Force push: replaces history on the server; others' work can be lost. "+branch" is the short form;
    # --force-with-lease is the safer variant and is allowed.
    (r"\bgit\b[^;&|\n]*\spush\b[^;&|\n]*(\s--force(?!-with-lease)\b|\s-[a-z]*f[a-z]*\b|\s\+\S|\s--mirror\b)",
     "ask", "git force push (rewrites history on the server)"),
    # "claude plugin disable/uninstall ..." or "claude plugin marketplace remove ..." switches plugins off without
    # touching a protected file by name, so this guard could be turned off that way. Applies to every plugin.
    (r"\bclaude(\.exe)?\b[^;&|\n]*\splugins?\s+(disable|uninstall|remove|rm|marketplace\s+(remove|rm))\b", "ask",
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
    here, known = cwd, True
    added = False
    for seg in split_command(join_lines(cmd, powershell)):
        t = cd_target(seg)
        if t is not None:
            r = resolve(t, here)
            here, known = (r, True) if r else (here, False)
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
        return "ask", "secret scan of this commit is incomplete: " + "; ".join(problems[:4])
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

def check_shell(cmd, cwd, powershell, depth=0, seen=None, deadline=None):
    """All checks for a shell command (Bash or PowerShell). Returns a list of (decision, reason).
    depth, seen and deadline are for the calls this function makes to itself for quoted commands: how deep it is, which
    pieces were already checked, and when to stop looking."""
    results = []
    seen = set() if seen is None else seen
    deadline = deadline or time.monotonic() + CHECK_BUDGET
    cmd = join_lines(cmd, powershell)
    if depth == 0:
        low = cmd.lower()
        name = protected_text(cmd)
        if name:
            results.append(("deny", f"command mentions the private folder {name}"))
        for rx, dec, why in DANGEROUS:
            if re.search(rx, low):
                results.append((dec, why))
    here, known = cwd, True
    # At the deepest level quoted text isn't opened any further, so there every separator counts, quoted or not.
    for seg in (split_command(cmd) if depth < 2 else SEGMENT.split(cmd)):
        if time.monotonic() > deadline:
            results.append(("ask", "this command is too long to check completely"))
            break
        t, moved = cd_target(seg), False
        if t is not None:
            r = resolve(t, here)
            here, known = (r, True) if r else (here, False)
            # Only entering a folder changes nothing; what runs there next is checked with that folder as "here".
            moved = bool(r) and not re.search(r"[>(`]", seg)
        # A/B/C: look at every word that could be a path, resolved against the current folder at that point.
        paths = [p for p in (resolve(c, here) for c in path_candidates(seg)) if p]
        if t is None:
            paths.append(here)  # a command run INSIDE a protected place counts as touching it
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
                results.append((r[0], "command touches a " + r[1]))
        # Running an installed plugin's script from the plugin cache is not a settings change (see plugin_cache_script):
        # leave that one script path out of check C, but still check every other word of the command.
        cs = plugin_cache_script(seg, here)
        cfg_paths, cfg_seg = paths, seg.lower()
        if cs:
            cfg_seg = seg.replace(cs, " ", 1).lower()
            skip = resolve(cs, here)
            cfg_paths = [p for p in paths if p != skip]
        # Staging an instruction file (git add CLAUDE.md) doesn't change it, so those files are left out of check C.
        # Settings files, git hooks and everything in a protected folder still ask, and changing the file does too.
        if only_stages(seg):
            cfg_paths = [p for p in cfg_paths if not instruction_file(p)]
            for c in path_candidates(seg):
                r = resolve(c, here)
                if r and instruction_file(r):
                    cfg_seg = cfg_seg.replace(c.lower(), " ")
        if (not moved and (any(is_config(p) for p in cfg_paths) or (CFG_TEXT and CFG_TEXT.search(cfg_seg)))
                and not read_only(seg)):
            results.append(("ask", "command may change Claude settings, hook scripts or git hooks"))
        # D: recursive deletes
        tg = recursive_targets(seg, powershell)
        if tg:
            results += [r for r in (delete_check(x, here, known) for x in tg) if r]
        # Nested shells: powershell -c "...", bash -c '...', cmd /c "...". Which shell will read the text is not known,
        # so it is checked as both.
        if depth < 2:
            for w in words(seg, not powershell):
                if " " not in w.strip():
                    continue
                for ps in (powershell, not powershell):
                    if (w, here, ps) not in seen:
                        seen.add((w, here, ps))
                        results += check_shell(w, here, ps, depth + 1, seen, deadline)
    return results


def ask_kind(reason):
    """Which kind of question a reason belongs to (see ASK_KINDS), or None if the call wasn't fully checked."""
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
    results = [("ask", CONFIG_ERROR + "; fix it, then calls are checked normally again")] if CONFIG_ERROR else []
    if tool in ("Bash", "PowerShell"):
        cmd = ti.get("command") or ""
        results += check_shell(cmd, cwd, tool == "PowerShell")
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
            if writes and key in ("file_path", "notebook_path") and is_config(p):
                results.append(("ask", f"edit to Claude settings, hook scripts or git hooks ({p})"))
    return results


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
    if "recursive delete" in reason:
        return ("Recursive deletes are only allowed inside the project folder. Delete specific files, or ask the "
                "user to delete this folder.")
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
    d, r, results = {}, None, []
    try:
        d = hooklib.read_hook_input()
        results = findings(d)
        r = strongest(results)
    except Exception as e:  # a bug in this script must never silently allow: ask the human instead
        r = ("ask", "the guard ran into a problem and could not check this call, so please judge it yourself "
                    f"(details: {type(e).__name__}: {e})")
    if r:
        if r[0] == "ask":
            try:
                # The note must exist before Claude Code opens the prompt, so it is written before the answer.
                kinds = sorted({ask_kind(reason) or "" for _, reason in results})
                if may_auto_approve(kinds, CONFIG):
                    hooklib.save_note(d, r[1], kinds)
            except Exception:
                pass  # without a note the question simply waits for you
        # The answer is printed before the log line is written, so a slow log write can never delay it past the hook's timeout.
        # The symbol makes guard prompts easy to tell apart from Claude Code's own permission prompts.
        label = "⛔ GUARD DENIED" if r[0] == "deny" else "🔶 GUARD ASKS"
        msg = f"{label} (guard.py): {r[1]}"
        if r[0] == "deny":
            msg += " | " + deny_hint(r[1])
        json.dump({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": r[0],
                                          "permissionDecisionReason": msg}}, sys.stdout)
        sys.stdout.flush()
        try:
            hooklib.append_log([d.get("session_id", ""), r[0].upper(), d.get("tool_name", ""), d.get("cwd", ""),
                                hooklib.redact(hooklib.call_text(d))[:2000], d.get("tool_use_id", ""),
                                "# " + hooklib.redact(r[1])])
        except Exception:
            pass  # the log is diagnostic only; a failed write must not change the decision
    sys.exit(0)


if __name__ == "__main__":
    main()
