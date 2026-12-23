# =====================================================================================================================
#  Regression tests for auto_approve.py: which unanswered guard questions are approved, and what is logged
# =====================================================================================================================
#  Each case runs the real guard.py and then auto_approve.py on a pretend tool call (nothing is executed), with a
#  throw-away home folder, so your own config, notes and logs are never touched. The waiting time is cut to 2 seconds and
#  the cases run side by side, so the whole file takes well under a minute.
#
#  Run, from the plugin's folder:  python -I -S tests/test_auto_approve.py
# =====================================================================================================================
import glob, json, os, shutil, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor

PLUGIN = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
SCRIPTS = os.path.join(PLUGIN, "scripts")
with open(os.path.join(SCRIPTS, "guard.config.json"), encoding="utf-8") as f:
    DEFAULT = json.load(f)
# Runs the real script with a 2-second wait (the config itself allows no less than 10).
FAST = (f"import sys; sys.path.insert(0, {SCRIPTS!r}); import auto_approve, guard; "
        "guard.CONFIG['auto_approve_after_seconds'] = 2; auto_approve.main()")
DELETE = "rm -rf $SOMEDIR"                          # a question of a kind that may be approved
SECRET = "password=" + "hunter2hunter2"


def run(code, msg, env):
    """Start one hook the way Claude Code does, without waiting for it."""
    args = ["-c", code] if code.startswith("import") else [os.path.join(SCRIPTS, code)]
    p = subprocess.Popen([sys.executable, "-I", "-S", *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, env=env)
    p.stdin.write(json.dumps(msg).encode("utf-8"))
    p.stdin.close()
    return p


def finish(p):
    """Wait for a hook to end and return what it printed."""
    out = p.stdout.read()
    p.stdout.close()
    p.wait()
    return out


def scenario(command=DELETE, config=None, raw_config=None, guard_runs=True, during=None, after=None, transcript=(),
             description=None):
    """Play one question through. during(home, msg, env) happens while the prompt is open, after(...) once the waiting
    is over. Returns (approved, log lines, names of the notes left behind)."""
    home = tempfile.mkdtemp(prefix="auto-approve-test-")
    try:
        own = os.path.join(home, ".claude", "guard-and-audit")
        os.makedirs(own)
        with open(os.path.join(own, "guard.config.json"), "w", encoding="utf-8") as f:
            f.write(raw_config or json.dumps(dict(DEFAULT, **(config or {}))))
        talk = os.path.join(home, "talk.jsonl")
        with open(talk, "w", encoding="utf-8") as f:
            f.writelines(json.dumps(e) + "\n" for e in transcript)
        env = {k: v for k, v in os.environ.items() if k != "GUARD_AND_AUDIT_CONFIG"}
        env.update(USERPROFILE=home, HOME=home)
        tool_input = {"command": command, **({"description": description} if description else {})}
        msg = {"session_id": "s1", "cwd": home, "tool_name": "Bash", "tool_input": tool_input, "transcript_path": talk}
        if guard_runs:
            finish(run("guard.py", dict(msg, tool_use_id="toolu_1"), env))
        p = run(FAST, msg, env)
        if during:
            time.sleep(1)
            during(home, msg, env)
        out = finish(p)
        if after:
            after(home, msg, env)
        lines = []
        for path in glob.glob(os.path.join(home, ".claude", "audit", "*", "*.log")):
            with open(path, encoding="utf-8") as f:
                lines += [line.rstrip("\n").split("\t") for line in f]
        pending = os.path.join(own, "pending")
        approved = bool(out) and json.loads(out)["hookSpecificOutput"]["decision"]["behavior"] == "allow"
        return approved, lines, os.listdir(pending) if os.path.isdir(pending) else []
    finally:
        shutil.rmtree(home, ignore_errors=True)


def call_finished(home, msg, env):
    """The command has run: Claude Code starts audit.py."""
    finish(run("audit.py", dict(msg, tool_use_id="toolu_1", hook_event_name="PostToolUse"), env))


def talk_gets(msg, entry):
    """Claude Code adds an entry to the conversation file."""
    with open(msg["transcript_path"], "a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")


def refused(home, msg, env):
    """You refused: the conversation file gets a result for the call."""
    talk_gets(msg, {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "toolu_1"}]}})


def approval_counted(home, msg, env):
    """The automatic approval was the one that counted: Claude Code notes that, and the command runs."""
    talk_gets(msg, {"type": "attachment", "attachment": {"type": "hook_permission_decision", "decision": "allow",
                                                         "toolUseID": "toolu_1", "hookEvent": "PermissionRequest"}})
    call_finished(home, msg, env)


def setting(**change):
    """You change the config while the prompt is open."""
    def apply(home, msg, env):
        with open(os.path.join(home, ".claude", "guard-and-audit", "guard.config.json"), "w", encoding="utf-8") as f:
            json.dump(dict(DEFAULT, **change), f)
    return apply


def block_log(home, msg, env):
    """The log can't be written: a file stands where the log folder should be."""
    shutil.rmtree(os.path.join(home, ".claude", "audit"), ignore_errors=True)
    open(os.path.join(home, ".claude", "audit"), "w").close()


CALL = {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "toolu_1", "name": "Bash"}]}}
TALK = [{"type": "assistant", "message": {"content": [{"type": "text", "text": "older remark"}]}},
        {"type": "user", "message": {"content": "please clean up"}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": f"Removing the build folder. {SECRET}"}]}},
        CALL]
LONG = "cat > n.md <<'EOF'\n" + "".join(f"use tool{i} to do 'some thing' in src/app{i}/main.py; then\n"
                                       for i in range(4000)) + "EOF"
OLD_CONFIG = {k: v for k, v in DEFAULT.items() if "auto_approve" not in k}

CASES = {   # name: (should be approved, scenario options)
    "nobody answers: approved": (True, dict(transcript=[CALL], after=approval_counted)),
    "a config from before this feature: on by default": (True, dict(raw_config=json.dumps(OLD_CONFIG),
                                                                    after=approval_counted)),
    "purpose is logged": (True, dict(transcript=TALK, description="Remove the old build", after=approval_counted)),
    "you approved, but the call was still running": (True, dict(transcript=[CALL], after=call_finished)),
    "you approved and the call finished": (False, dict(transcript=[CALL], during=call_finished)),
    "you refused": (False, dict(during=refused)),
    "Claude Code's own prompt (no guard question)": (False, dict(guard_runs=False)),
    "an allowed command gets no note": (False, dict(command="echo hi")),
    "a denied command": (False, dict(command="cat .env")),
    "switched off": (False, dict(config={"auto_approve_asks": False})),
    "switched off while waiting": (False, dict(during=setting(auto_approve_asks=False))),
    "kind excluded while waiting": (False, dict(during=setting(auto_approve_never=["recursive_delete"]))),
    "excluded: settings change": (False, dict(command="echo x > ~/.claude/settings.json")),
    "excluded: plugin switched off": (False, dict(command="claude plugin disable x")),
    "excluded: force push": (False, dict(command="git push --force origin main")),
    "excluded kind mixed with an allowed one": (False, dict(command=DELETE + "; git push --force origin main")),
    "empty exclusion list": (True, dict(command="git push --force origin main", config={"auto_approve_never": []},
                                        after=approval_counted)),
    "not checked completely": (False, dict(command=LONG, config={"auto_approve_never": []})),
    "broken config": (False, dict(raw_config="{")),
    "unknown kind in the exclusion list": (False, dict(config={"auto_approve_never": ["force_pushes"]})),
    "waiting time out of range": (False, dict(config={"auto_approve_after_seconds": 5})),
    "the log can't be written": (False, dict(during=block_log)),
}

failures = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        failures.append(f"{name} {detail}")


with ThreadPoolExecutor(6) as pool:
    results = dict(zip(CASES, pool.map(lambda c: scenario(**c[1]), CASES.values())))


def tagged(name, tag):
    """The log lines of one case that carry this tag."""
    return [x for x in results[name][1] if x[2] == tag]


for name, (want, _) in CASES.items():
    approved, _, notes = results[name]
    check(name, approved == want and len(tagged(name, "AUTO")) == (1 if want else 0) and not notes, results[name])
check("the too-long command really was too long", any("too long" in x[-1] for x in results["not checked completely"][1]))

# a MANUAL line corrects an AUTO line when the approval was yours after all, and only then
for name in CASES:
    want = 1 if name == "you approved, but the call was still running" else 0
    if want or tagged(name, "AUTO"):
        check(f"MANUAL lines: {want} for: {name}", len(tagged(name, "MANUAL")) == want, results[name][1])

# the AUTO line: same columns as other guard lines, with reason, waiting time and purpose, and without secrets
line = (tagged("purpose is logged", "AUTO") or [[""] * 8])[0]
check("AUTO line has all columns", len(line) == 8 and line[1] == "s1" and line[3] == "Bash" and line[5] == DELETE
      and line[6] == "toolu_1", line)
for part in ("# recursive delete", "no answer in 2 s", "description: Remove the old build", "last message: Removing the build"):
    check(f"AUTO line says: {part}", part in line[7], line[7])
check("AUTO line hides secrets and older remarks", "hunter2" not in line[7] and "older remark" not in line[7], line[7])
check("no stated purpose is said so", "no reason given" in (tagged("nobody answers: approved", "AUTO") or [[""]])[0][-1])

print()
if failures:
    print(f"{len(failures)} FAILED:")
    for f in failures:
        print("FAIL " + f[:600])
    sys.exit(1)
print("all auto-approve tests passed")
