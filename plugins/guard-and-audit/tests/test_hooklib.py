# =====================================================================================================================
#  Regression tests for hooklib.py: per-session log files, safe file names, month-folder cleanup, the bounded log
#  lock, and secret redaction.
#  Run, from the plugin's folder: python -I -S tests/test_hooklib.py      (uses a temp folder; touches no real log)
# =====================================================================================================================
import datetime, io, os, shutil, sys, tempfile, time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "scripts"))
import hooklib  # noqa: E402

failed = []


def check(name, ok):
    print(("ok    " if ok else "FAIL  ") + name)
    if not ok:
        failed.append(name)


def months_before(now, n):
    y, m = now.year, now.month - n
    while m < 1:
        y, m = y - 1, m + 12
    return f"{y}-{m:02d}"


now = datetime.datetime.now()
this_month = f"{now:%Y-%m}"
hooklib.LOG_DIR = first_dir = tempfile.mkdtemp(prefix="auditlog-test-")

# file names: only safe characters survive; empty ids go to unknown-session
check("plain id kept", hooklib.session_file_name("abc-123_X") == "abc-123_X.log")
check("path characters removed", hooklib.session_file_name("../../evil\\x") == "evilx.log")
check("empty id -> unknown-session", hooklib.session_file_name("") == "unknown-session.log")
check("long id cut to 64", len(hooklib.session_file_name("a" * 200)) == 64 + 4)

# one line per call, in the session's own file inside the month folder
hooklib.append_log(["sess-A", "ok", "Bash", "D:/x", "echo 1", "t1"])
hooklib.append_log(["sess-B", "DENY", "Read", "D:/x", ".env", "t2", "# reason"])
hooklib.append_log(["sess-A", "FAIL", "Bash", "D:/x", "echo 2", "t3"])
hooklib.append_log(["", "ASK", "Write", "D:/x", "f", "t4", "# r"])
month = os.path.join(hooklib.LOG_DIR, this_month)
check("session A file has 2 lines", len(open(os.path.join(month, "sess-A.log"), encoding="utf-8").read().splitlines()) == 2)
check("session B file has 1 line", len(open(os.path.join(month, "sess-B.log"), encoding="utf-8").read().splitlines()) == 1)
check("empty id in unknown-session.log", os.path.exists(os.path.join(month, "unknown-session.log")))
cols = open(os.path.join(month, "sess-A.log"), encoding="utf-8").readline().rstrip("\n").split("\t")
check("columns: time, session id, status, tool", len(cols) == 7 and cols[1] == "sess-A" and cols[2] == "ok" and cols[3] == "Bash")
check("no flat YYYY-MM.log written", not os.path.exists(os.path.join(hooklib.LOG_DIR, this_month + ".log")))

# cleanup: starting the 5th month folder deletes the oldest; other things are left alone
d = tempfile.mkdtemp(prefix="auditlog-test-")
hooklib.LOG_DIR = d
for n in (4, 3, 2, 1):
    os.makedirs(os.path.join(d, months_before(now, n)))
os.makedirs(os.path.join(d, "keepme"))
open(os.path.join(d, "note.txt"), "w").close()
hooklib.append_log(["sess-A", "ok", "Bash", "D:/x", "echo", "t"])
left = sorted(f for f in os.listdir(d) if hooklib._MONTH_DIR.fullmatch(f))
check("5th month folder removes the oldest", left == sorted(months_before(now, n) for n in (3, 2, 1, 0)))
check("other folders and files untouched", os.path.isdir(os.path.join(d, "keepme")) and os.path.exists(os.path.join(d, "note.txt")))
hooklib.append_log(["sess-A", "ok", "Bash", "D:/x", "echo", "t"])
check("same month again: nothing more deleted", sorted(f for f in os.listdir(d) if hooklib._MONTH_DIR.fullmatch(f)) == left)

# a held lock makes append_log give up after LOCK_WAIT instead of waiting long (the guard must answer within 10 s)
hooklib.LOCK_WAIT = 0.3
with open(os.path.join(d, ".lock"), "a+b") as holder:
    release = hooklib._lock(holder)
    started = time.monotonic()
    try:
        hooklib.append_log(["sess-A", "ok", "Bash", "D:/x", "echo", "t"])
        gave_up = False
    except TimeoutError:
        gave_up = True
    check("held lock: gives up quickly", gave_up and time.monotonic() - started < 2)
    release()
hooklib.append_log(["sess-A", "ok", "Bash", "D:/x", "echo", "t"])
check("released lock: writing works again", True)

# redaction: well-known secrets are hidden, the rest is kept
# (test values are assembled from pieces so secret scanners don't flag this file)
r = hooklib.redact("curl -H 'Authorization: " + "Bearer abc123def' https://u:" + "hunter22@host/x pass" + "word=s3cret99 AKIA" + "Q7" * 8)
check("redaction hides bearer, URL password, password= and AWS key",
      all(s not in r for s in ("abc123def", "hunter22", "s3cret99", "AKIA")) and "https://u:" in r)

r = hooklib.redact("aws_secret_access_key=" + "wJalrXUtnFEMI glpat-" + "a1" * 12 + " ASIA" + "Q7" * 8 + " max_tokens=4096")
check("redaction hides AWS secret and temporary keys and GitLab tokens",
      all(s not in r for s in ("wJalr", "a1a1", "ASIA")) and "max_tokens" in r)


class FakeInput:
    """Stands in for standard input, holding the given bytes."""
    def __init__(self, data):
        self.buffer = io.BytesIO(data)


real_stdin = sys.stdin
sys.stdin = FakeInput('{"cwd": "D:/\u041f\u0440"}'.encode("utf-8"))
check("hook input is read as UTF-8", hooklib.read_hook_input() == {"cwd": "D:/\u041f\u0440"})
sys.stdin = FakeInput(b"[]")
try:
    hooklib.read_hook_input()
    rejected = False
except ValueError:
    rejected = True
check("hook input that isn't an object is rejected", rejected)
sys.stdin = real_stdin

for folder in (first_dir, d):
    shutil.rmtree(folder, ignore_errors=True)
print("\n%d failed" % len(failed) if failed else "\nall passed")
sys.exit(1 if failed else 0)
