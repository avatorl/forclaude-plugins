# =====================================================================================================================
#  auto_approve.py: approves a guard question that nobody answered in time (runs WHILE the approval prompt is open)
# =====================================================================================================================
#
#  WHAT IT DOES
#  When guard.py answers "ask", Claude Code shows you an approval prompt and starts this script next to it. The prompt
#  stays usable. If you answer, your answer counts. If you don't answer within auto_approve_after_seconds (60 by
#  default), this script writes a detailed AUTO line to the log and then approves the call for you.
#
#  WHAT IT NEVER APPROVES
#    - anything the guard denied (there is no prompt then);
#    - Claude Code's own permission prompts: only calls for which guard.py left a "pending note" are considered;
#    - the kinds of question listed under auto_approve_never in guard.config.json;
#    - anything at all if auto_approve_asks is false, the AUTO line can't be written, or this script runs into a problem.
#      The prompt then simply keeps waiting for you. While the config has a typo, its last working version counts.
#
#  THE AUTO LINE (same columns as the ASK line, see hooklib.py)
#  The last column holds all of the guard's reasons, how long it waited, and the purpose Claude stated beforehand: the
#  description it gave the command and its last message before the call. That purpose is Claude's own claim, not proof,
#  and it plays no part in the decision.
#
#  IF YOU APPROVED, BUT THE COMMAND IS STILL RUNNING WHEN THE TIME IS UP
#  Claude Code doesn't tell this script that you answered, so an AUTO line is written although the approval was yours.
#  When the command ends, audit.py looks up whose approval counted and, if it was yours, adds a MANUAL line that says so.
#
#  HOW IT IS WIRED (technical)
#  The plugin's hooks/hooks.json, hooks.PermissionRequest, same tools as guard.py, with a 600-second timeout (the
#  longest wait allowed in the config is 540). Tests: tests/test_auto_approve.py.
# =====================================================================================================================
import json, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import guard, hooklib  # noqa: E402

LOG_TRIES = 10  # how often to try to write the AUTO line; each try waits up to 2 seconds for its turn


def already_answered(entries, tool_use_id):
    """True if the conversation already holds this call's result: you refused it, or approved it and it has finished."""
    return any(b.get("type") == "tool_result" and b.get("tool_use_id") == tool_use_id
               for e in entries for b in hooklib.blocks(e))


def stated_purpose(d, entries, tool_use_id):
    """What Claude said the call was for, before it was made, with recognizable secrets hidden."""
    said, last_text = [], ""
    description = (d.get("tool_input") or {}).get("description")
    if isinstance(description, str) and description.strip():
        said.append("description: " + hooklib.redact(description)[:300])
    for e in entries:
        pieces = hooklib.blocks(e)
        if any(b.get("type") == "tool_use" and b.get("id") == tool_use_id for b in pieces):
            if last_text:
                said.append("last message: " + hooklib.redact(last_text)[:600])
            break
        for b in pieces:
            if b.get("type") == "text" and isinstance(b.get("text"), str) and b["text"].strip():
                # A message from you starts a new exchange: what Claude said before it was about something else.
                last_text = b["text"] if e.get("type") == "assistant" else ""
    return "; ".join(said) or "no reason given"


def allowed_now(note):
    """True if the settings, read afresh, still let this question be approved automatically."""
    return guard.may_auto_approve(note.get("kinds"), guard.load_config()[0])


def write_record(fields):
    """Write the AUTO line. The log can be busy for a moment when many sessions write at once, and giving up would leave the
    question open for good, so this tries several times. Raises the last error if it never works."""
    for attempt in range(LOG_TRIES):
        try:
            return hooklib.append_log(fields)
        except OSError:                                      # includes "locked by another process" (TimeoutError)
            if attempt == LOG_TRIES - 1:
                raise
            time.sleep(1)


def main():
    """Wait for an answer; if none comes, log the call in detail and approve it. Printing nothing leaves the prompt open."""
    note_file = None
    try:
        d = hooklib.read_hook_input()
        note_file, note = hooklib.find_note(d)
        if not note or not allowed_now(note):
            return
        started, wait = time.monotonic(), guard.CONFIG["auto_approve_after_seconds"]
        while time.monotonic() - started < wait:
            time.sleep(min(1.0, max(0.05, wait - (time.monotonic() - started))))
            if not os.path.exists(note_file):                # audit.py removed it: you approved and the call is done
                return
        call_id = note["tool_use_id"]
        entries = hooklib.transcript_entries(d)
        if already_answered(entries, call_id) or not allowed_now(note):
            return
        # The log line comes first, and a failed write stops here: nothing is ever approved without a record.
        write_record([d.get("session_id", ""), "AUTO", d.get("tool_name", ""), d.get("cwd", ""),
                      hooklib.redact(hooklib.call_text(d))[:2000], call_id,
                      f"# {hooklib.redact(note['reason'])} | approved automatically: no answer in "
                      f"{round(time.monotonic() - started)} s | Claude's stated purpose: "
                      f"{stated_purpose(d, entries, call_id)}"])
        # From here on the note only says "an AUTO line was written": audit.py checks that line when the call has run.
        os.replace(note_file, os.path.splitext(note_file)[0] + ".auto")
        # WARNING: this answers the approval prompt with "yes" in your place. The checks above limit it to unanswered
        # guard questions of a kind you allow.
        json.dump({"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}},
                  sys.stdout)
        sys.stdout.flush()
    except Exception:
        pass                                                 # any problem: approve nothing, the prompt waits for you
    finally:
        if note_file:
            hooklib.remove_file(note_file)


if __name__ == "__main__":
    main()
