# =====================================================================================================================
#  audit.py: diagnostic activity log (runs AFTER a tool call)
# =====================================================================================================================
#
#  WHAT IT DOES
#  After Claude runs a shell command or changes a file, this script writes one line about it to that session's log
#  file, ~/.claude/audit/YYYY-MM/<session id>.log. If something breaks later, you can look up roughly what Claude ran
#  and when.
#
#  WHAT IT DOES NOT DO
#  It prevents nothing and undoes nothing: it only writes down what already happened. It is NOT a complete record:
#    - only the tools Bash, PowerShell, Edit, Write, MultiEdit and NotebookEdit are logged (not file reads, searches,
#      MCP tools, web access), and only the command text or file name, not what a script did inside or the file diff;
#    - lines can be missing (it runs in the background, and a failed write is simply skipped);
#    - anyone with access to your user account can edit or delete the log.
#  Before writing, recognizable secrets in the command text (keys, tokens, password=... values, passwords inside URLs)
#  are replaced by [REDACTED]. Secrets in other formats can still end up in the log.
#  Only the four newest month folders are kept: when a fifth starts, the oldest is deleted automatically.
#
#  LOG FORMAT (one line per action, columns separated by tabs)
#    time | session id | ok or FAIL | tool | folder | command or file (max 2000 characters) | tool_use_id
#  guard.py writes DENY / ASK lines to the same session file, with its reason in an extra last column starting with "# ".
#  auto_approve.py adds AUTO lines for questions it approved because nobody answered. If the
#  approval turns out to have been yours, this script adds a MANUAL line for the same tool_use_id.
#  The tool_use_id links an "ok"/"FAIL" line to a guard line about the same call.
#
#  HOW IT IS WIRED (technical)
#  The plugin's hooks/hooks.json, hooks.PostToolUse and hooks.PostToolUseFailure, matcher
#  Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit, "async": true (runs in the background, never delays Claude).
#  Run as: python -I -S "${CLAUDE_PLUGIN_ROOT}/scripts/audit.py". Writing and redaction live in hooklib.py.
# =====================================================================================================================
import os, sys, time

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import hooklib  # noqa: E402


def approved_by_hand(d):
    """True if the conversation file knows this call but holds no automatic approval for it: the approval was yours, and
    the command was merely still running when the waiting time was up. The file is written with a small delay, so this
    looks a few times. If the file can't be read, the answer is False and the AUTO line stands."""
    call_id, known = d.get("tool_use_id"), False
    for attempt in range(4):
        if attempt:
            time.sleep(1)
        for e in hooklib.transcript_entries(d):
            note = e.get("attachment")
            if (isinstance(note, dict) and note.get("type") == "hook_permission_decision"
                    and note.get("toolUseID") == call_id):
                return False
            known = known or any(b.get("type") == "tool_use" and b.get("id") == call_id for b in hooklib.blocks(e))
    return known


def main():
    """Read the hook input from stdin and log one line. Never fails loudly: the log is best effort."""
    try:
        d = hooklib.read_hook_input()
        was_auto = hooklib.remove_notes(d.get("tool_use_id"))   # the call has run, so its question is no longer open
        ti = d.get("tool_input") or {}
        # Shell tools: the command; file tools: the file. Only file NAMES are logged, never file contents.
        what = ti.get("command") or ti.get("file_path") or ti.get("notebook_path") or "?"
        status = "FAIL" if d.get("hook_event_name") == "PostToolUseFailure" else "ok"
        hooklib.append_log([d.get("session_id", ""), status, d.get("tool_name", ""), d.get("cwd", ""),
                            hooklib.redact(str(what))[:2000], d.get("tool_use_id", "")])
        if was_auto and approved_by_hand(d):
            hooklib.append_log([d.get("session_id", ""), "MANUAL", d.get("tool_name", ""), d.get("cwd", ""),
                                hooklib.redact(str(what))[:2000], d.get("tool_use_id", ""),
                                "# you probably approved this call yourself: the conversation has no record of an "
                                "automatic approval, so its AUTO line doesn't count"])
    except Exception:
        pass  # bad input, locked or unwritable log: skip this line rather than show an error


if __name__ == "__main__":
    main()
