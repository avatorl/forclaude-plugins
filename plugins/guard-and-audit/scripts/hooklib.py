# =====================================================================================================================
#  hooklib.py: shared helpers for guard.py, auto_approve.py and audit.py (not a hook itself; Claude Code never runs it directly)
# =====================================================================================================================
#
#  WHAT IT PROVIDES
#    redact(text)       Hides recognizable secrets before text is written to the log: private keys, AWS/GitHub/
#                       Anthropic/OpenAI/Slack/Google keys, JWT login tokens, the value after password=/token=/
#                       api_key=..., "Authorization: Bearer ..." headers, -Password/-Token parameters, and passwords
#                       inside URLs (https://user:PASSWORD@host). Anything else is left as is.
#    read_hook_input()  Reads the description of the tool call that Claude Code sends to a hook.
#    append_log(...)    Adds one line to ~/.claude/audit/YYYY-MM/<session id>.log: one file per Claude session, in a
#                       folder per month. Hooks and subagents of one session can write at the same moment, so a small
#                       lock file (~/.claude/audit/.lock) makes them take turns and lines don't get mixed up. A writer
#                       waits at most LOCK_WAIT seconds for its turn, then skips the line, so a stuck lock can never
#                       hold up the guard. When a new month's folder is started, only the KEEP_MONTHS newest month
#                       folders are kept.
#    save_note(...) / find_note(...) / remove_notes(...)
#                       "Pending notes": small files in ~/.claude/guard-and-audit/pending, one per question of the
#                       guard that may be approved automatically. guard.py writes one, auto_approve.py acts only on
#                       a call that has one, audit.py removes it when the call has run. A note holds a fingerprint of
#                       the call, never its text.
#
#  The log is for looking things up afterwards (diagnostics). It is not tamper-proof and not complete.
#
#  HOW IT IS LOADED (technical)
#  The hooks run as "python -I", which on purpose does not let a script import files from its own folder; the
#  scripts therefore add this folder to sys.path explicitly before "import hooklib".
# =====================================================================================================================
import datetime, hashlib, json, os, re, sys, time

LOG_DIR = os.path.join(os.path.expanduser("~"), ".claude", "audit")
KEEP_MONTHS = 4  # this many YYYY-MM folders are kept (the current month and the three before it); older ones are deleted
TAIL_BYTES = 4 * 1024 * 1024  # only this much of the end of a session's conversation file is read
LOCK_WAIT = 2.0  # seconds to wait for the log lock before giving up on this line (the guard's own timeout is 10 s)
PENDING_DIR = os.path.join(os.path.expanduser("~"), ".claude", "guard-and-audit", "pending")
NOTE_MAX_AGE = 900  # seconds after which a pending note no longer counts and is deleted
_MONTH_DIR = re.compile(r"\d{4}-\d{2}")

# Whole matches are replaced by [REDACTED]: private key blocks, then AWS, GitHub, Anthropic/OpenAI, Slack, Google,
# GitLab, npm and Stripe keys, then JWT login tokens (three dot-separated base64 parts starting with eyJ), then PuTTY keys.
_REDACT = [
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(-----END [A-Z ]*PRIVATE KEY-----|$)", re.S),
    re.compile(r"\bA(?:KI|SI)A[0-9A-Z]{16}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"),
    re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}|\bnpm_[A-Za-z0-9]{36}\b|\b[rs]k_live_[A-Za-z0-9]{20,}"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),
    re.compile(r"\bPuTTY-User-Key-File-\d+: ?\S.*?(?:\bPrivate-(?:MAC|Hash): *\w+|$)", re.S),
]
_REDACT_VALUE = [  # keep the key, hide the value
    re.compile(r"(?i)((?:password|passwd|pwd|secret(?:[_-]?access)?(?:[_-]?key)?|token|api[_-]?key|accountkey|client[_-]?secret)[\"']?\s*[:=]\s*[\"']?)"
               r"([^\s\"';&|]{4,})"),
    re.compile(r"(?i)(authorization:\s*(?:bearer|basic|token)\s+)(\S+)"),
    re.compile(r"(?i)(-(?:password|token|apikey|secret|clientsecret)\s+[\"']?)([^\s\"']{4,})"),
    re.compile(r"(://[^/\s:@]+:)([^@\s/]+)(@)"),
]


def read_hook_input():
    """The tool call Claude Code describes on standard input, as a dictionary. Raises ValueError if it isn't one.
    The bytes are decoded as UTF-8 here because Python on Windows would otherwise assume the old regional code page:
    names with non-English letters would arrive garbled, and a private folder with such a name would not match."""
    d = json.loads(sys.stdin.buffer.read().decode("utf-8-sig"))
    if not isinstance(d, dict):
        raise ValueError("hook input is not a JSON object")
    return d


def redact(text):
    """text with every recognizable secret replaced by [REDACTED]. Best effort: unknown formats pass through."""
    s = str(text)
    for rx in _REDACT:
        s = rx.sub("[REDACTED]", s)
    for rx in _REDACT_VALUE:
        s = rx.sub(lambda m: m.group(1) + "[REDACTED]" + (m.group(3) if m.lastindex >= 3 else ""), s)
    return s


def _clean(v):
    """One log column: all whitespace (tabs, line breaks) collapsed to single spaces, so a line stays one line."""
    return " ".join(str(v).split())


def safe_id(value):
    """An id reduced to letters, digits, - and _, so that using it in a file name can never point to another folder."""
    return re.sub(r"[^A-Za-z0-9_-]", "", str(value))[:64]


def session_file_name(session_id):
    """File name for a session's log; an empty or unusable id goes to unknown-session.log."""
    return (safe_id(session_id) or "unknown-session") + ".log"


def call_text(d):
    """The part of a tool call worth logging: the command, or the file or folder it is about."""
    ti = d.get("tool_input") or {}
    return str(ti.get("command") or ti.get("file_path") or ti.get("notebook_path") or ti.get("path") or ti)


def _prune():
    """Delete the oldest YYYY-MM folders so that only the KEEP_MONTHS newest remain. Only real folders named
    YYYY-MM are touched (never a link, never anything else in the audit folder)."""
    months = sorted(f for f in os.listdir(LOG_DIR) if _MONTH_DIR.fullmatch(f)
                    and os.path.isdir(os.path.join(LOG_DIR, f)) and not os.path.islink(os.path.join(LOG_DIR, f)))
    if len(months) <= KEEP_MONTHS:
        return
    import shutil   # loaded only here: it is slow to load and needed about once a month
    # WARNING: permanently deletes old log folders. Limited to the YYYY-MM folders selected above.
    for f in months[:-KEEP_MONTHS]:
        shutil.rmtree(os.path.join(LOG_DIR, f), ignore_errors=True)


def _lock(lock):
    """Take the cross-process lock on the open lock file, waiting at most LOCK_WAIT seconds. Returns the function
    that releases it. Raises TimeoutError if another process holds it too long (the caller then skips the line)."""
    try:
        import msvcrt                                                   # Windows
        take = lambda: (lock.seek(0), msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1))
        release = lambda: (lock.seek(0), msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1))
    except ImportError:
        import fcntl                                                    # macOS / Linux
        take = lambda: fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        release = lambda: fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
    deadline = time.monotonic() + LOCK_WAIT
    while True:
        try:
            take()
            return release
        except OSError:
            if time.monotonic() >= deadline:
                raise TimeoutError("audit log is locked by another process")
            time.sleep(0.05)


def append_log(fields):
    """Append one tab-separated line to ~/.claude/audit/YYYY-MM/<session id>.log under a cross-process lock.
    fields[0] must be the session id. Best effort: callers ignore failures (the log is diagnostic, not an
    enforcement record)."""
    now = datetime.datetime.now()
    month_dir = os.path.join(LOG_DIR, f"{now:%Y-%m}")
    log_file = os.path.join(month_dir, session_file_name(fields[0] if fields else ""))
    os.makedirs(LOG_DIR, exist_ok=True)
    line = "\t".join([f"{now:%Y-%m-%d %H:%M:%S}"] + [_clean(f) for f in fields]) + "\n"
    with open(os.path.join(LOG_DIR, ".lock"), "a+b") as lock:
        unlock = _lock(lock)
        try:
            new_month = not os.path.isdir(month_dir)
            os.makedirs(month_dir, exist_ok=True)
            with open(log_file, "a", encoding="utf-8", errors="replace") as f:
                f.write(line)
            if new_month:
                _prune()
        finally:
            unlock()


# ---------------------------------------------------------------------------------------------------------------------
#  Reading the conversation file ("transcript") of a session
# ---------------------------------------------------------------------------------------------------------------------

def transcript_entries(d):
    """The latest entries of the conversation file Claude Code keeps for this session, oldest first. A subagent has its
    own file next to it. The file's layout is not documented, so anything unexpected just gives fewer entries."""
    path = d.get("transcript_path") or ""
    agent = d.get("agent_id")
    if agent:
        own = os.path.join(os.path.splitext(path)[0], "subagents", f"agent-{safe_id(agent)}.jsonl")
        path = own if os.path.exists(own) else path
    entries = []
    try:
        with open(path, "rb") as f:
            f.seek(max(0, os.path.getsize(path) - TAIL_BYTES))
            for line in f.read().decode("utf-8", errors="replace").splitlines():
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue                                 # the first line of a tail may be cut in half
                if isinstance(entry, dict):
                    entries.append(entry)
    except OSError:
        pass
    return entries


def blocks(entry):
    """The pieces (text, tool call, tool result) of one conversation entry. A plain-text message counts as one text."""
    message = entry.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    return [b for b in content if isinstance(b, dict)] if isinstance(content, list) else []


# ---------------------------------------------------------------------------------------------------------------------
#  Pending notes: which open questions of the guard may be approved automatically
# ---------------------------------------------------------------------------------------------------------------------
#  Claude Code does not give the approval step the call's id, so a call is recognized by a fingerprint of its session,
#  folder, tool and exact input. The id is stored in the note and in its file name.

def fingerprint(d):
    """A short code that is the same for the same call in the same session, and reveals nothing about its text."""
    parts = [d.get("session_id"), d.get("cwd"), d.get("tool_name"), d.get("tool_input")]
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode("utf-8", "replace")).hexdigest()[:32]


def remove_file(path):
    """Delete one file; it doesn't matter if it is already gone."""
    try:
        os.remove(path)
    except OSError:
        pass


def _notes():
    """The note files as (path, age in seconds): *.json = question still open, *.auto = an AUTO line was written for it.
    Only this plugin's own files in PENDING_DIR."""
    out = []
    try:
        for name in os.listdir(PENDING_DIR):
            path = os.path.join(PENDING_DIR, name)
            if name.endswith((".json", ".auto")):
                try:
                    out.append((path, time.time() - os.path.getmtime(path)))
                except OSError:
                    pass                                     # removed by another hook a moment ago
    except OSError:
        pass                                                 # no folder yet: no notes
    return out


def save_note(d, reason, kinds):
    """Note that the guard asked about this call, and why. Old leftovers are deleted on the way."""
    os.makedirs(PENDING_DIR, exist_ok=True)
    for path, age in _notes():
        if age > NOTE_MAX_AGE:
            remove_file(path)
    call_id = str(d.get("tool_use_id") or "")
    path = os.path.join(PENDING_DIR, f"{fingerprint(d)}.{safe_id(call_id)}.json")
    # Written under another name first, so a reader never sees half a note.
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump({"tool_use_id": call_id, "reason": redact(reason), "kinds": kinds}, f)
    os.replace(path + ".tmp", path)


def find_note(d):
    """The newest valid note for this call as (path, note), or (None, None)."""
    start = fingerprint(d) + "."
    mine = sorted((age, path) for path, age in _notes()
                  if os.path.basename(path).startswith(start) and path.endswith(".json") and age <= NOTE_MAX_AGE)
    if not mine:
        return None, None
    with open(mine[0][1], encoding="utf-8") as f:
        return mine[0][1], json.load(f)


def remove_notes(tool_use_id):
    """Delete the notes of a call that has finished. True if an AUTO line was written for that call."""
    call_id, was_auto = safe_id(tool_use_id or ""), False
    for path, _ in _notes() if call_id else []:
        if path.endswith((f".{call_id}.json", f".{call_id}.auto")):
            was_auto = was_auto or path.endswith(".auto")
            remove_file(path)
    return was_auto
