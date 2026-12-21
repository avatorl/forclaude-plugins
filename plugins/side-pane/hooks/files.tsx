// Changes tab: the client module that draws the list of files Claude wrote or
// edited. register.tsx keeps the list and passes the rows.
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
type Props = { rows: Row[]; git?: Row[] | null; gitNote?: string; gitNotRepo?: boolean; summary?: string; summaryBusy?: boolean; cols?: number }
type State = { sel: number; top?: number; mode?: 'session' | 'git'; summary?: boolean }

// The region fills the pane (so a click anywhere in it gives the keys); the
// list scrolls inside it. Each file takes 3 rows (blank, path, name); the
// footer takes the last four rows (a blank spacer, the count, two lines of hints).
const PER = 3
// The header row (the two view names) sits above the list.
const HEADER = 1

// File name colors: markdown is light blue, bright blue when selected; any
// other file is the default color, white when selected.
const MD_BLUE = '#b1b9f9'
const MD_BLUE_SELECTED = '#3d8bff'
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
  // Two views of the tab: the files Claude changed with its own tools (session),
  // or what git reports as changed (git). `g` or a click on the header switches.
  const mode = surface.state?.mode ?? 'session'
  const rows = mode === 'git' ? (props.git ?? []) : props.rows
  // The summary view (Git only) replaces the list with a short written summary.
  const showSummary = mode === 'git' && surface.state?.summary === true
  const toggle = () => {
    const next = mode === 'git' ? 'session' : 'git'
    surface.setState({ sel: 0, top: 0, mode: next })
    // Asking for git: the hooks module runs git and redraws with the answer.
    if (next === 'git') surface.post({ git: true })
  }
  // Usable columns: the narrower of the region and the pane body (hooks pass it
  // as props.cols, which also covers the first frame), less 1 spare column so a
  // full line never reaches the edge and wraps.
  const known = [surface.columns, props.cols].filter((n): n is number => typeof n === 'number' && n > 0)
  const width = known.length > 0 ? Math.max(8, Math.min(...known) - 1) : 40
  const sel = Math.min(surface.state?.sel ?? 0, Math.max(0, rows.length - 1))
  const visible = surface.rows > 0 ? Math.max(1, Math.floor((surface.rows - 4 - HEADER) / PER)) : rows.length
  const maxTop = Math.max(0, rows.length - visible)
  let top = Math.min(surface.state?.top ?? 0, maxTop)
  if (sel < top) top = sel
  if (sel >= top + visible) top = sel - visible + 1
  const move = (n: number) => {
    const s = Math.max(0, Math.min(rows.length - 1, n))
    let t = top
    if (s < t) t = s
    if (s >= t + visible) t = s - visible + 1
    surface.setState({ sel: s, top: t, mode })
  }

  surface.onKey(k => {
    if (k.key === 'g') return toggle()
    // `s`: show or hide the haiku summary of the uncommitted changes.
    if (k.key === 's' && mode === 'git' && !props.gitNotRepo) {
      if (showSummary) return surface.setState({ sel, top, mode, summary: false })
      surface.setState({ sel, top, mode, summary: true })
      return surface.post({ summary: true })
    }
    // In the summary view `r` asks for a new summary; nothing else applies.
    if (showSummary) return k.key === 'r' ? surface.post({ summary: true }) : undefined
    // `r`: read git again (the Git view is otherwise read only when switched to).
    if (k.key === 'r' && mode === 'git') return surface.post({ git: true })
    // `c`: ask the hooks module to start the commit helper (only with changes listed).
    if (k.key === 'c' && mode === 'git' && rows.length > 0) return surface.post({ commit: true })
    // `i`: create a repository, offered only when git said there is none here.
    if (k.key === 'i' && mode === 'git' && props.gitNotRepo) return surface.post({ gitInit: true })
    if (rows.length === 0) return
    if (k.key === 'up') move(sel - 1)
    else if (k.key === 'down') move(sel + 1)
    else if (k.key === 'pageup') move(sel - visible)
    else if (k.key === 'pagedown') move(sel + visible)
    else if (k.key === 'home') move(0)
    else if (k.key === 'end') move(rows.length - 1)
    else if (k.key === 'return') {
      const row = rows[sel]
      if (row) surface.post({ open: row.path })
    }
  })

  // The list starts at row 0; each file is 3 rows: blank, path, name. The
  // footer is the last row.
  surface.onPointer(p => {
    if (p.type !== 'down') return
    if (p.y < HEADER) return toggle()
    const y = p.y - HEADER
    const i = top + Math.floor(y / PER)
    if (y >= 0 && y < visible * PER && i < rows.length) surface.setState({ sel: i, top, mode })
  })

  // Footer, four rows: a blank spacer, the count (or why the list is empty), and
  // the key hints split over two rows so each fits the pane's width.
  const TOOLS = '(Write, Edit, NotebookEdit)'
  const what = mode === 'git' ? '(git status)' : TOOLS
  const empty = mode === 'git' ? (props.git == null ? 'Loading git status…' : props.gitNote || 'No uncommitted changes') : 'No changed files yet'
  let hint1 = ''
  let hint2 = ''
  if (mode === 'session') {
    hint1 = rows.length > 0 ? '↑/↓ select · Enter open' : TOOLS
    hint2 = 'g Git'
  } else if (showSummary) {
    hint1 = 's list · r redo'
    hint2 = 'g Session'
  } else if (props.gitNotRepo) {
    hint1 = 'i git init'
    hint2 = 'r refresh · g Session'
  } else if (rows.length > 0) {
    hint1 = '↑/↓ select · Enter open · c commit'
    hint2 = 's summary · r refresh · g Session'
  } else {
    hint1 = 'r refresh'
    hint2 = 'g Session'
  }
  const footer = (
    <Box flexDirection="column">
      <Text> </Text>
      {showSummary ? (
        <Text color={DARK}>{clipEnd('Summary of uncommitted changes (haiku)', width)}</Text>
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

  // Header: the two views, the one showing in bold. A click anywhere on it switches.
  const header = (
    <Text>
      <Text bold={mode === 'session'} color={mode === 'session' ? 'white' : DARK}>{mode === 'session' ? '[Session]' : ' Session '}</Text>
      <Text bold={mode === 'git'} color={mode === 'git' ? 'white' : DARK}>{mode === 'git' ? '[Git]' : ' Git '}</Text>
    </Text>
  )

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
        {showSummary ? [] : rows.slice(top, top + visible).map((r, k) => {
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
