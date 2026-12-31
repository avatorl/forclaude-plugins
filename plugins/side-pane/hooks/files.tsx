// Files and Git tabs: the client module that draws a list of files. The Files tab
// (mode 'session') has two views: Explorer (the session's folder and its subfolders)
// and Session (the folders Claude works in, and the files the session keeps). The Git
// tab (mode 'git') lists what `git status` reports. register.tsx passes the rows and the mode. The module
// also draws a file or report being viewed, the list of keys (`?`), and the text of
// the Explorer's filter (`/`) and search (`f`) as it is typed.
import type { ClientModule } from 'claude-code'

import type { GitAct, GitInfo, GitMenu } from '../types'

type Row = {
  path: string
  name: string
  dir: string
  kind: 'new' | 'edited'
  added: number
  removed: number
}
// One item of the Explorer view: a file or folder of the folder being shown, or the
// first row that opens the session's folder in Total Commander (special). isLink marks
// a junction or symbolic link (isDir then says what it leads to; isBroken: nowhere).
// `path` is set for a file that a search (`f`) found: its path from the session's folder.
type Entry = { name: string; isDir: boolean; special?: 'tc'; isLink?: boolean; isBroken?: boolean; path?: string }
// One row of the Session view: the full path of a folder or a file, and in words what it is.
type Place = { path: string; note: string; isFile?: boolean }
// The two views of the Files tab, in the order of their buttons.
type View = 'explorer' | 'session'
const VIEWS: { id: View; label: string }[] = [
  { id: 'explorer', label: 'Explorer' },
  { id: 'session', label: 'Session' },
]
// The document shown in place of the list (isCheck: the reviewer agent's report).
type Doc = { name: string; text: string; kind: 'md' | 'diff' | 'text'; ext: string; isCheck?: boolean }
// What register.tsx passes. `git` is the list from git status, or null until it has been
// read; `gitNote` says why it is empty when git could not answer.
type Props = {
  mode?: 'session' | 'git'
  explorer?: Entry[]
  explorerDir?: string
  explorerUp?: boolean
  // How many items the folder has (the list shows at most the first 500), how many `h`
  // left out, and whether `h` is on.
  explorerTotal?: number
  explorerHidden?: number
  explorerHide?: boolean
  // The filter (`/`) the folder's list is narrowed by ('' for none), and how many items
  // the folder has before it. The search (`f`) being shown: its text, or null when no
  // search is showing; explorerPartial says that not every file could be searched.
  // explorerNote says why the list is empty.
  explorerFilter?: string
  explorerAll?: number
  explorerFind?: string | null
  explorerPartial?: boolean
  explorerNote?: string
  // The Session view's folders, the main one first, and then its files.
  places?: Place[]
  // Files tab only: the rows the mouse wheel and the page keys asked to scroll, added
  // up by the hooks module. The list moves by how much this number changed.
  wheel?: number
  view?: Doc | null
  git?: Row[] | null
  // How many files git reports: with very many, `git` holds only the first ones. While a
  // document is shown (`view`), `git` and `explorer` are empty, to leave room for it.
  gitTotal?: number
  gitNote?: string
  gitNotRepo?: boolean
  // Where the repository stands; why each action key cannot be used now ('' when it can);
  // the question that waits for a second press; what is running; the last result; and the
  // choices that `b` opened.
  gitInfo?: GitInfo | null
  gitBlocks?: Record<GitAct, string>
  gitConfirm?: string
  gitDoing?: string[]
  gitRemote?: { at: number | null; failed: boolean; busy: boolean }
  gitMessage?: string
  gitMenu?: GitMenu | null
  cols?: number
}
// What the list remembers: the selected row, the first visible row, the selected choice of
// the `b` list, the view showing, the folder to select after going up, the viewer's first
// line, the last click, the name of the selected Explorer row (so the selection stays on
// the same file when the folder's content changes), whether the list of keys (`?`) is
// showing, the line a viewed file stood at when that list opened over it, and what is
// being typed now: a filter (`/`) or a search (`f`), with its text so far.
type State = {
  sel: number
  top?: number
  menuSel?: number
  sub?: View
  want?: string
  vtop?: number
  lastClick?: { i: number; t: number }
  selName?: string
  help?: boolean
  back?: number
  typing?: 'filter' | 'find'
  text?: string
}

// The region fills the pane (so a click anywhere in it gives the keys); the
// list scrolls inside it. Each file takes 3 rows (blank, path, name); the
// footer takes the last rows (a blank spacer, the count, and the lines of hints).
const PER = 3
// The Git tab's action keys, in the order of the work, each with the one thing it does.
const ACTIONS: { key: string; act: GitAct; label: string }[] = [
  { key: 's', act: 'check', label: 's check' },
  { key: 'c', act: 'commit', label: 'c commit' },
  { key: 'p', act: 'push', label: 'p push' },
  { key: 'z', act: 'release', label: 'z release' },
  { key: 'u', act: 'undo', label: 'u undo commit' },
  { key: 'b', act: 'branch', label: 'b branch' },
]
// Two clicks on the same row this close together (in ms) count as a double click.
const DOUBLE_CLICK_MS = 500
// Most screen rows drawn while the pane has not said how tall it is: a drawing that is too
// large is refused as a whole, and the tab is then blank.
const UNSIZED_ROWS = 200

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
// A file name that is too long is cut in the middle, so that its ending (the
// extension and the 3 characters before it) stays readable: "a-very-long-na…ort.tsx".
// A name with no short extension, or with too little room, is cut at the end.
const clipName = (s: string, max: number) => {
  if (s.length <= max) return s
  const dot = s.lastIndexOf('.')
  const ext = dot > 0 ? s.length - dot : 0
  const tail = ext > 0 && ext <= 8 ? ext + 3 : 0
  if (tail === 0 || max < tail + 4) return clipEnd(s, max)
  return `${s.slice(0, max - tail - 1)}…${s.slice(s.length - tail)}`
}

// The keys of the Git tab, shown by `?` in the viewer (written as Markdown).
const HELP_GIT: Doc = {
  name: 'Keys of the Git tab',
  kind: 'md',
  ext: 'md',
  text: [
    '# Keys of the Git tab',
    '',
    '## Your work',
    '- **s** check: an agent explains the changes and looks for problems',
    '- **c** commit: an agent commits the changes',
    '- **p** push: send the commits to the remote',
    '- **z** release: an agent releases a new version',
    '- **u** undo commit: take back the last commit; your files stay as they are',
    '- **b** branch: start a branch, or keep or set aside the one you are on',
    '- **r**: read git again and ask the remote',
    '- **i**: create a repository (only where there is none)',
    '',
    'The bottom of the tab lists the keys that work now. **p**, **z**, **u** and a merge ask for a second press.',
    '',
    '## The changed files',
    '- **↑ ↓**: select a file',
    '- **Enter**: open the file',
    '- **v**: view the file here',
    '- **d**: show what changed since the last commit',
    '- **@**: copy `@path` to the clipboard, to paste into the prompt',
    '- **o**: show the file in Total Commander',
    '',
    '## The choices of b',
    '- **↑ ↓**: select · **Enter**: choose · **q**: back',
    '',
    '## When a file or a report is shown',
    '- **↑ ↓**: one line',
    '- **Space** or a click: one page',
    '- **Home**, **End**: the start, the end',
    '- **q**: back to the list',
    '',
    '**?** shows this list. **Esc** gives the keyboard back to the prompt.',
  ].join('\n'),
}

// The keys of the Files tab, shown by `?` in the viewer (written as Markdown).
const HELP_FILES: Doc = {
  name: 'Keys of the Files tab',
  kind: 'md',
  ext: 'md',
  text: [
    '# Keys of the Files tab',
    '',
    '## Explorer',
    '- **↑ ↓** select a row (the mouse wheel and the page keys scroll)',
    '- **Enter** or a double click: go into the folder, or open the file',
    '- **Backspace**: go up one folder',
    '- **v**: view the file here',
    '- **@**: put `@path` into the prompt box at the cursor',
    '- **o**: show the folder or file in Total Commander',
    '- **/**: narrow the folder to the names that contain what you type; Enter keeps the short list, Backspace then shows everything again',
    '- **f**: find a file anywhere in the session folder by part of its name or path; Enter keeps the list, and Enter on a file goes to its folder',
    '- **r**: read the folder again (it is also read every 5 seconds)',
    '- **h**: show, or hide again, what git ignores and names that start with a dot (hidden at the start)',
    '- **← →**: switch between Explorer and Session',
    '',
    'A row that ends in → is a junction or a link: what it shows lies elsewhere on the disk.',
    '',
    '## Session',
    'The folders Claude works in (the main one, the current one if it differs, and the added ones), and the files the session keeps.',
    '- **Enter** or a double click: browse the folder in the Explorer, or open the file',
    '- **o**: show the folder or file in Total Commander',
    '- **@**: put `@path` into the prompt box at the cursor',
    '',
    '## When a file is shown',
    '- **↑ ↓**: one line',
    '- **Space**, a click or the mouse wheel: one page',
    '- **Home**, **End**: the start, the end',
    '- **q**: back to the list',
    '',
    '**?** shows this list. **Esc** gives the keyboard back to the prompt.',
  ].join('\n'),
}

// The `wheel` number (see Props) as last seen, so that only a change moves the list.
// null until the first drawing: what was scrolled before the tab opened is not applied.
let wheelSeen: number | null = null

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

// Breaks a text into lines of at most `width` columns, between words. `gap` is what
// stands between two pieces: a space for text, " · " for key hints (never cut apart). A
// piece longer than a line, such as a branch name, goes on in the next line.
const wrapWords = (text: string, width: number, gap = ' '): string[] => {
  const out: string[] = []
  for (const word of text.split(gap).filter(Boolean)) {
    const last = out.length - 1
    if (last >= 0 && out[last]!.length + gap.length + word.length <= width) out[last] += gap + word
    else for (let i = 0; i < word.length; i += width) out.push(word.slice(i, i + width))
  }
  return out
}

// Breaks a folder's path into lines of at most `width` columns, after a slash where
// that is possible. Nothing is left out: a name longer than a line goes on in the next.
const wrapPath = (path: string, width: number): string[] => {
  const out: string[] = []
  for (const part of path.split(/(?<=[\\/])/)) {
    const last = out.length - 1
    if (last >= 0 && out[last]!.length + part.length <= width) out[last] += part
    else for (let i = 0; i < part.length; i += width) out.push(part.slice(i, i + width))
  }
  return out
}

// Surface module: draws the list (or the viewer or the `b` choices in its place). Up/Down
// move; the other keys ask the hooks module (via post) to act on the selected row.
const Files: ClientModule<Props, State> = (props, surface) => {
  const { Box, Text } = surface.elements
  // Which tab this is: Files (session), or Git (git), whose rows are the files git
  // reports as changed.
  const mode = props.mode ?? 'session'
  const rows = mode === 'git' ? (props.git ?? []) : []
  // The Files tab's view (buttons in a header row); Explorer is the default. The Git
  // tab has none.
  const view: View | undefined = mode === 'session' ? (surface.state?.sub ?? 'explorer') : undefined
  const explorer = view === 'explorer'
  const inSession = view === 'session'
  const places = inSession ? (props.places ?? []) : []
  const entries = explorer ? (props.explorer ?? []) : []
  // A filter (`/`) narrows the Explorer's folder; a search (`f`) lists matching files of
  // the whole session folder. `typing` says which of the two is being typed now. Once
  // Enter ends the typing, what the hooks module applied (the props) is what counts.
  const typing = explorer ? surface.state?.typing : undefined
  const finding = explorer && typeof props.explorerFind === 'string'
  const filtered = explorer && !finding && (props.explorerFilter ?? '') !== ''
  const query: 'filter' | 'find' | undefined = typing ?? (finding ? 'find' : filtered ? 'filter' : undefined)
  const queryText = typing ? (surface.state?.text ?? '') : finding ? (props.explorerFind ?? '') : (props.explorerFilter ?? '')
  // Number of items in the list now showing, and how many screen rows each takes.
  const n = explorer ? entries.length : inSession ? places.length : rows.length
  const per = explorer ? 1 : PER
  // Usable columns: the narrower of the region and the pane body (hooks pass it
  // as props.cols, which also covers the first frame), less 1 spare column so a
  // full line never reaches the edge and wraps.
  const known = [surface.columns, props.cols].filter((n): n is number => typeof n === 'number' && n > 0)
  const width = known.length > 0 ? Math.max(8, Math.min(...known) - 1) : 40
  // The list of keys (`?`) is shown by the viewer, like a file, over whatever was showing.
  const help = surface.state?.help === true
  // Viewer: a document replaces the list. It is the list of keys, or what the hooks module sent.
  const doc: Doc | null = help ? (mode === 'git' ? HELP_GIT : HELP_FILES) : (props.view ?? null)
  const viewing = !!doc
  // The Git tab starts with where the work stands: the branch, what is committed, pushed
  // and released, and the key to press next. null outside a repository or before git has
  // been read. Every line has a symbol and words, so nothing depends on color alone.
  const info = mode === 'git' && !props.gitNotRepo && !props.gitNote && props.git != null ? (props.gitInfo ?? null) : null
  const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`
  // Every changed file counts, also those a very long list leaves out.
  const dirty = Math.max(rows.length, props.gitTotal ?? 0)
  const hasCommits = !!info && info.commits.length > 0
  const unsure = !!info && info.hasRemote && !!props.gitRemote?.failed
  // A key can be used when the hooks module gives no reason against it.
  const can = (act: GitAct) => !!info && props.gitBlocks?.[act] === ''
  const menu = info && !viewing ? (props.gitMenu ?? null) : null
  const menuSel = Math.min(surface.state?.menuSel ?? 0, Math.max(0, (menu?.items.length ?? 0) - 1))
  const status: { text: string; color?: string; bold?: boolean }[] = []
  // Adds a line, broken into several when the pane is narrow.
  const say = (text: string, color?: string, bold?: boolean) => {
    for (const line of wrapWords(text, width)) status.push({ text: line, color, bold })
  }
  if (info) {
    // A side branch: any branch other than the main one.
    const isSide = !!info.branch && !!info.mainBranch && !info.isMain
    if (!info.branch) say('! Branch: none is checked out', 'yellow')
    else if (isSide) say(`◆ Branch: ${info.branch} (${info.ownCommits === 0 ? 'no commits yet' : `${plural(info.ownCommits, 'commit')} not in ${info.mainBranch}`})`, '#b1b9f9')
    else say(`◆ Branch: ${info.branch}`)
    if (dirty > 0) say(`● Committed: ${plural(dirty, 'file')} not yet`, 'yellow')
    else if (hasCommits) say('✔ Committed: everything', 'green')
    else say('– Committed: nothing yet', LIGHT)
    const newer = `${plural(info.behind, 'newer commit')} on ${info.host}`
    if (!info.hasRemote) say('– Not pushed: not connected to GitHub', LIGHT)
    else if (!info.upstream) say(`↑ Not pushed: this branch is not on ${info.host}`, isSide ? LIGHT : 'yellow')
    else if (info.ahead > 0) say(`↑ Pushed: ${plural(info.ahead, 'commit')} not yet${info.behind > 0 ? `, and ${newer}` : ''}`, 'yellow')
    else if (info.behind > 0) say(`↓ Pushed: everything, but ${newer}`, 'yellow')
    else if (unsure) say('? Pushed: it was, when last checked', 'yellow')
    else say(`✔ Pushed: everything, to ${info.host}`, 'green')
    if (unsure) say('? Released: unknown', 'yellow')
    else if (!info.tag) say('– Released: no releases here', LIGHT)
    // Yellow asks for action. On a side branch, or with nowhere to publish, there is none to take.
    else if (info.sinceTag > 0) say(`● Released: ${plural(info.sinceTag, 'commit')} since ${info.tag}`, isSide || !info.hasRemote ? LIGHT : 'yellow')
    else say(`✔ Released: ${info.tag}${dirty > 0 ? ' (before these changes)' : ''}`, 'green')
    // The one thing to do next. While something runs, that is to wait for it.
    const next =
      (props.gitDoing ?? []).length > 0 && !can('commit') && !can('push') && !can('branch') ? 'wait until this has finished'
      : info.unfinished ? `ask Claude to finish the ${info.unfinished}`
      : !info.branch ? 'ask Claude to switch to a branch'
      : dirty > 0 ? 'c to commit (s to check first)'
      : info.behind > 0 ? `ask Claude to bring in the commits from ${info.host}`
      : isSide ? (info.ownCommits > 0 ? 'b to keep the branch or set it aside' : 'make a change, or b to go back')
      : can('push') ? 'p to push'
      : unsure ? 'r to check the remote again'
      : can('release') ? 'z to release'
      : 'nothing to do'
    say(`▶ Next: ${next}`, 'white', true)
    const at = props.gitRemote?.at ? new Date(props.gitRemote.at).toTimeString().slice(0, 5) : ''
    if (info.hasRemote)
      say(props.gitRemote?.busy ? `Checking ${info.host}…` : unsure ? `Could not reach the remote${at ? ` since ${at}` : ''}` : at ? `Checked ${info.host} at ${at}` : `${info.host} not checked yet`, DARK)
    // The question that waits for a second press, what is running, and what happened last.
    // With none of these, newer commits on the remote are explained.
    const notices = [props.gitConfirm, ...(props.gitDoing ?? []), props.gitConfirm ? '' : props.gitMessage].filter((t): t is string => !!t)
    if (notices.length === 0 && info.behind > 0)
      notices.push(`${info.host === 'GitHub' ? 'GitHub' : 'The remote'} has commits that are not on this PC, for example from an edit on its website. Until they are here, you cannot push.`)
    for (const notice of notices) say(notice, '#ffd43b', true)
  }
  // The Explorer says above its list which folder it shows, on as many lines as the path needs.
  const pathLines = explorer && !viewing ? wrapPath(props.explorerDir ?? '', width) : []
  // Rows above the list: the Files tab's buttons and that path, or the Git tab's status block.
  const HEADER = mode === 'session' ? 1 + pathLines.length : info && !viewing ? status.length + 1 : 0
  // The name of the folder being shown: the last part of its path.
  const hereName = (props.explorerDir ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
  // Keeps the other parts of the state when one part changes.
  const put = (o: Partial<State>) =>
    surface.setState({ sel: 0, top: 0, sub: surface.state?.sub, typing: surface.state?.typing, text: surface.state?.text, ...o })
  // A negative saved selection means "the default": in the Explorer, inside a
  // subfolder, the ".." row (so Enter goes straight back up); otherwise the first row.
  const saved = surface.state?.sel ?? -1
  // After going up a folder, the selection is the folder just left (`want`).
  const left = saved < 0 && explorer && surface.state?.want ? entries.findIndex(en => en.name === surface.state?.want) : -1
  // The Explorer's selection follows its file by name: when files appear or disappear
  // above it, the row number changes but the same file stays selected.
  const named = saved >= 0 && explorer && surface.state?.selName ? entries.findIndex(en => (en.path ?? en.name) === surface.state?.selName) : -1
  const sel =
    left >= 0
      ? left
      : named >= 0
        ? named
        : saved < 0
          ? explorer && entries[1]?.name === '..' && entries[1].isDir ? 1 : 0
          : Math.min(saved, Math.max(0, n - 1))
  // The footer: a blank spacer, the count (or why the list is empty), and the key hints.
  // The Git tab lists only the keys that work now, on as many lines as the width needs.
  const empty = props.git == null ? 'Loading git status…' : props.gitNote || 'No uncommitted changes'
  let hints: string[] = []
  if (help) {
    hints = ['↑/↓ line · Space or click = page', '? or q back']
  } else if (props.view?.isCheck) {
    hints = ['↑/↓ line · Space or click = page', 's or q back to the list · r check again · ? keys']
  } else if (viewing) {
    hints = ['↑/↓ line · Space or click = page', 'v or q back to the list · ? keys']
  } else if (mode === 'session') {
    // The Explorer's second line is the same on every row, so that the list does not
    // grow or shrink by a row as the selection moves; `?` lists the remaining keys.
    const more = 'v view · @ prompt · o TC · / filter · f find · ? keys'
    hints = typing
      ? [typing === 'find' ? 'type part of a name or path · Enter keep' : 'type to narrow this folder · Enter keep', '↑/↓ select · Backspace erase']
      : query === 'find'
        ? ['↑/↓ select · Enter go to it · Backspace close', 'v view · @ prompt · o TC · / change · ? keys']
        : inSession
          ? ['↑/↓ select · Enter open · o TC · @ prompt', '/add-dir adds a folder · ←/→ views · ? keys']
          : [`↑/↓ select · Enter open · Backspace ${query === 'filter' ? 'show all' : 'up'}`, more]
  } else if (props.gitNotRepo) {
    hints = ['i create a repository · r refresh · ? keys']
  } else if (menu) {
    hints = ['↑/↓ select · Enter choose · q back · ? keys']
  } else {
    hints = [
      ...(rows.length > 0 ? ['↑/↓ select · Enter open · v view · d diff · o folder · @ path'] : []),
      [...ACTIONS.filter(a => can(a.act)).map(a => a.label), 'r refresh', '? keys'].join(' · '),
    ]
  }
  // A hint too long for the pane goes on to a next line, between two keys.
  const hintLines = hints.flatMap(h => wrapWords(h, width, ' · '))
  const FOOT = 2 + hintLines.length
  const vlines = doc ? docLines(doc, width) : []
  const vrows = surface.rows > 0 ? Math.max(1, surface.rows - FOOT - HEADER) : Math.max(1, Math.min(vlines.length, UNSIZED_ROWS))
  const vmax = Math.max(0, vlines.length - vrows)
  const vtop = Math.min(surface.state?.vtop ?? 0, vmax)
  // Changes one part of the state and keeps the list's own place (selection, top), so
  // that the list is where it was when the viewer or the list of keys closes.
  const keep = (o: Partial<State>) =>
    surface.setState({ sel: saved, top, sub: surface.state?.sub, want: surface.state?.want, selName: surface.state?.selName, menuSel: surface.state?.menuSel, help: surface.state?.help, back: surface.state?.back, vtop: surface.state?.vtop, typing: surface.state?.typing, text: surface.state?.text, ...o })
  // `?`: show the list of keys. The line a viewed file stood at is remembered (`back`),
  // so the file is where it was when the list of keys closes.
  const openHelp = () => keep({ help: true, vtop: 0, back: viewing ? vtop : undefined })
  // Moves the viewer to a line.
  const setVtop = (vtop: number) => keep({ vtop })
  const vscroll = (to: number) => setVtop(Math.max(0, Math.min(vmax, to)))
  // How many rows are drawn: those that fit. While the pane's height is not known yet,
  // at most UNSIZED_ROWS, because a drawing that is too large is refused as a whole;
  // the rest is reached by moving the selection.
  let visible = surface.rows > 0 ? Math.max(1, Math.floor((surface.rows - FOOT - HEADER) / per)) : Math.min(n, Math.floor(UNSIZED_ROWS / per))
  let maxTop = Math.max(0, n - visible)
  // The Session view's rows: a blank line, the whole path on as many lines as it needs,
  // and what the folder or file is. Their heights differ, so how many fit is counted
  // from the row the list starts with (at least that one).
  const blocks = places.map(p => ({ ...p, lines: wrapPath(p.path, width - 2), notes: wrapWords(p.note, width - 2) }))
  const heights = blocks.map(b => 1 + b.lines.length + b.notes.length)
  const fitFrom = (from: number) => {
    let room = surface.rows > 0 ? surface.rows - FOOT - HEADER : Infinity
    let count = 0
    for (const height of heights.slice(from)) {
      room -= height
      if (room < 0) break
      count++
    }
    return Math.max(1, count)
  }
  if (inSession) {
    maxTop = 0
    while (maxTop + fitFrom(maxTop) < n) maxTop++
  }
  // While a document is shown the list is not there, so its place is only kept.
  let top = surface.state?.top ?? 0
  if (!viewing) {
    top = Math.min(top, maxTop, sel)
    if (inSession) {
      while (top + fitFrom(top) <= sel) top++
      visible = fitFrom(top)
    } else if (sel >= top + visible) top = sel - visible + 1
  }
  // The name the Explorer remembers for a row, so the selection can follow the file.
  const nameAt = (i: number) => (explorer ? (entries[i]?.path ?? entries[i]?.name) : undefined)
  const move = (target: number) => {
    const s = Math.max(0, Math.min(n - 1, target))
    let t = top
    if (s < t) t = s
    if (s >= t + visible) t = s - visible + 1
    put({ sel: s, top: t, selName: nameAt(s) })
  }

  // The mouse wheel and the page keys (Files tab only). The hooks module adds up the
  // rows asked for; here the list or the viewer moves by how much that number changed
  // since the last drawing, at most one page at a time. The list's window scrolls and
  // the selection stays inside it; at the list's end the selection moves instead.
  if (mode === 'session' && typeof props.wheel === 'number') {
    const by = wheelSeen === null ? 0 : props.wheel - wheelSeen
    wheelSeen = props.wheel
    if (by !== 0 && viewing) {
      const to = Math.max(0, Math.min(vmax, vtop + Math.sign(by) * Math.min(Math.abs(by), vrows)))
      if (to !== vtop) setVtop(to)
    } else if (by !== 0 && n > 0) {
      const steps = Math.sign(by) * Math.min(visible, Math.max(1, Math.round(Math.abs(by) / per)))
      const t = Math.max(0, Math.min(maxTop, top + steps))
      const s = t !== top ? Math.max(t, Math.min(t + visible - 1, sel)) : Math.max(0, Math.min(n - 1, sel + steps))
      if (t !== top || s !== sel) put({ sel: s, top: t, selName: nameAt(s) })
    }
  }

  // Shows another view of the Files tab. A filter or search being typed ends with it.
  const showView = (to: View) => put({ sel: to === 'explorer' ? -1 : 0, top: 0, sub: to, typing: undefined, text: undefined })

  // Enter, or a double click, on a row of the Session view shows that folder in the
  // Explorer, or opens that file. On an Explorer row: the top row opens the session
  // folder in Total Commander, ".." goes up, a folder is entered, a file is opened.
  const activate = (index: number) => {
    if (inSession) {
      const place = places[index]
      if (!place) return
      if (!place.isFile) showView('explorer')
      return surface.post({ openPlace: place.path })
    }
    const entry = entries[index]
    if (entry?.path !== undefined) {
      // A file the search found: show its folder, with this file selected.
      put({ sel: -1, top: 0, want: entry.name, typing: undefined, text: undefined })
      surface.post({ jump: entry.path })
    } else if (entry?.special === 'tc') {
      surface.post({ openCurrent: true })
    } else if (entry?.name === '..' && entry.isDir) {
      put({ sel: -1, top: 0, want: hereName })
      surface.post({ cdUp: true })
    } else if (entry?.isDir) {
      // The filter belongs to the folder that is left, so typing it ends here.
      put({ sel: -1, top: 0, typing: undefined, text: undefined })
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
      // The list of keys is this module's own page: closing it needs no word to the hooks
      // module, and what was showing before (the list, or a file at its line) comes back.
      if (help) return ['escape', 'esc', 'v', 'q', '?', 'return', 'backspace', 'left'].includes(k.key) ? keep({ help: false, vtop: surface.state?.back ?? 0, back: undefined }) : undefined
      if (k.key === '?') return openHelp()
      if (['escape', 'esc', 'v', 'q', 'return', 'backspace', 'left'].includes(k.key) || (k.key === 'd' && props.view?.kind === 'diff') || (k.key === 's' && props.view?.isCheck)) {
        setVtop(0)
        return surface.post({ viewClose: true })
      }
      // `r` in the check's report: have the changes checked again.
      if (k.key === 'r' && props.view?.isCheck) {
        setVtop(0)
        return surface.post({ act: 'check', again: true })
      }
      return
    }
    // The choices of `b`: up and down move, Enter chooses, q (or b, Backspace, ←) goes back.
    // Other keys do nothing here, so that no key acts on something that is not showing.
    if (menu) {
      const step = k.key === 'up' ? -1 : k.key === 'down' ? 1 : 0
      if (step !== 0) {
        put({ sel, top, menuSel: Math.max(0, Math.min(menu.items.length - 1, menuSel + step)) })
        // A choice that waits for its second Enter no longer does once the selection moves.
        if (props.gitConfirm) surface.post({ disarm: true })
      } else if (k.key === 'return') surface.post({ act: 'branch', choice: menu.items[menuSel]?.id ?? '' })
      else if (['q', 'b', 'backspace', 'left', 'escape', 'esc'].includes(k.key)) surface.post({ menuClose: true })
      else if (k.key === '?') openHelp()
      return
    }
    // `?` in any list of the Files and Git tabs: the list of keys.
    if (k.key === '?') return openHelp()
    // Typing a filter (`/`) or a search (`f`): every character goes into the text, and
    // the hooks module narrows the list after each one. Enter ends the typing and keeps
    // the short list, so the usual keys work on it; Backspace erases, and on an empty
    // text leaves. The keys that move the selection work while typing too.
    if (typing) {
      const text = surface.state?.text ?? ''
      const retype = (next: string) => {
        surface.setState({ sel: -1, top: 0, sub: surface.state?.sub, typing, text: next })
        surface.post(typing === 'find' ? { find: next } : { filter: next })
      }
      // Leaves the filter or the search altogether: the whole folder shows again.
      const leave = () => {
        put({ sel: -1, top: 0, typing: undefined, text: undefined })
        surface.post(typing === 'find' ? { findClose: true } : { filter: '' })
      }
      if (k.key === 'return') return text.trim() === '' ? leave() : put({ sel: saved, top, selName: surface.state?.selName, typing: undefined, text: undefined })
      if (k.key === 'backspace') return text === '' ? leave() : retype(text.slice(0, -1))
      const ch = k.key === 'space' ? ' ' : k.key
      if (ch.length === 1 && !k.ctrl && !k.meta) return text.length < 60 ? retype(text + ch) : undefined
      if (!['up', 'down', 'pageup', 'pagedown', 'home', 'end'].includes(k.key)) return
    }
    // `/` starts a filter and `f` a search; on a short list that is already showing,
    // either goes on typing its text.
    if (explorer && !typing && (k.key === '/' || k.key === 'f')) {
      const kind = finding || k.key === 'f' ? 'find' : 'filter'
      if (kind === 'find' && !finding) surface.post({ find: '' })
      return put({ sel: saved, top, selName: surface.state?.selName, typing: kind, text: kind === 'find' ? (finding ? (props.explorerFind ?? '') : '') : (props.explorerFilter ?? '') })
    }
    // Session view: `o` shows the folder or file in Total Commander, and `@` puts its
    // path into the prompt. `v` and `d` belong to the lists of files and do nothing here.
    if (inSession && ['o', '@', 'v', 'd'].includes(k.key)) {
      const place = places[sel]
      if (k.key === 'o' && place) surface.post({ openPlace: place.path, focus: true })
      else if (k.key === '@' && place) surface.post({ refPlace: place.path })
      return
    }
    // `v` shows a file's content in place of the list (Markdown formatted, other text
    // with line numbers); `d` shows a Git row's diff; `@` copies `@path` for
    // the prompt. The hooks module checks the name or path before acting on it.
    if (k.key === 'v' || k.key === 'd' || k.key === '@') {
      const entry = explorer ? entries[sel] : undefined
      const row = explorer ? undefined : rows[sel]
      const isFile = !!entry && !entry.special && entry.name !== '..' && !entry.isDir
      const ref = !!entry && !entry.special && entry.name !== '..'
      setVtop(0)
      // A file the search found is named by its path from the session's folder.
      if (entry?.path !== undefined) return k.key === 'v' ? surface.post({ viewFound: entry.path }) : k.key === '@' ? surface.post({ refFound: entry.path }) : undefined
      if (k.key === 'v' && isFile) return surface.post({ view: entry!.name })
      if (k.key === 'v' && row) return surface.post({ viewPath: row.path })
      if (k.key === 'd' && row) return surface.post({ diffPath: row.path })
      if (k.key === '@' && ref) return surface.post({ refEntry: entry!.name })
      if (k.key === '@' && row) return surface.post({ refPath: row.path })
      return
    }
    // `r`: read git again (the Git tab is otherwise read when it first opens).
    if (k.key === 'r' && mode === 'git') return surface.post({ git: true })
    // Files tab: `r` reads the Explorer's folder again, and `h` (Explorer) hides or
    // shows what git ignores and names that start with a dot.
    if (k.key === 'r' && mode === 'session') return surface.post({ refresh: true })
    if (k.key === 'h' && explorer && !finding) return surface.post({ hide: true })
    // The action keys. One that cannot be used now is sent too: the hooks module looks at
    // git again and either does it or says why not.
    const action = mode === 'git' ? ACTIONS.find(a => a.key === k.key) : undefined
    if (action) {
      put({ sel, top })
      return surface.post({ act: action.act })
    }
    // `i`: create a repository, offered only when git said there is none here.
    if (k.key === 'i' && mode === 'git' && props.gitNotRepo) return surface.post({ gitInit: true })
    // Files tab: left and right go to the view before or after this one, if there is one.
    if (mode === 'session' && (k.key === 'left' || k.key === 'right')) {
      const to = VIEWS[VIEWS.findIndex(v => v.id === view) + (k.key === 'left' ? -1 : 1)]
      return to ? showView(to.id) : undefined
    }
    // Explorer: Backspace closes a search, else clears a filter, else goes up a folder;
    // `o` opens the selected folder in Total Commander.
    if (explorer && k.key === 'backspace') {
      if (finding) {
        put({ sel: -1, top: 0 })
        return surface.post({ findClose: true })
      }
      if (filtered) {
        put({ sel: -1, top: 0 })
        return surface.post({ filter: '' })
      }
      if (!props.explorerUp) return
      put({ sel: -1, top: 0, want: hereName })
      return surface.post({ cdUp: true })
    }
    if (explorer && k.key === 'o') {
      const entry = entries[sel]
      if (entry?.path !== undefined) return surface.post({ focusFound: entry.path })
      if (entry?.special === 'tc') return surface.post({ openCurrent: true })
      return entry && entry.name !== '..' ? surface.post({ openEntry: entry.name, focus: true }) : undefined
    }
    // `o` in the Git list: show the selected file in Total Commander.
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
      if (explorer || inSession) {
        activate(sel)
      } else {
        const row = rows[sel]
        if (row) surface.post({ open: row.path })
      }
    }
  })

  // The Git tab's count: how many files changed, and how many of them a long list shows.
  const changed = dirty > rows.length ? `first ${rows.length} of ${dirty} ` : `${rows.length} `

  // The row of the list at this many lines below the header, or -1 when there is none.
  const rowAt = (y: number): number => {
    if (y < 0) return -1
    if (!inSession) {
      const i = top + Math.floor(y / per)
      return y < visible * per && i < n ? i : -1
    }
    let end = 0
    for (let i = top; i < Math.min(n, top + visible); i++) {
      end += heights[i] ?? 0
      if (y < end) return i
    }
    return -1
  }

  // Mouse. Under the header (Files tab only), the list starts; the footer is at the bottom.
  surface.onPointer(p => {
    if (p.type !== 'down') return
    // Viewer: the pane passes no mouse wheel events, so a click scrolls: in the upper
    // half of the text one page up, in the lower half one page down.
    if (menu) return // the choices are made with the keyboard; the list is not showing
    if (viewing) return vscroll(vtop + (p.y - HEADER < vrows / 2 ? -vrows : vrows))
    // The first row holds the names of the views, each with its brackets and a space after it.
    if (mode === 'session' && p.y === 0) {
      let end = 0
      const hit = VIEWS.find(v => p.x < (end += v.label.length + 3))
      return hit ? showView(hit.id) : undefined
    }
    const i = rowAt(p.y - HEADER)
    if (i >= 0) {
      // The pointer events carry no click count, so a double click is two clicks on
      // the same row (of the Explorer or the Session view) within DOUBLE_CLICK_MS.
      const now = Date.now()
      const last = surface.state?.lastClick
      if ((explorer || inSession) && last && last.i === i && now - last.t < DOUBLE_CLICK_MS) return activate(i)
      surface.setState({ sel: i, top, sub: surface.state?.sub, typing: surface.state?.typing, text: surface.state?.text, selName: nameAt(i), lastClick: { i, t: now } })
    }
  })

  // The Explorer's count line: how many items are listed, out of how many when the
  // folder has more than the list shows, and how many `h` left out.
  const listed = entries.filter(en => !en.special && en.name !== '..').length
  const total = Math.max(listed, props.explorerTotal ?? 0)
  const counted =
    (total > listed ? `${listed} of ${total} items` : `${listed} ${listed === 1 ? 'item' : 'items'}`) +
    (props.explorerHide && props.explorerHidden ? ` · ${props.explorerHidden} hidden (h shows them)` : '')
  // With a filter or a search, that line shows the text (a block marks where typing
  // goes on) and how many match.
  const asked = `${queryText}${typing ? '▌' : ''}`
  const queried =
    query === 'find'
      ? `Find: ${asked} · ${total > listed ? `${listed} of ${total}` : listed} ${total === 1 ? 'match' : 'matches'}${props.explorerPartial ? ' (not every file was searched)' : ''}`
      : query === 'filter'
        ? `Filter: ${asked} · ${total} of ${Math.max(total, props.explorerAll ?? 0)} items${total > listed ? ` (first ${listed} shown)` : ''}`
        : ''

  const footer = (
    <Box flexDirection="column">
      <Text> </Text>
      {viewing ? (
        <Text color={DARK}>{clipStart(`${doc!.name} · line ${Math.min(vtop + 1, Math.max(1, vlines.length))}-${Math.min(vtop + vrows, vlines.length)} of ${vlines.length}`, width)}</Text>
      ) : menu ? (
        <Text color={DARK}>{clipEnd(menu.title, width)}</Text>
      ) : explorer && query ? (
        <Text color="#ffd43b">{clipEnd(queried, width)}</Text>
      ) : explorer ? (
        <Text color={DARK}>{clipEnd(counted, width)}</Text>
      ) : inSession ? (
        <Text color={DARK}>{clipEnd([plural(places.filter(p => !p.isFile).length, 'folder'), ...(places.some(p => p.isFile) ? [plural(places.filter(p => p.isFile).length, 'file')] : [])].join(' · '), width)}</Text>
      ) : rows.length > 0 ? (
        <Text>
          <Text color={LIGHT}>{clipEnd(changed, width)}</Text>
          <Text color={DARK}>{clipEnd('changed (git status)', Math.max(0, width - changed.length))}</Text>
        </Text>
      ) : (
        <Text color={DARK}>{clipEnd(info ? 'Newest commits: ↑ not pushed, ✔ pushed' : empty, width)}</Text>
      )}
      {hintLines.map((line, i) => (
        <Text key={String(i)} color={mode === 'git' ? LIGHT : DARK}>{clipEnd(line, width)}</Text>
      ))}
    </Box>
  )

  // The status block at the top of the Git tab.
  const statusBlock = () =>
    HEADER > 0 && mode === 'git' ? (
      <Box flexDirection="column">
        {status.map((line, i) => (
          <Text key={String(i)} color={line.color} bold={line.bold}>{clipEnd(line.text, width)}</Text>
        ))}
        <Text> </Text>
      </Box>
    ) : null

  // The choices that `b` opened, each with a line or more that says what it does. When not
  // all fit, the list starts further down so that the selected one is always visible.
  const choices = () => {
    if (!menu) return null
    const blocks = menu.items.map(item => ({ item, label: wrapWords(item.label, Math.max(8, width - 2)), detail: wrapWords(item.detail, Math.max(8, width - 4)) }))
    const room = surface.rows > 0 ? surface.rows - FOOT - HEADER : Infinity
    const heightTo = (from: number) => blocks.slice(from, menuSel + 1).reduce((sum, b) => sum + b.label.length + b.detail.length, 0)
    let first = 0
    while (first < menuSel && heightTo(first) > room) first++
    return blocks.slice(first).map(({ item, label, detail }, k) => {
      const isSel = first + k === menuSel
      return (
        <Box key={item.id} flexDirection="column">
          {label.map((line, i) => <Text key={`l${i}`} bold={isSel} color={isSel ? 'white' : undefined}>{`${isSel && i === 0 ? '> ' : '  '}${line}`}</Text>)}
          {detail.map((line, i) => <Text key={String(i)} color={LIGHT}>{`    ${line}`}</Text>)}
        </Box>
      )
    })
  }

  // With nothing to commit, the newest commits fill the list's place.
  const history = () => {
    if (!info || dirty > 0) return null
    const room = surface.rows > 0 ? Math.max(1, Math.floor((surface.rows - FOOT - HEADER) / 2)) : 5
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

  // Files tab header: the views as buttons, the one showing in brackets, and in the
  // Explorer the path of the folder it shows.
  const header =
    mode === 'session' ? (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          {VIEWS.map(v => (
            <Text key={v.id} bold={v.id === view} color={v.id === view ? 'white' : DARK}>{v.id === view ? `[${v.label}] ` : ` ${v.label}  `}</Text>
          ))}
        </Text>
        {pathLines.map((line, i) => <Text key={String(i)} color={LIGHT}>{line}</Text>)}
      </Box>
    ) : null

  return (
    <Box flexDirection="column" height="100%">
      {header}
      {statusBlock()}
      <Box flexDirection="column" flexGrow={1}>
        {menu ? choices() : viewing ? null : history()}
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
            ? wrapWords(props.explorerNote || 'This folder is empty.', width).map((line, i) => <Text key={String(i)} color={DARK}>{line}</Text>)
            : entries.slice(top, top + visible).map((en, k) => {
                const i = top + k
                // Folders are blue with a trailing slash; markdown files are red; a link
                // that leads nowhere is grey.
                const color = en.special ? '#ffd43b' : en.isBroken ? DARK : en.isDir ? (i === sel ? FOLDER_SELECTED : FOLDER) : /\.md$/i.test(en.name) ? (i === sel ? MD_RED_SELECTED : MD_RED) : nameColor(en.name, i === sel)
                // A junction or symbolic link ends in an arrow: what it shows lies elsewhere.
                // A file the search found: its folder in grey (cut at its start when the
                // pane is narrow), then its name.
                if (en.path !== undefined) {
                  const found = clipName(en.name, width - 2)
                  return (
                    <Box key={en.path} flexDirection="row">
                      <Text bold={i === sel}>{i === sel ? '> ' : '  '}</Text>
                      <Text color={DARK}>{clipStart(en.path.slice(0, Math.max(0, en.path.length - en.name.length)), width - 2 - found.length)}</Text>
                      <Text bold={i === sel} color={color}>{found}</Text>
                    </Box>
                  )
                }
                const arrow = en.isLink ? (en.isBroken ? ' → ?' : ' →') : ''
                const room = width - 2 - arrow.length
                // A long folder name is cut at its end, a long file name in the middle (its extension stays).
                const label = en.special ? clipEnd(`▶ ${en.name}`, room) : en.isDir ? clipEnd(`${en.name}/`, room) : clipName(en.name, room)
                return (
                  <Box key={en.name} flexDirection="row">
                    <Text bold={i === sel}>{i === sel ? '> ' : '  '}</Text>
                    <Text bold={i === sel} color={color}>{label + arrow}</Text>
                  </Box>
                )
              })
          : null}
        {viewing ? [] : blocks.slice(top, top + visible).map((b, k) => {
          const isSel = top + k === sel
          return (
            <Box key={b.path} flexDirection="column">
              <Text> </Text>
              {b.lines.map((line, i) => <Text key={`p${i}`} bold={isSel} color={b.isFile ? (isSel ? 'white' : undefined) : isSel ? FOLDER_SELECTED : FOLDER}>{`${isSel && i === 0 ? '> ' : '  '}${line}`}</Text>)}
              {b.notes.map((line, i) => <Text key={`n${i}`} color={LIGHT}>{`  ${line}`}</Text>)}
            </Box>
          )
        })}
        {menu || explorer || inSession || viewing ? [] : rows.slice(top, top + visible).map((r, k) => {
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
