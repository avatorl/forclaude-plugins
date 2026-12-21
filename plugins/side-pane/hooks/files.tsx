// Files and Git tabs: the client module that draws a list of files. The Files tab
// (mode 'session') has two views, Changes (the files Claude wrote or edited) and
// Explorer (the top level of the session's folder); the Git tab (mode 'git') lists
// what `git status` reports. register.tsx passes the rows and the mode.
import type { ClientModule } from 'claude-code'

type Row = {
  path: string
  name: string
  dir: string
  kind: 'new' | 'edited'
  added: number
  removed: number
}
// `git` is the list from git status, or null until the person first asks for it;
// `gitNote` says why it is empty when git could not answer.
// One item of the Explorer view: a file or folder at the top of the session's folder.
type Entry = { name: string; isDir: boolean; special?: 'tc' }
type Props = { mode?: 'session' | 'git'; rows: Row[]; explorer?: Entry[]; explorerDir?: string; explorerUp?: boolean; git?: Row[] | null; gitNote?: string; gitNotRepo?: boolean; summary?: string; summaryBusy?: boolean; cols?: number }
type State = { sel: number; top?: number; summary?: boolean; sub?: 'changes' | 'explorer'; want?: string; lastClick?: { i: number; t: number } }

// The region fills the pane (so a click anywhere in it gives the keys); the
// list scrolls inside it. Each file takes 3 rows (blank, path, name); the
// footer takes the last four rows (a blank spacer, the count, two lines of hints).
const PER = 3
// Two clicks on the same row this close together (in ms) count as a double click.
const HALF_SECOND = 500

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

// Surface module: draws the changed-files list. Up/Down move, Enter asks the
// hooks module (via post) to open the selected file, or show it in Explorer.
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
  const HEADER = mode === 'session' ? 1 : 0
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

  // The list starts at row 0; each file is 3 rows: blank, path, name. The
  // footer is the last row.
  surface.onPointer(p => {
    if (p.type !== 'down') return
    // The header row holds the two view names: left half Explorer, right half Changes.
    if (HEADER > 0 && p.y < HEADER) return put({ sel: p.x < 12 ? -1 : 0, top: 0, sub: p.x < 12 ? 'explorer' : 'changes' })
    const y = p.y - HEADER
    const i = top + Math.floor(y / per)
    if (y >= 0 && y < visible * per && i < n) {
      // The pointer events carry no click count, so a double click is two clicks on
      // the same Explorer row within HALF_SECOND.
      const now = Date.now()
      const last = surface.state?.lastClick
      if (explorer && last && last.i === i && now - last.t < HALF_SECOND) return activate(i)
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
  if (mode === 'session') {
    hint1 = explorer ? '↑/↓ select · Enter open · Backspace up' : n > 0 ? '↑/↓ select · Enter open · o Total Commander' : TOOLS
    hint2 = explorer ? '←/→ view · o Total Commander' : '←/→ Explorer / Changes'
  } else if (showSummary) {
    hint1 = 's list · r redo'
    hint2 = ''
  } else if (props.gitNotRepo) {
    hint1 = 'i git init'
    hint2 = 'r refresh'
  } else if (rows.length > 0) {
    hint1 = '↑/↓ select · Enter open · c commit'
    hint2 = 's summary · r refresh · o Total Commander'
  } else {
    hint1 = 'r refresh'
    hint2 = ''
  }
  const footer = (
    <Box flexDirection="column">
      <Text> </Text>
      {showSummary ? (
        <Text color={DARK}>{clipEnd('Summary of uncommitted changes (haiku)', width)}</Text>
      ) : explorer ? (
        <Text color={DARK}>{clipStart(`${entries.filter(en => !en.special && en.name !== '..').length} items · ${props.explorerDir ?? ''}`, width)}</Text>
      ) : rows.length > 0 ? (
        <Text>
          <Text color={LIGHT}>{`${rows.length} `}</Text>
          <Text color={DARK}>{clipEnd(`changed ${what}`, Math.max(0, width - `${rows.length} `.length))}</Text>
        </Text>
      ) : (
        <Text color={DARK}>{clipEnd(empty, width)}</Text>
      )}
      <Text color={DARK}>{clipEnd(hint1, width)}</Text>
      <Text color={DARK}>{clipEnd(hint2, width)}</Text>
    </Box>
  )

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
      <Box flexDirection="column" flexGrow={1}>
        {showSummary ? (
          <Box flexDirection="column">
            <Text> </Text>
            <Text wrap="wrap">{props.summaryBusy ? 'Summarising the changes…' : props.summary || 'No summary yet. Press r to try again.'}</Text>
          </Box>
        ) : null}
        {explorer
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
        {showSummary || explorer ? [] : rows.slice(top, top + visible).map((r, k) => {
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
