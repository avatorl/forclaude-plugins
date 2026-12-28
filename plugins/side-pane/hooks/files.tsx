// Files and Git tabs: the client module that draws a list of files. The Files tab
// (mode 'session') has two views, Changes (the files Claude wrote or edited) and
// Explorer (the session's folder and its subfolders); the Git tab (mode 'git') lists
// what `git status` reports. register.tsx passes the rows and the mode.
import type { ClientModule } from 'claude-code'

import type { GitInfo } from '../types'

type Row = {
  path: string
  name: string
  dir: string
  kind: 'new' | 'edited'
  added: number
  removed: number
}
// One item of the Explorer view: a file or folder of the folder being shown, or the
// first row that opens the session's folder in Total Commander (special).
type Entry = { name: string; isDir: boolean; special?: 'tc' }
// The document shown in place of the list.
type Doc = { name: string; text: string; kind: 'md' | 'diff' | 'text'; ext: string }
// What register.tsx passes. `git` is the list from git status, or null until it has been
// read; `gitNote` says why it is empty when git could not answer.
type Props = {
  mode?: 'session' | 'git'
  rows: Row[]
  explorer?: Entry[]
  explorerDir?: string
  explorerUp?: boolean
  view?: Doc | null
  git?: Row[] | null
  gitNote?: string
  gitNotRepo?: boolean
  // Branch, push and release state; which key waits for its second press; a running push; the last result.
  gitInfo?: GitInfo | null
  gitConfirm?: 'push' | 'release' | null
  gitPushing?: boolean
  gitRemote?: { at: number | null; failed: boolean; busy: boolean }
  gitMessage?: string
  summary?: string
  summaryBusy?: boolean
  cols?: number
}
// What the list remembers: the selected row, the first visible row, the view showing, the
// folder to select after going up, the viewer's first line, and the last click.
type State = {
  sel: number
  top?: number
  summary?: boolean
  sub?: 'changes' | 'explorer'
  want?: string
  vtop?: number
  lastClick?: { i: number; t: number }
}

// The region fills the pane (so a click anywhere in it gives the keys); the
// list scrolls inside it. Each file takes 3 rows (blank, path, name); the
// footer takes the last four rows (a blank spacer, the count, two lines of hints).
const PER = 3
// Two clicks on the same row this close together (in ms) count as a double click.
const DOUBLE_CLICK_MS = 500
// The header's second button, Changes, starts at this column (after "[Explorer] ").
const CHANGES_COL = 11

// File name colors: markdown is light blue, bright blue when selected; any
// other file is the default color, white when selected.
const MD_BLUE = '#b1b9f9'
const MD_BLUE_SELECTED = '#3d8bff'
// Folders in the Explorer: a darker blue, brighter when selected.
const FOLDER = '#4a7fc0'
const FOLDER_SELECTED = '#6cb6ff'
// Markdown files in the Explorer: dark red, brighter red when selected.
const MD_RED = '#a84444'
const MD_RED_SELECTED = '#ff5f5f'
const DARK = '#5c5c5c'
const LIGHT = '#8a8a8a'
const nameColor = (name: string, selected: boolean) =>
  /\.md$/i.test(name) ? (selected ? MD_BLUE_SELECTED : MD_BLUE) : selected ? 'white' : undefined

// One-line fitting: a path keeps its tail ("…/src/hooks"), a name keeps its head.
const clipEnd = (s: string, max: number) =>
  max <= 0 ? '' : s.length <= max ? s : max === 1 ? '…' : s.slice(0, max - 1) + '…'
const clipStart = (s: string, max: number) =>
  max <= 0 ? '' : s.length <= max ? s : max === 1 ? '…' : '…' + s.slice(s.length - (max - 1))
const statsOf = (r: Row) =>
  (r.added > 0 ? `  +${r.added}` : '') + (r.removed > 0 ? ` -${r.removed}` : '')

// ---- Viewer (`v`: a file's content, `d`: a diff) ----
// A small, forgiving Markdown renderer for the pane: headings, bullet and numbered
// lists, quotes, code blocks, rules, tables and inline bold, italic, code and links.
// It turns the text into screen lines (already wrapped to the pane's width) so the
// viewer can scroll by whole lines. It is not a full Markdown engine.
type Span = { t: string; bold?: boolean; italic?: boolean; color?: string; underline?: boolean }
type VLine = Span[]

// Splits one line of text into styled pieces: **bold**, *italic*, `code`, [link](url).
const inlineSpans = (text: string, base: Omit<Span, 't'> = {}): Span[] => {
  const out: Span[] = []
  const re = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\s][^*]*\*|\[[^\]]+\]\([^)]*\))/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ ...base, t: text.slice(last, m.index) })
    const tok = m[0]
    if (tok.startsWith('**') || tok.startsWith('__')) out.push({ ...base, t: tok.slice(2, -2), bold: true })
    else if (tok.startsWith('`')) out.push({ ...base, t: tok.slice(1, -1), color: '#e6b673' })
    else if (tok.startsWith('[')) out.push({ ...base, t: tok.slice(1, tok.indexOf(']')), color: '#6cb6ff', underline: true })
    else out.push({ ...base, t: tok.slice(1, -1), italic: true })
    last = m.index + tok.length
  }
  if (last < text.length) out.push({ ...base, t: text.slice(last) })
  return out
}

// Wraps styled text to `avail` columns, word by word. The first line starts with
// `first`, the following lines with `rest` (so list items hang under their text).
const wrapSpans = (spans: Span[], first: Span, rest: Span, avail: number): VLine[] => {
  const lines: VLine[] = []
  let cur: VLine = [first]
  let len = first.t.length
  const width = Math.max(4, avail)
  const flush = () => {
    lines.push(cur)
    cur = [rest]
    len = rest.t.length
  }
  for (const sp of spans) {
    // Keep the spaces as part of the words, so the styles join up cleanly.
    for (const piece of sp.t.split(/(?<=\s)/)) {
      if (piece === '') continue
      if (len + piece.length > width && cur.length > 1) flush()
      let w = piece
      // A single word wider than the pane is cut into pieces.
      while (len + w.replace(/\s+$/, '').length > width) {
        const room = Math.max(1, width - len)
        cur.push({ ...sp, t: w.slice(0, room) })
        w = w.slice(room)
        flush()
      }
      if (w) {
        cur.push({ ...sp, t: w })
        len += w.length
      }
    }
  }
  if (cur.length > 1 || lines.length === 0) lines.push(cur)
  return lines
}

// A Markdown text as screen lines, one block type at a time.
const renderMarkdown = (text: string, width: number): VLine[] => {
  const out: VLine[] = []
  const src = text.replace(/\r\n?/g, '\n').split('\n')
  const blank = () => { if ((out.at(-1)?.length ?? 0) > 0) out.push([]) }
  let fence = false
  for (let i = 0; i < src.length; i++) {
    const line = src[i] ?? ''
    // Code block: lines are shown as they are, cut at the pane's edge.
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence
      if (fence) blank()
      continue
    }
    if (fence) {
      out.push([{ t: clipEnd('  ' + line.replace(/\t/g, '  '), width), color: '#9cb3a0' }])
      continue
    }
    if (line.trim() === '') { blank(); continue }
    let m: RegExpMatchArray | null
    if ((m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) {
      blank()
      const [, marks = '', title = ''] = m
      const level = marks.length
      const color = level === 1 ? '#ff9e64' : level === 2 ? '#e0af68' : '#7aa2f7'
      const spans = inlineSpans(title, { bold: true, color })
      out.push(...wrapSpans(spans, { t: '' }, { t: '' }, width))
      if (level <= 2) out.push([{ t: '─'.repeat(Math.min(width, Math.max(3, title.length))), color: '#5c5c5c' }])
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blank()
      out.push([{ t: '─'.repeat(width), color: '#5c5c5c' }])
    } else if ((m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/))) {
      const [, space = '', bullet = '', item = ''] = m
      const indent = ' '.repeat(Math.min(8, space.replace(/\t/g, '  ').length))
      const mark = /\d/.test(bullet) ? bullet + ' ' : '• '
      const task = item.match(/^\[( |x|X)\]\s+(.*)$/)
      const body = task ? (task[2] ?? '') : item
      const lead = indent + (task ? (task[1] === ' ' ? '☐ ' : '☑ ') : mark)
      out.push(...wrapSpans(inlineSpans(body), { t: lead, color: '#7aa2f7' }, { t: ' '.repeat(lead.length) }, width))
    } else if ((m = line.match(/^\s*>\s?(.*)$/))) {
      out.push(...wrapSpans(inlineSpans(m[1] ?? '', { italic: true, color: '#9aa5b1' }), { t: '▎ ', color: '#5c5c5c' }, { t: '▎ ', color: '#5c5c5c' }, width))
    } else if (/^\s*\|.*\|\s*$/.test(line)) {
      // Table row: cells joined by a bar; the --- separator row becomes a rule.
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
      if (cells.every(c => /^:?-{2,}:?$/.test(c))) out.push([{ t: '─'.repeat(Math.min(width, 30)), color: '#5c5c5c' }])
      else {
        const head = /^\s*\|.*\|\s*$/.test(src[i + 1] ?? '') && (src[i + 1] ?? '').replace(/[|\s:-]/g, '') === ''
        out.push(...wrapSpans(inlineSpans(cells.join(' │ '), head ? { bold: true } : {}), { t: '' }, { t: '  ' }, width))
      }
    } else {
      // A normal paragraph line.
      out.push(...wrapSpans(inlineSpans(line.trim()), { t: '' }, { t: '' }, width))
    }
  }
  while (out.at(-1)?.length === 0) out.pop()
  return out
}

// A diff, one screen line per diff line, colored by its first character.
const diffLines = (text: string, width: number): VLine[] =>
  text.replace(/\r\n?/g, '\n').split('\n').map(raw => {
    const line = clipEnd(raw.replace(/\t/g, '  '), width)
    if (/^(diff --git|index |new file|deleted file|similarity|rename |--- |\+\+\+ |New file)/.test(raw)) return [{ t: line, color: '#8a8a8a', bold: true }]
    if (raw.startsWith('@@')) return [{ t: line, color: '#56b6c2' }]
    if (raw.startsWith('+')) return [{ t: line, color: '#7ec27e' }]
    if (raw.startsWith('-')) return [{ t: line, color: '#ff6b6b' }]
    return [{ t: line }]
  })

// Words that get a color in a text file: a small shared list, not a full highlighter.
const KEYWORDS = new Set(
  ('function const let var return if else for while do switch case break continue new class interface type enum import export from as default try catch finally throw async await ' +
    'def elif lambda pass with yield None True False self public private protected static void int string bool null true false using namespace fn pub struct impl match ' +
    'select from where join group order by insert update delete create table define measure var return param foreach in not and or').split(' '),
)
// Which comment marker a file type uses: `//`, `#` or `--` (an empty list for none).
const commentMarks = (ext: string): string[] =>
  /^(ts|tsx|js|jsx|mjs|cjs|cs|java|go|rs|c|h|cpp|hpp|kt|swift|php|css|scss|less|jsonc|dax|tmdl)$/.test(ext) ? ['//']
  : /^(py|ps1|psm1|sh|bash|rb|r|yaml|yml|toml|ini|cfg|conf|pq|gitignore)$/.test(ext) ? ['#']
  : /^(sql|lua|hs)$/.test(ext) ? ['--'] : []

// A text file, one screen line per file line, with line numbers and light color:
// comments grey, strings green, numbers orange, keywords blue. Long lines are cut.
const codeLines = (text: string, ext: string, width: number): VLine[] => {
  const src = text.replace(/\r\n?/g, '\n').split('\n')
  const gutter = String(src.length).length
  const marks = commentMarks(ext)
  const room = Math.max(8, width - gutter - 3)
  const re = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\b\d[\d.]*\b)|(\b[A-Za-z_]+\b)/g
  return src.map((raw, i) => {
    const line = clipEnd(raw.replace(/\t/g, '  '), room)
    const out: VLine = [{ t: `${String(i + 1).padStart(gutter)} │ `, color: '#5c5c5c' }]
    // A comment runs from its marker to the end of the line.
    let code = line
    let comment = ''
    for (const m of marks) {
      const at = line.indexOf(m)
      if (at >= 0 && (comment === '' || at < line.length - comment.length)) {
        code = line.slice(0, at)
        comment = line.slice(at)
      }
    }
    let last = 0
    for (let m = re.exec(code); m; m = re.exec(code)) {
      if (m.index > last) out.push({ t: code.slice(last, m.index) })
      const color = m[1] ? '#98c379' : m[2] ? '#d19a66' : KEYWORDS.has(m[3] ?? '') ? '#7aa2f7' : undefined
      out.push({ t: m[0], color })
      last = m.index + m[0].length
    }
    if (last < code.length) out.push({ t: code.slice(last) })
    if (comment) out.push({ t: comment, color: '#6a737d' })
    return out
  })
}

// The viewer's screen lines. The last document is remembered, because the pane is drawn
// again for every key press and a long file takes a while to format.
let formatted: { text: string; kind: Doc['kind']; ext: string; width: number; lines: VLine[] } | null = null
const docLines = ({ text, kind, ext }: Doc, width: number): VLine[] => {
  if (!formatted || formatted.text !== text || formatted.kind !== kind || formatted.ext !== ext || formatted.width !== width) {
    const lines = kind === 'md' ? renderMarkdown(text, width) : kind === 'diff' ? diffLines(text, width) : codeLines(text, ext, width)
    formatted = { text, kind, ext, width, lines }
  }
  return formatted.lines
}

// Surface module: draws the list (or the viewer or summary in its place). Up/Down
// move; the other keys ask the hooks module (via post) to act on the selected row.
const Files: ClientModule<Props, State> = (props, surface) => {
  const { Box, Text } = surface.elements
  // Which list this tab draws: the files Claude changed with its own tools
  // (session), or what git reports as changed (git).
  const mode = props.mode ?? 'session'
  const rows = mode === 'git' ? (props.git ?? []) : props.rows
  // The Files tab's two views (buttons in a header row): Changes or Explorer.
  // Explorer is the default view; Changes is the other.
  const explorer = mode === 'session' && surface.state?.sub !== 'changes'
  const entries = explorer ? (props.explorer ?? []) : []
  // Number of items in the list now showing, and how many screen rows each takes.
  const n = explorer ? entries.length : rows.length
  const per = explorer ? 1 : PER
  // The Git tab starts with where the work stands: committed, pushed, released, and
  // the key to press next. null outside a repository or before git has been read.
  const info = mode === 'git' && !props.gitNotRepo && !props.gitNote && props.git != null ? (props.gitInfo ?? null) : null
  const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`
  const dirty = rows.length
  const hasCommits = !!info && info.commits.length > 0
  const unsure = !!info && info.hasRemote && !!props.gitRemote?.failed
  const canPush = hasCommits && !!info!.branch && info!.hasRemote && (info!.ahead > 0 || !info!.upstream)
  // Only a project that was released before. A first release is decided outside this pane,
  // so that a key press never releases something that was not meant to have releases.
  const canRelease = hasCommits && dirty === 0 && !unsure && info!.behind === 0 && !!info!.tag && info!.sinceTag > 0
  const status: { text: string; color: string; bold?: boolean }[] = []
  if (info) {
    status.push(
      dirty > 0
        ? { text: `● Committed: ${plural(dirty, 'file')} not yet`, color: 'yellow' }
        : hasCommits ? { text: '✔ Committed: everything', color: 'green' } : { text: '– No commits yet', color: DARK },
    )
    const behind = info.behind > 0 ? ` · ${info.behind} behind` : ''
    status.push(
      !info.hasRemote
        ? { text: '– Pushed: no remote to push to', color: DARK }
        : !info.upstream
          ? { text: '↑ Pushed: this branch never was', color: 'yellow' }
          : info.ahead > 0
            ? { text: `↑ Pushed: ${plural(info.ahead, 'commit')} not yet${behind}`, color: 'yellow' }
            : info.behind > 0
              ? { text: `↓ Pushed: yes, but ${info.behind} behind`, color: 'red' }
              : unsure
                ? { text: '? Pushed: was, when last checked', color: 'yellow' }
                : { text: `✔ Pushed: to ${info.upstream}`, color: 'green' },
    )
    status.push(
      unsure
        ? { text: '? Released: unknown', color: 'yellow' }
        : !info.tag
          ? { text: '– Released: no releases here', color: DARK }
          : info.sinceTag > 0
            ? { text: `● Released: ${plural(info.sinceTag, 'commit')} since ${info.tag}`, color: 'yellow' }
            : { text: `✔ Released: ${info.tag}${dirty > 0 ? ' (before these changes)' : ''}`, color: 'green' },
    )
    const next = dirty > 0 ? 'c to commit' : canPush ? 'p to push' : info.behind > 0 ? 'pull first (ask Claude)' : unsure ? 'r to check the remote again' : canRelease ? 'z to release' : 'nothing to do'
    status.push({ text: `Next: ${next}`, color: 'white', bold: true })
    const at = props.gitRemote?.at ? new Date(props.gitRemote.at).toTimeString().slice(0, 5) : ''
    status.push({
      text: !info.hasRemote ? `Branch ${info.branch}` : props.gitRemote?.busy ? 'Checking the remote…' : unsure ? `Could not reach the remote${at ? ` since ${at}` : ''}` : at ? `Remote checked at ${at}` : 'Remote not checked yet',
      color: DARK,
    })
  }
  // The question before a push or release, or what happened last, broken into lines
  // here so that the list's place on screen stays known.
  const notice = !info ? '' : props.gitPushing ? 'Pushing…'
    : props.gitConfirm === 'push' ? `Press p again to push ${info.upstream ? `${plural(info.ahead, 'commit')} to ${info.upstream}` : `${info.branch} to origin`}`
    : props.gitConfirm === 'release' ? 'Press z again to have an agent release a new version'
    : (props.gitMessage ?? '')
  const noticeWidth = Math.max(8, Math.min(surface.columns || 40, props.cols ?? 40) - 1)
  const noticeLines: string[] = []
  for (const word of notice.split(' ').filter(Boolean)) {
    const last = noticeLines.length - 1
    if (last >= 0 && noticeLines[last]!.length + 1 + word.length <= noticeWidth) noticeLines[last] += ` ${word}`
    else noticeLines.push(word)
  }
  // Rows above the list: the Files tab's two buttons, or the Git tab's status block.
  const HEADER = mode === 'session' ? 1 : info && !surface.state?.summary && !props.view ? status.length + noticeLines.length + 1 : 0
  // The name of the folder being shown: the last part of its path.
  const hereName = (props.explorerDir ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
  // Keeps the other parts of the state when one part changes.
  const put = (o: Partial<State>) =>
    surface.setState({ sel: 0, top: 0, summary: surface.state?.summary, sub: surface.state?.sub, ...o })
  // The summary view (Git only) replaces the list with a short written summary.
  const showSummary = mode === 'git' && surface.state?.summary === true
  // Usable columns: the narrower of the region and the pane body (hooks pass it
  // as props.cols, which also covers the first frame), less 1 spare column so a
  // full line never reaches the edge and wraps.
  const known = [surface.columns, props.cols].filter((n): n is number => typeof n === 'number' && n > 0)
  const width = known.length > 0 ? Math.max(8, Math.min(...known) - 1) : 40
  // A negative saved selection means "the default": in the Explorer, inside a
  // subfolder, the ".." row (so Enter goes straight back up); otherwise the first row.
  const saved = surface.state?.sel ?? -1
  // After going up a folder, the selection is the folder just left (`want`).
  const left = saved < 0 && explorer && surface.state?.want ? entries.findIndex(en => en.name === surface.state?.want) : -1
  const sel =
    left >= 0
      ? left
      : saved < 0
        ? explorer && props.explorerUp ? Math.min(1, Math.max(0, n - 1)) : 0
        : Math.min(saved, Math.max(0, n - 1))
  // Viewer: when the hooks module sends a document, it replaces the list.
  const viewing = !!props.view
  const vlines = props.view ? docLines(props.view, width) : []
  const vrows = surface.rows > 0 ? Math.max(1, surface.rows - 4 - HEADER) : Math.max(1, vlines.length)
  const vmax = Math.max(0, vlines.length - vrows)
  const vtop = Math.min(surface.state?.vtop ?? 0, vmax)
  // Moves the viewer to a line; the list's own place (selection, top) is kept for when it closes.
  const setVtop = (vtop: number) =>
    surface.setState({ sel: saved, top, summary: surface.state?.summary, sub: surface.state?.sub, want: surface.state?.want, vtop })
  const vscroll = (to: number) => setVtop(Math.max(0, Math.min(vmax, to)))
  const visible = surface.rows > 0 ? Math.max(1, Math.floor((surface.rows - 4 - HEADER) / per)) : n
  const maxTop = Math.max(0, n - visible)
  let top = Math.min(surface.state?.top ?? 0, maxTop)
  if (sel < top) top = sel
  if (sel >= top + visible) top = sel - visible + 1
  const move = (target: number) => {
    const s = Math.max(0, Math.min(n - 1, target))
    let t = top
    if (s < t) t = s
    if (s >= t + visible) t = s - visible + 1
    put({ sel: s, top: t })
  }

  // Enter, or a double click, on an Explorer row: the top row opens the session
  // folder in Total Commander, ".." goes up, a folder is entered, a file is opened.
  const activate = (index: number) => {
    const entry = entries[index]
    if (entry?.special === 'tc') {
      surface.post({ openCurrent: true })
    } else if (entry?.name === '..' && entry.isDir) {
      put({ sel: -1, top: 0, want: hereName })
      surface.post({ cdUp: true })
    } else if (entry?.isDir) {
      put({ sel: -1, top: 0 })
      surface.post({ cd: entry.name })
    } else if (entry) surface.post({ openEntry: entry.name })
  }

  surface.onKey(k => {
    // Viewer keys: scroll, or close with v (or d in a diff), q (Esc is taken by Claude Code), Enter, Backspace or ←.
    if (viewing) {
      // Key names differ between terminals (pageup, PageUp, pgdn, next...), so the
      // name is lower-cased and stripped of anything but letters before comparing.
      const kn = k.key === ' ' ? 'space' : String(k.key).toLowerCase().replace(/[^a-z]/g, '')
      if (kn === 'up') return vscroll(vtop - 1)
      if (kn === 'down') return vscroll(vtop + 1)
      if (['pageup', 'pgup', 'prior'].includes(kn)) return vscroll(vtop - vrows)
      if (['pagedown', 'pgdn', 'pgdown', 'next', 'space'].includes(kn)) return vscroll(vtop + vrows)
      if (kn === 'home') return vscroll(0)
      if (kn === 'end') return vscroll(vmax)
      if (['escape', 'esc', 'v', 'q', 'return', 'backspace', 'left'].includes(k.key) || (k.key === 'd' && props.view?.kind === 'diff')) {
        setVtop(0)
        return surface.post({ viewClose: true })
      }
      return
    }
    // `v` shows a file's content in place of the list (Markdown formatted, other text
    // with line numbers); `d` shows a Changes or Git row's diff; `@` copies `@path` for
    // the prompt. The hooks module checks the name or path before acting on it.
    if (!showSummary && (k.key === 'v' || k.key === 'd' || k.key === '@')) {
      const entry = explorer ? entries[sel] : undefined
      const row = explorer ? undefined : rows[sel]
      const isFile = !!entry && !entry.special && entry.name !== '..' && !entry.isDir
      const ref = !!entry && !entry.special && entry.name !== '..'
      setVtop(0)
      if (k.key === 'v' && isFile) return surface.post({ view: entry!.name })
      if (k.key === 'v' && row) return surface.post({ viewPath: row.path })
      if (k.key === 'd' && row) return surface.post({ diffPath: row.path })
      if (k.key === '@' && ref) return surface.post({ refEntry: entry!.name })
      if (k.key === '@' && row) return surface.post({ refPath: row.path })
      return
    }
    // `s`: show or hide the haiku summary of the uncommitted changes.
    if (k.key === 's' && mode === 'git' && !props.gitNotRepo) {
      if (showSummary) return put({ sel, top, summary: false })
      put({ sel, top, summary: true })
      return surface.post({ summary: true })
    }
    // In the summary view `r` asks for a new summary; nothing else applies.
    if (showSummary) return k.key === 'r' ? surface.post({ summary: true }) : undefined
    // `r`: read git again (the Git tab is otherwise read when it first opens).
    if (k.key === 'r' && mode === 'git') return surface.post({ git: true })
    // `c`: ask the hooks module to start the commit helper (only with changes listed).
    if (k.key === 'c' && mode === 'git' && rows.length > 0) return surface.post({ commit: true })
    // `p`: push; `z`: new release. Each only when it applies.
    if (k.key === 'p' && canPush) return surface.post({ push: true })
    if (k.key === 'z' && canRelease) return surface.post({ release: true })
    // `i`: create a repository, offered only when git said there is none here.
    if (k.key === 'i' && mode === 'git' && props.gitNotRepo) return surface.post({ gitInit: true })
    // Files tab: left and right switch between Changes and Explorer.
    if (mode === 'session' && k.key === 'left') return put({ sel: -1, top: 0, sub: 'explorer' })
    if (mode === 'session' && k.key === 'right') return put({ sel: 0, top: 0, sub: 'changes' })
    // Explorer: Backspace goes up a folder; `o` opens the selected folder in Total Commander.
    if (explorer && k.key === 'backspace' && props.explorerUp) {
      put({ sel: -1, top: 0, want: hereName })
      return surface.post({ cdUp: true })
    }
    if (explorer && k.key === 'o') {
      const entry = entries[sel]
      if (entry?.special === 'tc') return surface.post({ openCurrent: true })
      return entry && entry.name !== '..' ? surface.post({ openEntry: entry.name, focus: true }) : undefined
    }
    // `o` in the Changes and Git lists: show the selected file in Total Commander.
    if (!explorer && k.key === 'o') {
      const row = rows[sel]
      return row ? surface.post({ focusPath: row.path }) : undefined
    }
    if (n === 0) return
    if (k.key === 'up') move(sel - 1)
    else if (k.key === 'down') move(sel + 1)
    else if (k.key === 'pageup') move(sel - visible)
    else if (k.key === 'pagedown') move(sel + visible)
    else if (k.key === 'home') move(0)
    else if (k.key === 'end') move(n - 1)
    else if (k.key === 'return') {
      if (explorer) {
        activate(sel)
      } else {
        const row = rows[sel]
        if (row) surface.post({ open: row.path })
      }
    }
  })

  // Mouse. Under the header (Files tab only), the list starts; the footer is at the bottom.
  surface.onPointer(p => {
    if (p.type !== 'down') return
    // Viewer: the pane passes no mouse wheel events, so a click scrolls: in the upper
    // half of the text one page up, in the lower half one page down.
    if (viewing) return vscroll(vtop + (p.y - HEADER < vrows / 2 ? -vrows : vrows))
    // The header row holds the two view names.
    if (mode === 'session' && p.y < HEADER) return put(p.x < CHANGES_COL ? { sel: -1, top: 0, sub: 'explorer' } : { sel: 0, top: 0, sub: 'changes' })
    if (p.y < HEADER) return
    const y = p.y - HEADER
    const i = top + Math.floor(y / per)
    if (y >= 0 && y < visible * per && i < n) {
      // The pointer events carry no click count, so a double click is two clicks on
      // the same Explorer row within DOUBLE_CLICK_MS.
      const now = Date.now()
      const last = surface.state?.lastClick
      if (explorer && last && last.i === i && now - last.t < DOUBLE_CLICK_MS) return activate(i)
      surface.setState({ sel: i, top, summary: surface.state?.summary, sub: surface.state?.sub, lastClick: { i, t: now } })
    }
  })

  // Footer, four rows: a blank spacer, the count (or why the list is empty), and
  // the key hints split over two rows so each fits the pane's width.
  const TOOLS = '(Write, Edit, NotebookEdit)'
  const what = mode === 'git' ? '(git status)' : TOOLS
  const empty = mode === 'git' ? (props.git == null ? 'Loading git status…' : props.gitNote || 'No uncommitted changes') : 'No changed files yet'
  let hint1 = ''
  let hint2 = ''
  if (viewing) {
    hint1 = '↑/↓ line · Space or click = page'
    hint2 = 'v or q back to the list'
  } else if (mode === 'session') {
    const onFile = !explorer || (!!entries[sel] && !entries[sel]?.isDir && !entries[sel]?.special && entries[sel]?.name !== '..')
    hint1 = explorer ? '↑/↓ select · Enter open · Backspace up' : n > 0 ? '↑/↓ select · Enter open · v view · d diff' : TOOLS
    hint2 = explorer ? (onFile ? '←/→ view · v view · @ path · o TC' : '←/→ view · o Total Commander') : n > 0 ? '←/→ Explorer / Changes · @ path · o TC' : '←/→ Explorer / Changes'
  } else if (showSummary) {
    hint1 = 's list · r redo'
    hint2 = ''
  } else if (props.gitNotRepo) {
    hint1 = 'i git init'
    hint2 = 'r refresh'
  } else if (rows.length > 0) {
    hint1 = '↑/↓ select · Enter open · v view · d diff'
    hint2 = `c commit · ${canPush ? 'p push · ' : ''}s summary · r · @ path`
  } else {
    hint1 = canPush ? 'p push · r refresh' : canRelease ? 'z release · r refresh' : 'r refresh'
    hint2 = ''
  }
  const footer = (
    <Box flexDirection="column">
      <Text> </Text>
      {showSummary ? (
        <Text color={DARK}>{clipEnd('Summary of uncommitted changes (haiku)', width)}</Text>
      ) : viewing ? (
        <Text color={DARK}>{clipStart(`${props.view!.name} · line ${Math.min(vtop + 1, Math.max(1, vlines.length))}-${Math.min(vtop + vrows, vlines.length)} of ${vlines.length}`, width)}</Text>
      ) : explorer ? (
        <Text color={DARK}>{clipStart(`${entries.filter(en => !en.special && en.name !== '..').length} items · ${props.explorerDir ?? ''}`, width)}</Text>
      ) : rows.length > 0 ? (
        <Text>
          <Text color={LIGHT}>{`${rows.length} `}</Text>
          <Text color={DARK}>{clipEnd(`changed ${what}`, Math.max(0, width - `${rows.length} `.length))}</Text>
        </Text>
      ) : (
        <Text color={DARK}>{clipEnd(info ? 'Newest commits: ↑ not pushed, ✔ pushed' : empty, width)}</Text>
      )}
      <Text color={DARK}>{clipEnd(hint1, width)}</Text>
      <Text color={DARK}>{clipEnd(hint2, width)}</Text>
    </Box>
  )

  // The status block at the top of the Git tab.
  const statusBlock = () =>
    HEADER > 0 && mode === 'git' ? (
      <Box flexDirection="column">
        {status.map((line, i) => (
          <Text key={String(i)} color={line.color} bold={line.bold}>{clipEnd(line.text, width)}</Text>
        ))}
        {noticeLines.map((line, i) => (
          <Text key={`n${i}`} bold color="#ffd43b">{line}</Text>
        ))}
        <Text> </Text>
      </Box>
    ) : null

  // With nothing to commit, the newest commits fill the list's place.
  const history = () => {
    if (!info || dirty > 0) return null
    const room = surface.rows > 0 ? Math.max(1, Math.floor((surface.rows - 4 - HEADER) / 2)) : 5
    return info.commits.slice(0, room).map(commit => (
      <Box key={commit.hash} flexDirection="column">
        <Box flexDirection="row">
          <Text color={commit.unpushed ? 'yellow' : 'green'}>{commit.unpushed ? '↑ ' : '✔ '}</Text>
          <Text>{clipEnd(commit.subject, width - 2)}</Text>
        </Box>
        <Text color={DARK}>{clipEnd(`  ${commit.hash} · ${commit.when}`, width)}</Text>
      </Box>
    ))
  }

  // Files tab header: the two views as buttons, the one showing in brackets. A
  // click on the left half picks Explorer, on the right half Changes.
  const header =
    mode === 'session' ? (
      <Text>
        <Text bold={explorer} color={explorer ? 'white' : DARK}>{explorer ? '[Explorer]' : ' Explorer '}</Text>
        <Text> </Text>
        <Text bold={!explorer} color={!explorer ? 'white' : DARK}>{!explorer ? '[Changes]' : ' Changes '}</Text>
      </Text>
    ) : null

  return (
    <Box flexDirection="column" height="100%">
      {header}
      {statusBlock()}
      <Box flexDirection="column" flexGrow={1}>
        {showSummary ? (
          <Box flexDirection="column">
            <Text> </Text>
            <Text wrap="wrap">{props.summaryBusy ? 'Summarising the changes…' : props.summary || 'No summary yet. Press r to try again.'}</Text>
          </Box>
        ) : null}
        {showSummary || viewing ? null : history()}
        {viewing
          ? vlines.slice(vtop, vtop + vrows).map((ln, k) => (
              <Box key={String(k)} flexDirection="row">
                {ln.length === 0 ? <Text> </Text> : ln.map((sp, j) => (
                  <Text key={String(j)} bold={sp.bold} italic={sp.italic} underline={sp.underline} color={sp.color}>{sp.t}</Text>
                ))}
              </Box>
            ))
          : null}
        {viewing ? null : explorer
          ? entries.length === 0
            ? <Text color={DARK}>This folder is empty.</Text>
            : entries.slice(top, top + visible).map((en, k) => {
                const i = top + k
                // Folders are blue with a trailing slash; markdown files are red.
                const color = en.special ? '#ffd43b' : en.isDir ? (i === sel ? FOLDER_SELECTED : FOLDER) : /\.md$/i.test(en.name) ? (i === sel ? MD_RED_SELECTED : MD_RED) : nameColor(en.name, i === sel)
                return (
                  <Box key={en.name} flexDirection="row">
                    <Text bold={i === sel}>{i === sel ? '> ' : '  '}</Text>
                    <Text bold={i === sel} color={color}>{clipEnd(en.special ? `▶ ${en.name}` : en.isDir ? `${en.name}/` : en.name, width - 2)}</Text>
                  </Box>
                )
              })
          : null}
        {showSummary || explorer || viewing ? [] : rows.slice(top, top + visible).map((r, k) => {
          const i = top + k
          return (
            <Box key={r.path} flexDirection="column">
              <Text> </Text>
              <Text color={DARK} wrap="truncate-end">{`    ${clipStart(r.dir || '.', width - 4)}`}</Text>
              <Box flexDirection="row">
                <Text bold={i === sel}>{i === sel ? '> ' : '  '}</Text>
                <Text color={r.kind === 'new' ? 'green' : 'yellow'} bold>
                  {r.kind === 'new' ? '+ ' : '~ '}
                </Text>
                <Text bold={i === sel} color={nameColor(r.name, i === sel)}>
                  {clipEnd(r.name, width - 4 - statsOf(r).length)}
                </Text>
                {r.added > 0 ? <Text color="green">{`  +${r.added}`}</Text> : null}
                {r.removed > 0 ? <Text color="red">{` -${r.removed}`}</Text> : null}
              </Box>
            </Box>
          )
        })}
      </Box>
      {footer}
    </Box>
  )
}

export default Files
