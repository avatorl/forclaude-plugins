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
#  The tool_use_id links an "ok"/"FAIL" line to a guard line about the same call.
#
#  HOW IT IS WIRED (technical)
#  The plugin's hooks/hooks.json, hooks.PostToolUse and hooks.PostToolUseFailure, matcher
#  Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit, "async": true (runs in the background, never delays Claude).
#  Run as: python -I -S "${CLAUDE_PLUGIN_ROOT}/scripts/audit.py". Writing and redaction live in hooklib.py.
# =====================================================================================================================
import json, os, sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import hooklib  # noqa: E402


def main():
    """Read the hook input from stdin and log one line. Never fails loudly: the log is best effort."""
    try:
        d = json.load(sys.stdin)
        if not isinstance(d, dict):
            return
        ti = d.get("tool_input") or {}
        # Shell tools: the command; file tools: the file. Only file NAMES are logged, never file contents.
        what = ti.get("command") or ti.get("file_path") or ti.get("notebook_path") or "?"
        status = "FAIL" if d.get("hook_event_name") == "PostToolUseFailure" else "ok"
        hooklib.append_log([d.get("session_id", ""), status, d.get("tool_name", ""), d.get("cwd", ""),
                            hooklib.redact(str(what))[:2000], d.get("tool_use_id", "")])
    except Exception:
        pass  # bad input, locked or unwritable log: skip this line rather than show an error


if __name__ == "__main__":
    main()
