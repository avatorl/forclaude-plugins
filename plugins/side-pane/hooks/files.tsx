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
type Props = { rows: Row[]; cols?: number }
type State = { sel: number; top?: number }

// The region fills the pane (so a click anywhere in it gives the keys); the
// list scrolls inside it. Each file takes 3 rows (blank, path, name); the
// footer takes the last three rows (a blank spacer, then two lines).
const PER = 3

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
  const rows = props.rows
  // Usable columns: the narrower of the region and the pane body (hooks pass it
  // as props.cols, which also covers the first frame), less 1 spare column so a
  // full line never reaches the edge and wraps.
  const known = [surface.columns, props.cols].filter((n): n is number => typeof n === 'number' && n > 0)
  const width = known.length > 0 ? Math.max(8, Math.min(...known) - 1) : 40
  const sel = Math.min(surface.state?.sel ?? 0, Math.max(0, rows.length - 1))
  const visible = surface.rows > 0 ? Math.max(1, Math.floor((surface.rows - 3) / PER)) : rows.length
  const maxTop = Math.max(0, rows.length - visible)
  let top = Math.min(surface.state?.top ?? 0, maxTop)
  if (sel < top) top = sel
  if (sel >= top + visible) top = sel - visible + 1
  const move = (n: number) => {
    const s = Math.max(0, Math.min(rows.length - 1, n))
    let t = top
    if (s < t) t = s
    if (s >= t + visible) t = s - visible + 1
    surface.setState({ sel: s, top: t })
  }

  surface.onKey(k => {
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
    const i = top + Math.floor(p.y / PER)
    if (p.type === 'down' && p.y >= 0 && p.y < visible * PER && i < rows.length) surface.setState({ sel: i, top })
  })

  // Footer, two rows: the count with the tools it covers, then the key hints.
  const TOOLS = '(Write, Edit, NotebookEdit)'
  const countLine =
    rows.length === 0 ? 'No changed files yet' : `${rows.length} changed ${TOOLS}`
  const footer = (
    <Box flexDirection="column">
      <Text> </Text>
      {rows.length > 0 ? (
        <Text>
          <Text color={LIGHT}>{`${rows.length} `}</Text>
          <Text color={DARK}>{clipEnd(`changed ${TOOLS}`, Math.max(0, width - `${rows.length} `.length))}</Text>
        </Text>
      ) : (
        <Text color={DARK}>{clipEnd(countLine, width)}</Text>
      )}
      <Text color={DARK}>{clipEnd(rows.length > 0 ? '↑/↓ select · Enter open' : TOOLS, width)}</Text>
    </Box>
  )

  return (
    <Box flexDirection="column" height="100%">
      <Box flexDirection="column" flexGrow={1}>
        {rows.slice(top, top + visible).map((r, k) => {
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
