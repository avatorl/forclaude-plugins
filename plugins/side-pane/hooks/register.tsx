// side-pane: a live side pane for Claude Code with four tabs (Files, Git, Agents,
// Audit). This hooks module owns the data, opens and closes the tabs, and does what
// the keys ask for; files.tsx (Files and Git) and audit.tsx draw the lists.
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { AgentRun, ChangedFile, GitInfo } from '../types'

// Tab ids (also the pane ids), in the order the tabs appear, and the background.
const AUDIT = 'audit'
const FILES = 'files'
const GIT = 'git'
const AGENTS = 'agents'
const TABS = [FILES, GIT, AGENTS, AUDIT]
const BG = '#000000'

// Saved lists behind the Changes view and the Agents tab.
const files = atom({ plugin: 'side-pane', key: 'files' } as const, [], {
  shape: 'files-1',
})
const agents = atom({ plugin: 'side-pane', key: 'agents' } as const, [], {
  shape: 'agents-1',
})

// How many entries each saved list keeps.
const MAX_AGENTS = 50
const MAX_FILES = 200

// Makes each agent run's id unique within a millisecond.
let runCounter = 0

// The Git view's `c` key runs the plugin's `committer` agent and `z` its `releaser`
// agent (agents/*.md), which hold the model and the instructions. These
// descriptions mark those runs, so the Agent hook below can tell them from the
// agents Claude launches (the plugin lists them itself).
const COMMIT_DESC = 'Commit changes (side-pane)'
// Told to Claude when `c` starts the helper, so it knows the commit was the person's doing.
const COMMIT_NOTE =
  'The user pressed `c` in the side pane to commit: a helper agent started by the side-pane plugin ' +
  'is committing the uncommitted changes (it does not push). You did not start it, and there is nothing you need to do.'
// The Explorer view's current folder (absolute). Empty until first drawn, then it
// is the session's folder; the person can go down into subfolders and back up, but
// never above the session's folder.
let explorerPath = ''
// The file or diff shown in place of a tab's list (set by `v` and `d`), or null.
let viewDoc: { tab: 'files' | 'git'; name: string; text: string; kind: 'md' | 'diff' | 'text'; ext: string } | null = null
// Most of a file (in bytes) or a diff (in characters) that the viewer shows; the rest is cut.
const VIEW_MAX = 200_000
const sameDir = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()
const joinDir = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, '')}${/^[A-Za-z]:/.test(dir) ? '\\' : '/'}${name}`
const parentDir = (dir: string) => dir.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '')
// True when `dir` is `root` or a folder below it ("D:\\proj2" is not inside "D:\\proj").
const insideDir = (dir: string, root: string) =>
  sameDir(dir, root) || dir.replace(/\\/g, '/').toLowerCase().startsWith(root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/')

// WARNING: cmd.exe, needed for its `start` command, gives & | < > ^ and % a meaning of
// their own, so a folder named "x&calc" could run a program. A value with a space is
// passed in quotes, which makes all of these harmless except %.
const safeForCmd = (s: string) => !/[%"\r\n]/.test(s) && (/\s/.test(s) || !/[&|<>^]/.test(s))

// Opens a folder in Total Commander (a new tab in the running window) when it is
// installed, else in Windows Explorer. Given a file's path (isFile), it opens the
// file's folder with the cursor on that file. `start` hands the program over and returns
// at once: waiting for Total Commander would hold the call until it closes, and the
// call's time limit would then end the program. TOTALCMD_PATH in the environment
// names another install location. A path that cmd.exe could misread goes to Explorer.
const openFolder = async ($: any, path: string, isFile = false): Promise<void> => {
  const tc = (await $.env.get('TOTALCMD_PATH')) || 'C:\\Program Files\\totalcmd\\TOTALCMD64.EXE'
  if (safeForCmd(tc) && safeForCmd(`/L=${path}`) && (await $.fs.exists(tc).catch(() => false))) {
    await $.process.run(['cmd.exe', '/c', 'start', '', tc, '/O', '/T', `/L=${path}`]).catch(() => undefined)
  } else {
    await $.process.run(['explorer.exe', ...(isFile ? [`/select,${path}`] : [path])]).catch(() => undefined)
  }
}

// True while that agent runs, so a second press of `c` does not start another.

// True while an agent may be running: set when an Agent call starts or returns,
// cleared by the timer once none is running. Only then does the timer redraw
// the Agents tab.
let watching = false
// Runs the timer has seen running in the engine's agent list, so it can tell a
// background agent that has stopped from one that was never running.
const bgSeen = new Set<string>()

// The Agents tab refreshes every REFRESH_S seconds, so a time is rounded to that
// step: anything finer would only be wrong a moment later.
const REFRESH_S = 5

// A run time, rounded to the refresh step: `<5s`, `~45s`, `~2m 10s`, `~2h 30m`.
const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000 / REFRESH_S) * REFRESH_S)
  if (s === 0) return `<${REFRESH_S}s`
  // From one hour up, show hours and minutes only; seconds no longer matter.
  if (s >= 3600) return `~${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
  return '~' + (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`)
}

// Text that came from outside this plugin (file paths, agent descriptions, the
// audit log) is drawn in the terminal, so control characters, including the
// escape that starts a terminal sequence, are replaced with spaces first.
const clean = (s: unknown): string =>
  typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim() : ''

// The same for a whole document (a viewed file, a diff, a summary): line breaks and tabs stay.
const cleanDoc = (s: string): string => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ')

// Fit a string to `max` columns, ending with an ellipsis when it is cut.
const clipEnd = (s: string, max: number) =>
  max <= 0 ? '' : s.length <= max ? s : max === 1 ? '…' : s.slice(0, max - 1) + '…'

// A path's file name and its folder.
const split = (path: string) => {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return { name: path.slice(i + 1), dir: i > 0 ? path.slice(0, i) : '' }
}

// Files that Enter may open with their default program: documents, data, images
// and code types that Windows does not run when opened. Anything else (a program,
// a script, a shortcut, a file with no extension) is only shown in Explorer, so
// a file Claude wrote is never run by a key press.
const OPENABLE =
  /\.(md|markdown|txt|log|csv|tsv|json|jsonc|yaml|yml|toml|ini|cfg|conf|xml|ts|tsx|jsx|mjs|cjs|css|scss|less|sql|dax|tmdl|pq|m|cs|java|go|rs|c|h|cpp|hpp|kt|swift|rb|php|r|ipynb|png|jpg|jpeg|gif|webp|bmp|ico|pdf|docx|xlsx|pptx)$/i

// Opens a file by that rule: with its default program, or shown selected in Explorer.
const openFile = async ($: any, path: string): Promise<void> => {
  await $.process.run(['explorer.exe', OPENABLE.test(path) ? path : `/select,${path}`]).catch(() => undefined)
}

// The start of a text file, at most VIEW_MAX bytes. undefined when it cannot be read.
const readStart = async ($: any, path: string): Promise<{ text: string; isCut: boolean } | undefined> => {
  try {
    const { size } = await $.fs.stat(path)
    const text = await $.fs.read(path, { offset: 0, length: Math.min(size, VIEW_MAX) })
    return typeof text === 'string' ? { text, isCut: size > VIEW_MAX } : undefined
  } catch {
    return undefined
  }
}

// A NUL character near the start means the file is not text.
const isBinary = (text: string) => text.slice(0, 8000).includes('\u0000')

// Number of lines in a string (0 for an empty or missing one).
const lines = (s: unknown) => (typeof s === 'string' && s.length > 0 ? s.split('\n').length : 0)

// Added/removed line counts from the tool's diff, else from its input.
const delta = (ran: any, fallbackAdded: number, fallbackRemoved: number) => {
  const patch = ran?.result?.structuredPatch
  if (Array.isArray(patch) && patch.length > 0) {
    let added = 0
    let removed = 0
    for (const h of patch)
      for (const l of h.lines ?? []) {
        if (typeof l !== 'string') continue
        if (l.startsWith('+')) added++
        else if (l.startsWith('-')) removed++
      }
    return { added, removed }
  }
  return { added: fallbackAdded, removed: fallbackRemoved }
}

// Add a change to the list: the file's counts add up, and it moves to the top.
const bump = (
  list: readonly ChangedFile[],
  path: string,
  kind: ChangedFile['kind'],
  d: { added: number; removed: number },
): ChangedFile[] => {
  const old = list.find(f => f.path === path)
  const next: ChangedFile = {
    path,
    kind: old?.kind === 'new' ? 'new' : kind,
    added: (old?.added ?? 0) + d.added,
    removed: (old?.removed ?? 0) + d.removed,
    at: Date.now(),
  }
  return [next, ...list.filter(f => f.path !== path)].slice(0, MAX_FILES)
}

// The pane body's size, so the Client covers the whole pane (a click anywhere in
// it gives it the keys) and can clip its lines to the width.
const bodyCols = (e: unknown): number | undefined => {
  const n = (e as any)?.props?.scroll?.bodyColumns ?? (e as any)?.props?.bodyColumns
  return typeof n === 'number' && n > 0 ? n : undefined
}

// The pane body's height in rows (30 when the engine does not say).
const bodyRows = (e: unknown): number => {
  const n = (e as any)?.props?.scroll?.bodyRows
  return typeof n === 'number' && n > 0 ? n : 30
}

// The part of `$` that opens and closes panes.
type CanOpen = {
  ui: { open: (a: { id: string; title?: string; backgroundColor?: string; focus?: true }) => Promise<{ isPlaced: boolean; reason?: string }> }
}

// Tabs follow the order they are opened in: Files, Git, Agents, Audit. The tab
// asked for (Files by default) is opened once more at the end, asking for focus,
// so it is the tab that shows. Focus is only a request: it is refused while the
// prompt holds text, in which case the tab that shows is whichever the surface
// picks.
const TITLES: Record<string, string> = { [AUDIT]: 'Audit', [FILES]: 'Files', [GIT]: 'Git', [AGENTS]: 'Agents' }

type CanClose = { ui: { close: (a: { id: string }) => Promise<void> } }

// Opens the four tabs and answers whether the pane was actually drawn. The engine
// can accept an open and still not draw it (no room, or no screen attached), so
// the caller should say so instead of claiming it opened.
const openPanes = async ($: CanOpen & CanClose, focusId: string = FILES) => {
  // In a resumed or reloaded session the engine can still hold the pane from
  // before, and opening an id that is already "open" only retitles it without
  // drawing anything. Closing first makes every open a fresh one.
  for (const id of TABS) await $.ui.close({ id }).catch(() => undefined)
  for (const id of TABS) await $.ui.open({ id, title: TITLES[id], backgroundColor: BG })
  return $.ui.open({ id: focusId, title: TITLES[focusId], backgroundColor: BG, focus: true })
}

// Opens the four tabs when a session starts. Unlike openPanes it never asks for
// focus: that would take the keyboard from a person who is about to type.
// Without focus the newest tab is the one that shows, so Files is opened last (and is
// therefore the last tab in the row until the pane is opened again with /side-pane).
const openAtStart = async ($: CanOpen & CanClose) => {
  for (const id of TABS) await $.ui.close({ id }).catch(() => undefined)
  for (const id of [GIT, AGENTS, AUDIT, FILES]) await $.ui.open({ id, title: TITLES[id], backgroundColor: BG })
}

// Whether the pane opens by itself when a session starts. The choice is kept in the
// plugin's own saved storage, so it holds for every later session. On unless the
// person turned it off; storage that cannot be read counts as on.
const AUTO_OPEN = 'autoOpen'
const isAutoOpen = async ($: any): Promise<boolean> => (await $.store.get(AUTO_OPEN).catch(() => undefined)) !== false

// What a request says about opening at start: `auto-open on`, `auto-open off`, or
// `auto-open` alone, which only asks for the current setting. undefined when the
// request is about something else.
const autoOpenAsked = (text: string): 'on' | 'off' | 'show' | undefined => {
  const m = /^\s*auto-?open\b\s*(.*?)\s*$/i.exec(text)
  if (!m) return undefined
  const word = (m[1] ?? '').toLowerCase()
  return word === 'on' || word === 'off' ? word : 'show'
}

// Saves the choice (or just looks it up) and answers with a sentence for the person.
const setAutoOpen = async ($: any, asked: 'on' | 'off' | 'show'): Promise<string> => {
  if (asked !== 'show') {
    try {
      await $.store.set(AUTO_OPEN, asked === 'on')
    } catch {
      return 'The auto-open setting could not be saved, so nothing changed. Please try again.'
    }
  }
  return (await isAutoOpen($))
    ? 'Auto-open is on: the side pane opens when a session starts. To turn it off: /side-pane auto-open off'
    : 'Auto-open is off: the side pane stays closed when a session starts. To turn it on: /side-pane auto-open on'
}

// Plain-language text for a pane that was accepted but not drawn.
const notDrawn = (reason?: string) =>
  `The side pane was opened but cannot be shown in this window${reason ? ` (${reason})` : ''}. Try widening the window, or close it with /side-pane close and open it again.`

// Close every tab, which closes the whole pane.
const closePanes = async ($: CanOpen & { ui: { close: (a: { id: string }) => Promise<void> } }) => {
  for (const id of TABS) await $.ui.close({ id }).catch(() => undefined)
}

// True when a request (a command argument, or the skill's) asks to close.
const wantsClose = (text: string) => /\bclose\b/i.test(text)

// Which tab a request names ("audit", "Files tab", "git", "agents"); Files when none.
const tabFor = (text: string): string => {
  const t = text.toLowerCase()
  if (/\baudit\b/.test(t)) return AUDIT
  if (/\b(files?|changes?|explorer)\b/.test(t)) return FILES
  if (/\bgit\b/.test(t)) return GIT
  if (/\bagents?\b/.test(t)) return AGENTS
  return FILES
}

// Audit tab: reads the audit log written by the guard-and-audit plugin (audit.py,
// guard.py and auto_approve.py), one file per session: ~/.claude/audit/YYYY-MM/<session id>.log, one
// tab-separated line per action: time, session id, ok|FAIL|DENY|ASK|AUTO|MANUAL, tool,
// folder, command or file, tool_use_id, and for guard lines "# reason".
// AUTO = the guard asked, nobody answered in time, and the call was approved
// automatically. MANUAL = a correction: that approval was the person's own after all.
type AuditStatus = 'FAIL' | 'DENY' | 'ASK' | 'AUTO'
const isAuditStatus = (s: unknown): s is AuditStatus => s === 'FAIL' || s === 'DENY' || s === 'ASK' || s === 'AUTO'
type AuditEvent = { time: string; status: AuditStatus; tool: string; what: string; why: string }

// Only the end of a session's log is read: a long session's log can be large.
const TAIL_BYTES = 256 * 1024
const MAX_AUDIT = 100 // per status, so frequent ASK lines cannot push out DENY ones

// This session's log files, oldest first: last month's folder (a session can
// run past midnight on the 1st) and this month's. The id is reduced to the same
// safe characters the hooks use for the file name, so it cannot point elsewhere.
const auditPaths = async ($: any): Promise<string[]> => {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (!home) return []
  const id = String(await $.session.id()).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'unknown-session'
  const d = new Date()
  const month = (m: Date) => `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`
  const previous = new Date(d.getFullYear(), d.getMonth() - 1, 1)
  return [previous, d].map(m => `${home}/.claude/audit/${month(m)}/${id}.log`)
}

// Total size of this session's log files (0 for none yet): the timer compares it
// to know when the log has grown.
const auditSize = async ($: any): Promise<number> => {
  let total = 0
  for (const path of await auditPaths($)) total += await $.fs.stat(path).then((s: { size: number }) => s.size, () => 0)
  return total
}

// One log file's failed, blocked or asked-about calls, oldest first. A missing
// file gives none.
const readLogFile = async ($: any, path: string): Promise<AuditEvent[]> => {
  try {
    const { size } = await $.fs.stat(path)
    const offset = Math.max(0, size - TAIL_BYTES)
    const text: string = await $.fs.read(path, { offset, length: size - offset })
    const out: (AuditEvent & { id: string })[] = []
    const all = text.split('\n')
    const byHand = new Set<string>() // call ids whose AUTO line was corrected
    if (offset > 0) all.shift() // the first line of a tail may be cut
    for (const line of all) {
      const f = line.replace(/\r$/, '').split('\t')
      const status = f[2]
      if (status === 'MANUAL' && f[6]) byHand.add(f[6])
      if (f.length < 6 || !isAuditStatus(status)) continue
      out.push({
        id: f[6] ?? '',
        time: (f[0] ?? '').slice(11, 19),
        status,
        tool: clean(f[3]),
        what: clean(f[5]),
        why: clean((f[7] ?? '').replace(/^#\s*/, '')),
      })
    }
    // The corrected entries stay in the list, marked, so nothing auto-approved can be hidden by mistake.
    return out.map(({ id, ...e }) =>
      e.status === 'AUTO' && byHand.has(id) ? { ...e, why: `(probably approved by you) ${e.why}` } : e,
    )
  } catch {
    return []
  }
}

// This session's events, newest first, at most MAX_AUDIT of each status. Empty
// when there is no log yet: the tab then says there is nothing to show.
const readAuditEvents = async ($: any): Promise<AuditEvent[]> => {
  const out: AuditEvent[] = []
  for (const path of await auditPaths($)) out.push(...(await readLogFile($, path)))
  const seen: Record<AuditStatus, number> = { FAIL: 0, DENY: 0, ASK: 0, AUTO: 0 }
  return out.reverse().filter(e => ++seen[e.status] <= MAX_AUDIT)
}

// The newest auto-approved call as one text ('' for none), to notice when another is added.
const newestAuto = async ($: any): Promise<string> => {
  const e = (await readAuditEvents($)).find(r => r.status === 'AUTO')
  return e ? `${e.time} ${e.tool} ${e.what}` : ''
}

// How the Audit tab starts: with only AUTO entries when the pane opened by itself for
// one, else with every status. The number changes each time the filters must start
// afresh, because the list keeps its own filters while it stays drawn.
let auditAutoOnly = false
let auditView = 0
const startAudit = (autoOnly: boolean) => {
  auditAutoOnly = autoOnly
  auditView++
}

// Every git call that only reads starts like this: it takes no lock that could make the
// person's own git command fail, and the repository's settings cannot make it start a
// file-watching program.
const GIT_READ = ['git', '--no-optional-locks', '-c', 'core.fsmonitor=false']
// A diff that never runs the repository's own diff or text-conversion programs.
const GIT_DIFF = [...GIT_READ, 'diff', 'HEAD', '--no-ext-diff', '--no-textconv']

// The Git tab: what `git status` reports in the session's folder. It is read when the
// tab is first drawn, on `r` ({ git: true }) and after a commit, never on a timer.
// null = not read yet.
type GitRow = { path: string; kind: 'new' | 'edited'; added: number; removed: number }
let gitRows: GitRow[] | null = null
let gitNote = ''
// True when the session's folder is not in a repository (then `i` may run git init).
let gitNotRepo = false
// Branch, push and release state shown on the Git tab. null = not read, or not a repository.
let gitInfo: GitInfo | null = null
// `p` (push) and `z` (new release) publish something, so each needs a second press
// within CONFIRM_MS. This holds which key is waiting for it, and since when.
let gitArmed: { key: 'push' | 'release'; at: number } | null = null
const CONFIRM_MS = 15_000
// When the remote was last asked for news: the time it answered, or that it did not.
let gitRemote: { at: number | null; failed: boolean; busy: boolean } = { at: null, failed: false, busy: false }
// What happened last (a push that failed, a release agent's report), and whether a push is running.
let gitMessage = ''
let gitPushing = false
// The session folder that the lists were read for ('' until first known).
let shownFolder = ''

// After /cd everything shown belongs to the old folder, so it is forgotten and read
// again. A push or release waiting for its second press is dropped too, so that the
// press cannot act on another repository than the one it was asked about.
// Returns true when the folder had changed.
const followFolder = async ($: any): Promise<boolean> => {
  const now: string = await $.session.cwd().catch(() => '')
  if (!now || now === shownFolder) return false
  const changed = shownFolder !== ''
  shownFolder = now
  if (!changed) return false
  gitRows = null
  gitInfo = null
  gitNote = ''
  gitNotRepo = false
  gitArmed = null
  gitMessage = ''
  gitRemote = { at: null, failed: false, busy: false }
  summaryText = ''
  viewDoc = null
  explorerPath = ''
  return true
}

// True while the first read for the Git tab is running, so it is started only once.
let gitLoading = false
// The Git view's `s` key: a short summary of the uncommitted changes, written by
// haiku. The plugin reads the diff with git itself and sends it through the
// session's own model client, so no helper agent and no permission prompt.
let summaryText = ''
let summaryBusy = false
// WARNING: the diff text leaves this machine for the model service the session
// already uses. Files that look like secrets are left out of what is sent (see
// SECRET_NAMES and SECRET_PATHSPECS), it is cut to SUMMARY_MAX characters so a huge
// change cannot make a huge request, and `--no-ext-diff --no-textconv` stop the
// repository's own settings from running programs while the diff is read.
// Names of files that look like secrets: environment-variable files, private keys,
// certificates and key stores, credential and token files. Matched on the file name.
const SECRET_NAMES = /(^|[\\/])(\.env(\..*)?|\.npmrc|\.netrc|\.pgpass|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|pfx|p12|jks|keystore|kdbx|ppk)|.*(credential|secret|token|password).*)$/i
// The same idea as git pathspecs, so the secret files never appear in the diff.
const SECRET_PATHSPECS = [
  '.env*', '.npmrc', '.netrc', '.pgpass', 'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*',
  '*.pem', '*.key', '*.pfx', '*.p12', '*.jks', '*.keystore', '*.kdbx', '*.ppk',
  '*credential*', '*secret*', '*token*', '*password*',
].map(name => `:(top,exclude,icase,glob)**/${name}`)
const SUMMARY_MAX = 40000
const summarise = async ($: any): Promise<void> => {
  summaryBusy = true
  summaryText = ''
  $.ui.invalidate('ui.render')
  try {
    // ':/' is the whole repository; the excludes then drop the secret-looking files.
    const diff = await $.process.run([...GIT_DIFF, '--', ':/', ...SECRET_PATHSPECS])
    // -z: names come unquoted, so a name with a space or an accent is still recognised below.
    const st = await $.process.run([...GIT_READ, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'])
    const changes = String(diff.stdout).slice(0, SUMMARY_MAX)
    // Status lines are "XY path": drop the ones whose file looks like a secret.
    const lines = String(st.stdout).split('\0').filter(l => l.length > 3)
    const kept = lines.filter(l => !SECRET_NAMES.test(l.slice(3)))
    const skipped = lines.length - kept.length
    const names = kept.join('\n').slice(0, 4000)
    if (!changes.trim() && !names.trim()) {
      summaryText = 'There are no uncommitted changes to summarise.'
    } else {
      const asked = await $.model.complete({
        model: 'haiku',
        system: 'You summarise uncommitted git changes for a developer. Be brief and plain.',
        prompt:
          'Summarise these uncommitted changes in at most 6 short lines: what changed and why it matters. ' +
          'No preamble. New untracked files appear only in the status list.\n\nSTATUS:\n' + names + '\n\nDIFF:\n' + changes,
        maxTokens: 400,
      })
      summaryText = asked.isAnswered ? cleanDoc(asked.text).trim() : 'The summary could not be made (the model did not answer). Press r to try again.'
      // Say so when files were kept out, so the person knows the summary is partial.
      if (asked.isAnswered && skipped > 0) summaryText += `\n\n(${skipped} file${skipped === 1 ? '' : 's'} that look like secrets were left out.)`
    }
  } catch {
    summaryText = 'The summary could not be made (git or the model could not be reached). Press r to try again.'
  }
  summaryBusy = false
  $.ui.invalidate('ui.render')
}

// Reads the branch, what is still to be pushed, the last release tag and the newest
// commits. Only reads what is on this PC: "behind" is as of the last fetch.
const loadGitInfo = async ($: any): Promise<GitInfo> => {
  // A command that fails (no upstream, no tag, no commit yet) just means "nothing".
  const ask = async (...args: string[]): Promise<string> => {
    const done = await $.process.run([...GIT_READ, ...args]).catch(() => undefined)
    return done?.exitCode === 0 ? String(done.stdout).trim() : ''
  }
  const branch = await ask('symbolic-ref', '--short', '-q', 'HEAD')
  const upstream = await ask('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}')
  const hasRemote = (await ask('remote')) !== ''
  const [behind = 0, ahead = 0] = upstream ? (await ask('rev-list', '--left-right', '--count', '@{u}...HEAD')).split(/\s+/).map(Number) : []
  const unpushed = new Set(upstream ? (await ask('rev-list', '--abbrev-commit', '@{u}..HEAD')).split('\n') : [])
  const tag = await ask('describe', '--tags', '--abbrev=0')
  const sinceTag = tag ? Number(await ask('rev-list', '--count', `${tag}..HEAD`)) : 0
  // --no-show-signature: checking signatures would start another program.
  const log = await ask('log', '-n', '20', '--no-show-signature', '--format=%h%x09%cr%x09%s')
  const commits = log
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [hash = '', when = '', ...subject] = line.split('\t')
      return { hash, when, subject: clean(subject.join(' ')), unpushed: unpushed.has(hash) }
    })
  return { branch: clean(branch), upstream: clean(upstream), hasRemote, ahead, behind, tag: clean(tag), sinceTag, commits }
}

// Settings that would make `git fetch` start a program chosen by the folder itself.
const RISKY_SETTINGS = '^(core\\.(sshcommand|askpass|gitproxy)|credential\\..*helper|remote\\..*\\.(uploadpack|vcs))$'

// Asks the remote for new commits and tags, so that "pushed" and "released" are true
// and not just what this PC saw last. Releases made on GitHub create their tag only there.
// WARNING: this contacts the remote and writes remote branches and tags into the
// repository. It never changes files or local branches. Hooks are switched off, a
// sign-in window is never opened, and a repository whose own settings name a program
// to run is not fetched at all.
const fetchGit = async ($: any): Promise<void> => {
  if (gitRemote.busy || gitNotRepo || !gitInfo?.hasRemote) return
  gitRemote = { ...gitRemote, busy: true }
  $.ui.invalidate('ui.render')
  const risky = await $.process.run([...GIT_READ, 'config', '--local', '--get-regexp', RISKY_SETTINGS]).catch(() => undefined)
  // git config answers 1 when nothing matches, which is the only safe answer.
  const done = risky?.exitCode === 1
    ? await $.process
        .run([...GIT_READ, '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never', 'fetch', '--tags', '--quiet', '--no-recurse-submodules'], {
          env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
          timeoutMs: 30_000,
        })
        .catch(() => undefined)
    : undefined
  const failed = done?.exitCode !== 0
  gitRemote = { at: failed ? gitRemote.at : Date.now(), failed, busy: false }
  await loadGit($)
  $.ui.invalidate('ui.render')
}

// Sends the commits to the remote.
// WARNING: this publishes the commits. It runs only after `p` was pressed twice, never
// forces, and never waits for a typed password (git fails instead).
const pushGit = async ($: any): Promise<void> => {
  const info = gitInfo
  if (!info || gitPushing) return
  gitPushing = true
  gitMessage = ''
  $.ui.invalidate('ui.render')
  // A branch without an upstream is published to "origin" and tracks it from then on.
  const argv = info.upstream ? ['git', 'push'] : ['git', 'push', '-u', 'origin', info.branch]
  const done = await $.process.run(argv, { env: { GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 120_000 }).catch(() => undefined)
  gitPushing = false
  if (done?.exitCode === 0) {
    $.ui.toast('Pushed.')
  } else {
    const detail = clean(String(done?.stderr ?? '').split('\n').find(l => /rejected|error|fatal/i.test(l)) ?? '')
    gitMessage = 'The push did not work. Check the connection and your sign-in, or pull first if the remote has newer commits.' + (detail ? ` Git said: ${detail}` : '')
  }
  await loadGit($)
  $.ui.invalidate('ui.render')
}

const RELEASE_DESC = 'Release a new version (side-pane)'
const RELEASE_NOTE =
  'The user pressed `z` twice in the side pane: a helper agent started by the side-pane plugin is releasing ' +
  'a new version. You did not start it. Until it has finished, do not commit, push or release in this repository ' +
  'yourself. If its report reaches you, tell the user the outcome.'

// The agents the Git tab can start. Both change the repository, so only one runs at a time.
// WARNING: a release is public and hard to undo. What the agent may do is set by its
// file in agents/, and the person's permission settings apply to each command it runs.
const HELPERS = {
  commit: { name: 'Commit', agent: 'side-pane:committer', desc: COMMIT_DESC, prompt: 'Commit the current changes in this repository. The user asked for this from the side pane.', note: COMMIT_NOTE, minutes: 5 },
  release: { name: 'Release', agent: 'side-pane:releaser', desc: RELEASE_DESC, prompt: 'Release a new version of the project in this folder. The user asked for this from the side pane.', note: RELEASE_NOTE, minutes: 30 },
} as const
let helperRunning: keyof typeof HELPERS | null = null
// The release helper's id, so that its final report can be told from other agents' ones.
let releaseAgentId = ''

// Starts a helper agent, lists it on the Agents tab, leaves Claude a note about it, and
// reads git again when it stops.
const runHelper = async ($: any, type: keyof typeof HELPERS): Promise<void> => {
  const helper = HELPERS[type]
  if (helperRunning) {
    $.ui.toast(`A ${helperRunning} is already running.`)
    return
  }
  // Claim the slot before the first await: a second key press that arrives while the
  // agent is still starting must see it taken, or two agents would start.
  helperRunning = type
  const started = await $.agent
    .spawn({ prompt: helper.prompt, description: helper.desc, subagentType: helper.agent })
    .catch(() => undefined)
  if (!started || 'deny' in started) {
    helperRunning = null
    const why = started && 'deny' in started && started.deny ? ` Claude Code said: ${started.deny}` : ''
    $.ui.toast(`The ${type} could not be started. Update or reinstall the side-pane plugin, then try again.${why}`)
    return
  }
  const runId = `${Date.now()}-${runCounter++}`
  const agentId = started.agentId
  // The model the agent's file chose.
  const model = started.model
  if (type === 'release') releaseAgentId = agentId ?? ''
  watching = true // so the Agents tab keeps its run time current
  await update($, agents, l =>
    [{ id: runId, type, description: helper.desc, status: 'running' as const, model, agentId, startedAt: Date.now() }, ...l].slice(0, MAX_AGENTS),
  )
  $.ui.toast(`${helper.name} started (${model}). See the Agents tab.`)
  // Claude reads the note with its next request. It starts no turn, and the helper
  // goes on even if the note cannot be added.
  void $.session.append({ message: { type: 'user', content: [{ type: 'text', text: helper.note }] } }).catch(() => undefined)
  // Every 2 s, until the agent stops (or its time is up): then record how it ended,
  // read git again and tell the person.
  const startedAt = Date.now()
  const timer = $.clock.every(2000, async () => {
    // No answer to the question "who is running" is not the same as "it has finished".
    const live: any[] | undefined = await $.agent.list().catch(() => undefined)
    const info = live?.find(i => i.id === agentId)
    const over = Date.now() - startedAt > helper.minutes * 60 * 1000
    const unfinished = !live || info?.taskStatus === 'running'
    if (unfinished && !over) return
    timer.cancel()
    helperRunning = null
    if (unfinished) {
      $.ui.toast(`The ${type} is taking more than ${helper.minutes} minutes. Check the Agents tab, then press r in the Git tab.`)
      return
    }
    const failed = info?.taskStatus === 'failed' || info?.taskStatus === 'killed'
    const now = Date.now()
    await update($, agents, l =>
      l.map(a => (a.id === runId ? { ...a, status: failed ? ('failed' as const) : ('done' as const), endedAt: now, endKnown: true } : a)),
    )
    await loadGit($)
    // A release made on GitHub creates its tag only there, so the remote is asked too.
    if (type === 'release') await fetchGit($)
    $.ui.invalidate('ui.render')
    $.ui.toast(
      failed ? `The ${type} agent failed. Check the Agents tab.`
        : type === 'release' ? 'The release agent finished. Its report is on the Git tab.'
        : 'Commit finished. The Git view was refreshed.',
    )
  })
}

// Reads the Git tab's list again: the changed files and, for tracked ones, their line counts.
const loadGit = async ($: any): Promise<void> => {
  try {
    const top = await $.process.run([...GIT_READ, 'rev-parse', '--show-toplevel'])
    if (top.exitCode !== 0) {
      gitRows = []
      gitNote = 'This folder is not a git repository'
      gitNotRepo = true
      gitInfo = null
      return
    }
    gitNotRepo = false
    const root = String(top.stdout).trim()
    const winPath = (rel: string) => (/^[A-Za-z]:/.test(root) ? `${root}/${rel}`.replace(/\//g, '\\') : `${root}/${rel}`)
    // -z: paths are NUL-separated and never quoted; untracked files are listed one by one.
    const st = await $.process.run([...GIT_READ, 'status', '--porcelain=v1', '-z', '--untracked-files=all'])
    // Line counts for tracked changes (untracked files have none).
    const nu = await $.process.run([...GIT_DIFF, '--numstat', '-z']).catch(() => ({ exitCode: 1, stdout: '' }))
    const counts = new Map<string, [number, number]>()
    if (nu.exitCode === 0) {
      const parts = String(nu.stdout).split('\0')
      for (let i = 0; i < parts.length; i++) {
        const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(parts[i] ?? '')
        if (!m) continue
        let name = m[3] ?? ''
        // A rename is "a\tr\t" then the old and new paths as the next two items.
        if (name === '') { name = parts[i + 2] ?? ''; i += 2 }
        counts.set(name, [m[1] === '-' ? 0 : Number(m[1]), m[2] === '-' ? 0 : Number(m[2])])
      }
    }
    const out: GitRow[] = []
    const items = String(st.stdout).split('\0')
    for (let i = 0; i < items.length; i++) {
      const it = items[i] ?? ''
      if (it.length < 4) continue
      const xy = it.slice(0, 2)
      const rel = it.slice(3)
      if (xy[0] === 'R' || xy[0] === 'C') i++ // the next item is the old name of a rename
      const c = counts.get(rel) ?? [0, 0]
      out.push({ path: winPath(rel), kind: xy === '??' || xy[0] === 'A' ? 'new' : 'edited', added: c[0], removed: c[1] })
    }
    gitRows = out
    gitNote = ''
    gitInfo = await loadGitInfo($)
  } catch {
    gitRows = []
    gitNotRepo = false
    gitNote = 'git could not be run (is it installed?)'
    gitInfo = null
  }
}

// True when a path is one the Changes list or the Git list shows. Only such a path is
// ever read, diffed or copied, so a message cannot name an arbitrary file.
const isListed = async ($: any, path: string): Promise<boolean> =>
  (await read($, files)).some(f => f.path === path) || (gitRows ?? []).some(f => f.path === path)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Newer versions of Claude Code refuse this name, because the plugin's skill already
    // has it. That must not stop the rest, or the timer below would never start.
    await $.command
      .register({ name: 'side-pane', description: 'Open the side pane, optionally on one tab', argumentHint: '[files|git|agents|audit|close|auto-open on|auto-open off]' })
      .catch(() => undefined)

    // One timer, every 5 s, that works only for the tab being shown:
    // - Audit (every other tick, so every 10 s): the log is written by other
    //   hooks, so look at its size and redraw when it grew. This one also works while
    //   the tab is not showing: a new AUTO entry opens the pane on Audit.
    // - Agents (every tick): while an agent may be running (`watching`), redraw so
    //   its status and timer stay current; when none is running any more, redraw
    //   once more and stop until the next agent starts.
    // Otherwise, with another tab showing or the pane closed, it does nothing.
    let seen = -1
    // AUTO entries already there when the session starts or resumes don't open the pane.
    let lastAuto = await newestAuto($).catch(() => '')
    let tick = 0
    let gitWasShown = false
    await followFolder($)
    $.clock.every(5000, async () => {
      tick++
      const open: readonly any[] = await $.ui.panes().catch(() => [])
      const shown = (id: string) => open.some(p => p.id === id && p.isShown)
      let redraw = await followFolder($)

      // Coming back to the Git tab: commits may have been made elsewhere meanwhile.
      if (shown(GIT) && !gitWasShown && gitRows !== null) {
        await loadGit($)
        redraw = true
      }
      gitWasShown = shown(GIT)

      if (tick % 2 === 0) {
        try {
          const size = await auditSize($)
          if (size !== seen) {
            seen = size
            redraw = shown(AUDIT)
            const auto = await newestAuto($)
            if (auto && auto !== lastAuto) {
              startAudit(true)
              // Already on Audit: only the filter changes. Else open the pane there.
              if (!shown(AUDIT)) await openPanes($, AUDIT)
              redraw = true
              $.ui.toast('The guard asked and nobody answered, so the call was approved automatically. See the Audit tab.')
            }
            lastAuto = auto
          }
        } catch {
          // the log cannot be checked: leave the tab as it is
        }
      }

      if (watching && shown(AGENTS)) {
        try {
          const stored = await read($, agents)
          const live: any[] = await $.agent.list()
          let running = false
          const stopped = new Set<string>()
          for (const a of stored) {
            if (!a.agentId) {
              if (a.status === 'running') running = true // its Agent call has not returned yet
              continue
            }
            const info = live.find(i => i.id === a.agentId)
            if (info?.taskStatus === 'running') {
              running = true
              bgSeen.add(a.id)
            } else if (bgSeen.has(a.id)) {
              stopped.add(a.id) // seen running, now stopped: this is its end (to about 5 s)
              bgSeen.delete(a.id)
            }
          }
          if (stopped.size > 0) {
            const now = Date.now()
            await update($, agents, l => l.map(a => (stopped.has(a.id) ? { ...a, endedAt: now, endKnown: true } : a)))
          }
          if (!running) watching = false
          redraw = true
        } catch {
          watching = false // the engine's agent list is unavailable
        }
      }

      if (redraw) $.ui.invalidate('ui.render')
    })
    // Only where a person is at the prompt: a scripted run has no screen to draw on.
    // A failure here must not disturb the start of the session.
    if (e.isInteractive && (await isAutoOpen($))) await openAtStart($).catch(() => undefined)
    return next(e)
  })

  // The person's close mark (X) or close key on one of our tabs closes the whole
  // pane: the other tabs are closed with it. Closes made by this plugin do not
  // repeat it.
  on('ui.close', async ($, e, next) => {
    if (e.origin.kind === 'person' && TABS.includes(e.id)) {
      for (const id of TABS) if (id !== e.id) await $.ui.close({ id }).catch(() => undefined)
    }
    return next(e)
  })

  // /side-pane [files|git|agents|audit|close|auto-open on|auto-open off]
  on('command.run', { command: 'side-pane' }, async ($, e) => {
    const auto = autoOpenAsked(e.args)
    if (auto) return { text: await setAutoOpen($, auto) }
    if (wantsClose(e.args)) {
      await closePanes($)
      return { text: 'Side pane closed.' }
    }
    const id = tabFor(e.args)
    if (id === AUDIT) startAudit(false)
    const placed = await openPanes($, id)
    return { text: placed.isPlaced ? `Side pane opened on ${TITLES[id]}.` : notDrawn(placed.reason) }
  })

  // The side-pane skill: when Claude calls it, the pane is opened or closed here,
  // on the Skill tool call itself. A hook on the skill's text would not run when
  // Claude Code finds the skill already loaded and skips expanding it again.
  // `args` is the tab asked for (audit, files, git, agents), `close`, or
  // `auto-open on` / `auto-open off`, which changes the setting and leaves the pane as it is.
  on('tool.call', { tool: 'Skill' }, async ($, e, next) => {
    const call = e as unknown as { skill?: unknown; args?: unknown }
    if (typeof call.skill === 'string' && /^(side-pane:)?side-pane$/.test(call.skill)) {
      const asked = typeof call.args === 'string' ? call.args : ''
      const auto = autoOpenAsked(asked)
      if (auto) $.ui.toast(await setAutoOpen($, auto))
      else if (wantsClose(asked)) await closePanes($)
      else {
        if (tabFor(asked) === AUDIT) startAudit(false)
        const placed = await openPanes($, tabFor(asked))
        // The skill's own reply cannot know this, so tell the person here.
        if (!placed.isPlaced) $.ui.toast(notDrawn(placed.reason))
      }
    }
    return next(e)
  })

  // The release helper's last words say what was released, or why it stopped, so they
  // are shown on the Git tab.
  on('turn.complete', async ($, e, next) => {
    if (releaseAgentId && e.agentId === releaseAgentId) {
      const report = clean(e.answer)
      gitMessage = report
        ? `Release agent: ${report.length > 400 ? `${report.slice(0, 400)}…` : report}`
        : 'The release agent ended without a report. Check the Agents tab.'
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  // Agents tab: every subagent Claude launches, running then done or failed.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    // The helpers started by the Git view are listed by its own code.
    if (clean(e.description) === COMMIT_DESC || clean(e.description) === RELEASE_DESC) return next(e)
    const id = `${Date.now()}-${runCounter++}`
    const run: AgentRun = {
      id,
      type: clean(e.subagent_type) || 'agent',
      description: clean(e.description),
      status: 'running',
      model: clean(e.model) || undefined,
      startedAt: Date.now(),
    }
    watching = true
    await update($, agents, l => [run, ...l].slice(0, MAX_AGENTS))
    const ran = await next(e)
    watching = true // a background agent is still running after the call returns
    const status: AgentRun['status'] = ran.deny !== undefined ? 'denied' : ran.isError ? 'failed' : 'done'
    const agentId = (ran as any).result?.agentId
    // A background agent is still running when its call returns; then the return
    // is only a hand-off, so its end is not known yet (the timer notes it later).
    let isBackground = false
    if (typeof agentId === 'string') {
      const live: any[] = await $.agent.list().catch(() => [])
      isBackground = live.some(i => i.id === agentId && i.taskStatus === 'running')
      if (isBackground) bgSeen.add(id)
    }
    await update($, agents, l =>
      l.map(a =>
        a.id === id
          ? { ...a, status, agentId: typeof agentId === 'string' ? agentId : a.agentId, endedAt: Date.now(), endKnown: !isBackground }
          : a,
      ),
    )
    return ran
  })

  // Commits and pushes made from the shell change what the Git tab should show, so it
  // is read again after such a command. Only once the tab has been read at all.
  for (const tool of ['Bash', 'PowerShell'] as const) {
    on('tool.call', { tool }, async ($, e, next) => {
      const ran = await next(e)
      if (gitRows !== null && /\b(git|gh)\b/.test(String((e as { command?: unknown }).command ?? ''))) {
        void loadGit($).then(() => $.ui.invalidate('ui.render'))
      }
      return ran
    })
  }

  // Draw the Agents tab (a plain list; the timer redraws it while one runs).
  on('ui.render', { component: 'Pane', requestId: AGENTS }, async ($, e) => {
    const stored = await read($, agents)
    // The engine knows each agent's real model and live status, which a
    // background agent's hand-off does not tell us. Fall back to what we stored.
    const live: any[] = await $.agent.list().catch(() => [])
    const list = stored.map((a): AgentRun & { shownModel?: string; end?: number } => {
      const info = a.agentId ? live.find(i => i.id === a.agentId) : undefined
      let status = a.status
      if (info?.taskStatus === 'running') status = 'running'
      else if (info?.taskStatus === 'failed' || info?.taskStatus === 'killed') status = 'failed'
      // A running agent shows its elapsed time (its start is exact). A finished one
      // shows a time only when its end is known; otherwise none.
      const end = status === 'running' ? undefined : a.endKnown ? a.endedAt : undefined
      return { ...a, status, end, shownModel: info?.model ?? a.model }
    })
    // Running agents first (each group keeps its order).
    const sorted = [...list.filter(a => a.status === 'running'), ...list.filter(a => a.status !== 'running')]
    const running = sorted.filter(a => a.status === 'running').length
    const { Box, Text, Button } = $.ui.resolve(e)
    // Usable columns: the pane body, less 4 so a full row never reaches the edge
    // or the scrollbar and wraps.
    const width = Math.max(16, (bodyCols(e) ?? 40) - 4)
    // Showing another agent (or going back to main) is only allowed as the answer
    // to the person's own press, so each row is a Button, not a client message.
    const show = (agentId?: string) => async () => {
      const shown = await $.ui.view(agentId ? { agentId } : {})
      if (shown.deny) $.ui.toast(shown.deny)
    }
    let hot = 0
    return (
      <Box flexDirection="column">
        {/* Only shown while an agent is running: nothing to go back from otherwise. */}
        {running > 0 ? (
          <Button key="main" plain hotkey="m" onPress={show()}>
            <Text color="#b1b9f9">{'◀ main conversation  (m)'}</Text>
          </Button>
        ) : null}
        <Box flexDirection="column" overflowY="scroll">
          {sorted.length === 0 ? <Text color="#5c5c5c">No agents launched yet.</Text> : null}
          {sorted.map(a => {
            // One row: status and duration always fit; the type, then the model,
            // take what room is left and are shortened or dropped. No duration
            // for a finished run whose end is not known.
            const isRunning = a.status === 'running'
            const status = isRunning ? '● running' : a.status === 'done' ? '✔ done' : `✘ ${a.status}`
            const dur = isRunning || a.end !== undefined ? ago((a.end ?? Date.now()) - a.startedAt) : ''
            const model = a.shownModel ? a.shownModel.replace(/^claude-/, '') : ''
            // Running agents the engine knows get a digit key (1-9) that opens them.
            const openable = isRunning && a.agentId !== undefined && hot < 9
            const digit = openable ? String(++hot) : ''
            let room = width - status.length - (dur ? 2 + dur.length : 0) - (digit ? 4 : 0)
            const typeText = room >= 6 ? clipEnd(a.type, room - 2) : ''
            if (typeText) room -= typeText.length + 2
            const modelText = model && room >= 6 ? clipEnd(model, room - 2) : ''
            const body = (
              <Box flexDirection="column">
                <Text> </Text>
                <Box flexDirection="row">
                  <Text bold color={isRunning ? '#ffd43b' : a.status === 'done' ? 'green' : '#ff6b6b'}>
                    {status}
                  </Text>
                  {typeText ? <Text>{`  ${typeText}`}</Text> : null}
                  {modelText ? <Text color="#b1b9f9">{`  ${modelText}`}</Text> : null}
                  {dur ? <Text color="#8a8a8a">{`  ${dur}`}</Text> : null}
                  {digit ? <Text color="#8a8a8a">{`  (${digit})`}</Text> : null}
                </Box>
                <Text color="#5c5c5c" wrap="truncate-end">{`  ${clipEnd(a.description, width - 2)}`}</Text>
              </Box>
            )
            return openable ? (
              <Button key={a.id} plain hotkey={digit} onPress={show(a.agentId)}>
                {body}
              </Button>
            ) : (
              <Box key={a.id}>{body}</Box>
            )
          })}
        </Box>
        <Text color="#5c5c5c">
          {sorted.length === 0 ? '' : `${sorted.length} ${sorted.length === 1 ? 'agent' : 'agents'} · ${running} running · click, Tab+Enter or digit to open`}
        </Text>
      </Box>
    )
  })

  // Draw the Audit tab: the list itself is the client module audit.tsx.
  on('ui.render', { component: 'Pane', requestId: AUDIT }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text } = els
    if (!('Client' in els)) return <Text dimColor>The audit list needs the terminal or desktop app.</Text>
    const { Client } = els
    const rows = await readAuditEvents($)
    return (
      <Box flexDirection="column">
        <Client key={`audit-${auditView}`} module="./audit.tsx" props={{ rows, cols: bodyCols(e), autoOnly: auditAutoOnly }} width="100%" height={bodyRows(e)} autoFocus />
      </Box>
    )
  })

  // Changes tab: track the files Claude writes or edits.
  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) {
      const kind = (ran as any).result?.type === 'create' ? 'new' : 'edited'
      const d = delta(ran, lines(e.content), 0)
      await update($, files, l => bump(l, e.file_path, kind, d))
    }
    return ran
  })

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) {
      const d = delta(ran, lines(e.new_string), lines(e.old_string))
      await update($, files, l => bump(l, e.file_path, 'edited', d))
    }
    return ran
  })

  on('tool.call', { tool: 'NotebookEdit' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError)
      await update($, files, l => bump(l, e.notebook_path, 'edited', { added: lines(e.new_source), removed: 0 }))
    return ran
  })

  // What the keys in the Files and Git lists ask for (files.tsx posts one of these).
  // Every name or path is checked against a list this module made itself, so a message
  // cannot name an arbitrary file.
  on('ui.message', async ($, e, next) => {
    // The Files and the Git tab draw the same list module.
    const fromList = e.element === 'files' || e.element === 'git'
    const data = e.data as { view?: unknown; viewPath?: unknown; diffPath?: unknown; refEntry?: unknown; refPath?: unknown; viewClose?: unknown; open?: unknown; openEntry?: unknown; cd?: unknown; cdUp?: unknown; focus?: unknown; focusPath?: unknown; openCurrent?: unknown; git?: unknown; gitInit?: unknown; commit?: unknown; summary?: unknown; push?: unknown; release?: unknown } | null
    // `s` in the Git tab: have the changes summarised (see summarise above).
    if (fromList && data?.summary === true) {
      if (!summaryBusy) void summarise($)
      return {}
    }
    // `p` and `z` in the Git tab, offered when everything is committed: push, or start
    // the release helper. The first press only asks for the second one.
    if (fromList && (data?.push === true || data?.release === true)) {
      // The folder may have changed since the tab was drawn: then only show the new one.
      if (await followFolder($)) {
        $.ui.invalidate('ui.render')
        return {}
      }
      const key = data.push === true ? ('push' as const) : ('release' as const)
      // A release with uncommitted changes would leave them out, so it needs a clean folder.
      // No release tag means no release from here: the first one is made outside this pane.
      if (helperRunning) {
        $.ui.toast(`A ${helperRunning} is running. Try again when it has finished.`)
        return {}
      }
      if (!gitInfo || gitPushing || (key === 'release' && ((gitRows ?? []).length > 0 || !gitInfo.tag))) return {}
      if (gitArmed?.key !== key || Date.now() - gitArmed.at > CONFIRM_MS) {
        const armed = { key, at: Date.now() }
        gitArmed = armed
        gitMessage = ''
        // Takes the question away again if it is not answered in time.
        const timer = $.clock.every(CONFIRM_MS, async () => {
          timer.cancel()
          if (gitArmed === armed) {
            gitArmed = null
            $.ui.invalidate('ui.render')
          }
        })
        $.ui.invalidate('ui.render')
        return {}
      }
      gitArmed = null
      if (key === 'push') {
        void pushGit($)
      } else {
        await runHelper($, 'release')
      }
      return {}
    }
    // `c` in the Git tab: the committer agent commits the changes. The
    // person's permission settings apply to it as to any agent.
    if (fromList && data?.commit === true) {
      await runHelper($, 'commit')
      return {}
    }
    // `i` in the Git tab, offered when the folder is not in a repository.
    // WARNING: git init creates a .git folder in the session's folder. It runs only
    // after git itself has just said there is no repository here, so it never
    // re-initialises an existing one.
    if (fromList && data?.gitInit === true) {
      await loadGit($)
      if (gitNotRepo) {
        const made = await $.process.run(['git', 'init']).catch(() => undefined)
        if (made?.exitCode === 0) $.ui.toast('Created a git repository in this folder.')
        else $.ui.toast('Could not create a git repository here. Run git init yourself to see why.')
        await loadGit($)
      }
      $.ui.invalidate('ui.render')
      return {}
    }
    // `r` in the Git tab: read git again.
    if (fromList && data?.git === true) {
      gitArmed = null
      gitMessage = ''
      await loadGit($)
      void fetchGit($)
      $.ui.invalidate('ui.render')
      return {}
    }
    // Enter on a Changes or Git row: open the file.
    if (fromList && typeof data?.open === 'string') {
      if (await isListed($, data.open)) await openFile($, data.open)
      return {}
    }
    // The viewer was closed: show the list again.
    if (fromList && data?.viewClose === true) {
      viewDoc = null
      $.ui.invalidate('ui.render')
      return {}
    }
    // Which tab asked: the viewer then shows only on that tab.
    const tab: 'files' | 'git' = e.element === 'git' ? 'git' : 'files'
    const extOf = (n: string) => (/\.([A-Za-z0-9]+)$/.exec(n)?.[1] ?? '').toLowerCase()
    // `v`: show a file's content. From the Explorer it is a file name in the folder
    // being shown (matched against a fresh listing); from Changes or Git it is a path
    // in the list. Markdown is formatted; any other text file is shown with line
    // numbers; a file with binary content is refused.
    if (fromList && (typeof data?.view === 'string' || typeof data?.viewPath === 'string')) {
      let path = ''
      let name = ''
      if (typeof data.view === 'string') {
        const wanted = data.view
        const root = await $.session.cwd().catch(() => '')
        const here = explorerPath || root
        const found = here ? (await $.fs.list(here).catch(() => [])).find((en: any) => en.kind !== 'dir' && clean(en.name) === wanted) : undefined
        if (found) {
          path = joinDir(here, found.name)
          name = wanted
        }
      } else if (await isListed($, data.viewPath as string)) {
        path = data.viewPath as string
        name = clean(split(path).name)
      }
      if (path) {
        const doc = await readStart($, path)
        if (!doc) $.ui.toast(`${name} could not be read. It may have been deleted or be in use by another program.`)
        else if (isBinary(doc.text)) $.ui.toast(`${name} looks like a binary file, so it cannot be shown here.`)
        else {
          const ext = extOf(name)
          viewDoc = { tab, name, ext, kind: ext === 'md' || ext === 'markdown' ? 'md' : 'text', text: cleanDoc(doc.text) + (doc.isCut ? '\n\n…(file cut here)' : '') }
        }
      }
      $.ui.invalidate('ui.render')
      return {}
    }
    // `d` on a Changes or Git row: the file's uncommitted changes as a diff. A file
    // git does not track yet is shown whole, every line as added.
    // WARNING: this runs git on a path from the list only, with the repository's
    // diff and text-conversion programs switched off, so it cannot run anything else.
    if (fromList && typeof data?.diffPath === 'string') {
      const path = data.diffPath
      if (await isListed($, path)) {
        const name = clean(split(path).name)
        const ran = await $.process.run([...GIT_DIFF, '--', path]).catch(() => undefined)
        let text = ''
        if (!ran || ran.exitCode !== 0) {
          $.ui.toast('Git could not show a diff for this file (is the folder a git repository?).')
        } else {
          text = String(ran.stdout)
          if (!text.trim()) {
            const whole = await readStart($, path)
            const tracked = await $.process.run([...GIT_READ, 'ls-files', '--error-unmatch', '--', path]).catch(() => undefined)
            if (whole && tracked && tracked.exitCode !== 0 && !isBinary(whole.text))
              text = `New file (not tracked by git yet): ${name}\n` + whole.text.split('\n').map(l => `+${l}`).join('\n') + (whole.isCut ? '\n…(file cut here)' : '')
            else text = 'No differences from the last commit.'
          }
          viewDoc = { tab, name: `${name} (diff)`, ext: 'diff', kind: 'diff', text: cleanDoc(text.slice(0, VIEW_MAX)) + (text.length > VIEW_MAX ? '\n…(diff cut here)' : '') }
        }
      }
      $.ui.invalidate('ui.render')
      return {}
    }
    // `@` on a row: put `@path` (relative to the session's folder, with / separators)
    // on the clipboard, ready to paste into the prompt. There is no call that types
    // into the prompt box itself, so the clipboard is the way.
    if (fromList && (typeof data?.refEntry === 'string' || typeof data?.refPath === 'string')) {
      const root = await $.session.cwd().catch(() => '')
      let path = ''
      if (typeof data.refEntry === 'string') {
        const here = explorerPath || root
        const found = here ? (await $.fs.list(here).catch(() => [])).find((en: any) => clean(en.name) === data.refEntry) : undefined
        if (found) path = joinDir(here, found.name) + (found.kind === 'dir' ? '/' : '')
      } else if (await isListed($, data.refPath as string)) path = data.refPath as string
      if (path) {
        const norm = path.replace(/\\/g, '/')
        const base = root.replace(/\\/g, '/').replace(/\/+$/, '')
        const rel = base && norm.toLowerCase().startsWith(base.toLowerCase() + '/') ? norm.slice(base.length + 1) : norm
        const ref = `@${rel}`
        const copied = await $.ui.copy({ text: ref }).catch(() => ({ isCopied: false }))
        $.ui.toast(copied.isCopied ? `Copied ${clean(ref)}. Paste it into the prompt.` : 'The clipboard could not be used here.')
      }
      return {}
    }
    // Explorer view: go into a folder, or up one level. The name is matched against
    // a fresh listing of the current folder, so only a real subfolder is entered, and
    // "up" never goes above the session's folder.
    if (fromList && (typeof data?.cd === 'string' || data?.cdUp === true)) {
      const root = await $.session.cwd().catch(() => '')
      const here = explorerPath || root
      if (root) {
        if (data.cdUp === true) {
          // Back at the top, use the session folder as given: "D:" alone, without its
          // slash, would mean another folder than "D:\\".
          const up = parentDir(here)
          if (!sameDir(here, root)) explorerPath = sameDir(up, root) ? root : up
        } else {
          const wanted = data.cd as string
          const found = (await $.fs.list(here).catch(() => [])).find((en: any) => en.kind === 'dir' && clean(en.name) === wanted)
          if (found) explorerPath = joinDir(here, found.name)
        }
      }
      $.ui.invalidate('ui.render')
      return {}
    }
    // `o` on a file of the Changes or Git list: show it in Total Commander. Only a
    // path that one of the lists shows is acted on.
    if (fromList && typeof data?.focusPath === 'string') {
      if (await isListed($, data.focusPath)) await openFolder($, data.focusPath, true)
      return {}
    }
    // The top row of the Explorer view: open the session's own folder (not the
    // subfolder being shown) in Total Commander.
    if (fromList && data?.openCurrent === true) {
      const root = await $.session.cwd().catch(() => '')
      if (root) await openFolder($, root)
      return {}
    }
    // `o` on an Explorer item: a folder opens in Total Commander (or Windows Explorer
    // if that is not installed); a file by the same rule as the lists.
    if (fromList && typeof data?.openEntry === 'string') {
      const wanted = data.openEntry
      const root = await $.session.cwd().catch(() => '')
      const here = explorerPath || root
      const found = here ? (await $.fs.list(here).catch(() => [])).find((en: any) => clean(en.name) === wanted) : undefined
      if (found) {
        const path = joinDir(here, found.name)
        if (found.kind === 'dir') {
          await openFolder($, path)
        } else if (data.focus === true) {
          // `o` on a file: its folder in Total Commander, cursor on the file.
          await openFolder($, path, true)
        } else {
          await openFile($, path)
        }
      }
      return {}
    }
    return next(e)
  })

  // The two list tabs share the shaping of a row.
  const shapeRow = (f: { path: string; kind: 'new' | 'edited'; added?: number; removed?: number }) => ({
    name: clean(split(f.path).name),
    dir: clean(split(f.path).dir),
    path: f.path,
    kind: f.kind,
    added: f.added ?? 0,
    removed: f.removed ?? 0,
  })

  // When one of this plugin's list modules fails to load or to draw, say so in
  // plain words (the engine otherwise draws the tab again without telling anyone).
  on('ui.fault', async ($, e, next) => {
    const f = e as unknown as { reason?: unknown; phase?: unknown }
    $.ui.toast(`The side pane had a problem drawing a tab${typeof f.reason === 'string' ? `: ${f.reason}` : ''}. Details: ${String(f.phase ?? 'unknown')}.`)
    return next(e)
  })

  // Draw the Files tab: its Changes view (the files Claude wrote or edited) and its
  // Explorer view; the lists themselves are the client module files.tsx.
  on('ui.render', { component: 'Pane', requestId: FILES }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text } = els
    if (!('Client' in els)) return <Text dimColor>The changed-files list needs the terminal or desktop app.</Text>
    const { Client } = els
    const list = await read($, files)
    const rows = [...list].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).map(shapeRow)
    // Explorer view: the current folder (the session's folder to start), folders
    // first. A ".." row goes up when the person is inside a subfolder.
    const root = await $.session.cwd().catch(() => '')
    // A folder outside the session's folder (it changed with /cd) is dropped.
    if (!explorerPath || !root || !insideDir(explorerPath, root)) explorerPath = root
    const listed: any[] = explorerPath ? await $.fs.list(explorerPath).catch(() => []) : []
    const explorer = listed
      .map(en => ({ name: clean(en.name), isDir: en.kind === 'dir' }))
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      .slice(0, 500)
    const canGoUp = !!root && !sameDir(explorerPath, root)
    if (canGoUp) explorer.unshift({ name: '..', isDir: true })
    // The first row opens the session's folder in Total Commander.
    explorer.unshift({ name: 'Open session folder in Total Commander', isDir: false, special: 'tc' } as any)
    return (
      <Box flexDirection="column">
        <Client key="files" module="./files.tsx" props={{ mode: 'session', rows, explorer, explorerDir: clean(explorerPath), explorerUp: canGoUp, view: viewDoc?.tab === 'files' ? viewDoc : null, cols: bodyCols(e) }} width="100%" height={bodyRows(e)} autoFocus />
      </Box>
    )
  })

  // Draw the Git tab: what `git status` reports, with the same client module. The
  // first time the tab is drawn, git is read for it; after that `r` refreshes.
  on('ui.render', { component: 'Pane', requestId: GIT }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text } = els
    if (!('Client' in els)) return <Text dimColor>The git list needs the terminal or desktop app.</Text>
    const { Client } = els
    if (gitRows === null && !gitLoading) {
      gitLoading = true
      void loadGit($).then(() => {
        gitLoading = false
        $.ui.invalidate('ui.render')
        // What is on this PC is drawn first; asking the remote may take a while.
        void fetchGit($)
      })
    }
    const git = gitRows === null ? null : [...gitRows].sort((a, b) => a.path.localeCompare(b.path)).map(shapeRow)
    return (
      <Box flexDirection="column">
        <Client
          key="git"
          module="./files.tsx"
          props={{ mode: 'git', rows: [], git, gitNote, gitNotRepo, gitInfo, gitPushing, gitMessage, gitRemote, gitConfirm: gitArmed?.key ?? null, summary: summaryText, summaryBusy, view: viewDoc?.tab === 'git' ? viewDoc : null, cols: bodyCols(e) }}
          width="100%"
          height={bodyRows(e)}
          autoFocus
        />
      </Box>
    )
  })
}
