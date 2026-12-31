// Audit tab: the client module that draws the list of failed, blocked, asked-about
// and automatically approved tool calls. register.tsx reads the audit log and passes the rows.
import type { ClientModule } from 'claude-code'

type Status = 'DENY' | 'FAIL' | 'ASK' | 'AUTO'
type Row = { time: string; status: Status; tool: string; what: string; why: string }
// autoOnly: start with only the AUTO entries shown.
type Props = { rows: Row[]; cols?: number; autoOnly?: boolean }
type On = Record<Status, boolean>
// What the list remembers: the selected entry, the first visible one, which statuses
// are listed, and whether the list of keys (`?`) is showing in its place.
type State = { sel: number; top?: number; on?: On; help?: boolean }

// Layout, top to bottom: the top marker row, the entries, the bottom marker row,
// then the footer. Each entry is a blank row, a header row, up to MAX_WRAP reason
// rows and up to MAX_WRAP command rows.
const MAX_WRAP = 5
const FOOTER_ROWS = 4 // blank row, chips, key hints, guard-log-review hint
const CHIPS_FROM_BOTTOM = 3 // the chips row, counted from the pane's bottom
const TOP_ROWS = 1 // top right: the record count, or '↑ n more' when scrolled
const MARKER_ROWS = 1 // under the last visible entry: '↓ n more'
// Most rows drawn while the pane has not said how tall it is: a drawing that is too large
// is refused as a whole, and the tab is then blank.
const UNSIZED_ROWS = 200

// Fit a string to `max` columns, ending with an ellipsis when it is cut.
const clipEnd = (s: string, max: number) =>
  max <= 0 ? '' : s.length <= max ? s : max === 1 ? '…' : s.slice(0, max - 1) + '…'

// Hard-wrap to at most `max` lines of `w` chars; trim the rest with an ellipsis.
const wrapRows = (s: string, w: number, max = MAX_WRAP): string[] => {
  const t = s.replace(/\s+/g, ' ').trim()
  if (w <= 0) return []
  const out: string[] = []
  for (let i = 0; i < t.length && out.length < max; i += w) out.push(t.slice(i, i + w))
  if (out.length === 0) return []
  if (t.length > w * max) out[max - 1] = clipEnd(t.slice(w * (max - 1)), w)
  return out
}

// Colors: one per status, and three greys for secondary text.
const RED = '#ff6b6b'
const ORANGE = '#ffa94d'
const DARK = '#5c5c5c'
const BLUE = '#74c0fc'
const PURPLE = '#da77f2'
const LIGHT = '#8a8a8a'
const BRIGHT = '#d4d4d4'

// The filter chips: their order, keys, colors and which start switched on.
const ORDER: Status[] = ['DENY', 'FAIL', 'ASK', 'AUTO']
const KEY_OF: Record<string, Status> = { d: 'DENY', f: 'FAIL', a: 'ASK', u: 'AUTO' }
const COLOR: Record<Status, string> = { DENY: RED, FAIL: ORANGE, ASK: BLUE, AUTO: PURPLE }
const DEFAULT_ON: On = { DENY: true, FAIL: true, ASK: true, AUTO: true }
const AUTO_ON: On = { DENY: false, FAIL: false, ASK: false, AUTO: true }

// The list of keys that `?` shows: each key and what it does, then what each status means.
const KEYS: [string, string][] = [
  ['↑ ↓', 'select an entry (PgUp, PgDn, Home and End too)'],
  ['d f a u', 'show or hide the DENY, FAIL, ASK and AUTO entries'],
  ['click', 'on a box in the bottom row does the same; on an entry selects it'],
  ['?', 'this list'],
  ['Esc', 'gives the keyboard back to the prompt'],
]
const MEANING: Record<Status, string> = {
  DENY: 'your guard blocked the call',
  FAIL: 'the tool reported an error',
  ASK: 'your guard asked you before allowing it',
  AUTO: 'nobody answered in time, so the call was approved automatically',
}
// Columns the key takes in front of its explanation.
const KEY_COLS = 9

// Breaks a text into lines of at most `w` columns, between words.
const wrapWords = (s: string, w: number): string[] => {
  const out: string[] = []
  for (const word of s.split(' ').filter(Boolean)) {
    const last = out.length - 1
    if (last >= 0 && out[last]!.length + 1 + word.length <= w) out[last] += ` ${word}`
    else out.push(word)
  }
  return out
}

// Surface module: draws this session's blocked, asked and failed tool calls,
// newest first. Up/Down move the selection, which scrolls the list. The chips in
// the footer (click, or d / f / a / u) choose which statuses are listed.
const Audit: ClientModule<Props, State> = (props, surface) => {
  const { Box, Text } = surface.elements
  const all = props.rows
  const known = [surface.columns, props.cols].filter((n): n is number => typeof n === 'number' && n > 0)
  const width = known.length > 0 ? Math.max(8, Math.min(...known) - 1) : 40

  // Apply the filters; the chips count every entry, shown or not.
  const on = surface.state?.on ?? (props.autoOnly ? AUTO_ON : DEFAULT_ON)
  const rows = all.filter(r => on[r.status])
  const counts: Record<Status, number> = { DENY: 0, FAIL: 0, ASK: 0, AUTO: 0 }
  for (const r of all) counts[r.status]++

  // Each entry's wrapped rows and height, and the rows the list may use.
  const cmdW = Math.max(1, width - 4)
  const lines = rows.map(r => wrapRows(r.what, cmdW))
  const whys = rows.map(r => wrapRows(r.why, cmdW))
  const heightOf = (i: number) => 2 + (whys[i]?.length ?? 0) + Math.max(1, lines[i]?.length ?? 0)
  const footerRows = all.length === 0 ? 2 : FOOTER_ROWS
  const avail = surface.rows > 0 ? Math.max(1, surface.rows - footerRows - TOP_ROWS - MARKER_ROWS) : UNSIZED_ROWS

  // Rows from index `top` through `sel` must fit; scroll `top` down until they do.
  const fitTop = (sel: number, top: number) => {
    let t = Math.min(top, sel)
    let used = 0
    for (let i = t; i <= sel; i++) used += heightOf(i)
    while (t < sel && used > avail) used -= heightOf(t++)
    return t
  }

  // Selection and scroll position, and how many entries fit from `top` down.
  const sel = Math.min(surface.state?.sel ?? 0, Math.max(0, rows.length - 1))
  const top = rows.length === 0 ? 0 : fitTop(sel, Math.min(surface.state?.top ?? 0, rows.length - 1))
  let count = 0
  for (let h = 0, i = top; i < rows.length; i++) {
    h += heightOf(i)
    if (h > avail && count > 0) break
    count++
  }
  const visible = Math.max(1, count)
  const move = (n: number) => {
    const s = Math.max(0, Math.min(rows.length - 1, n))
    surface.setState({ sel: s, top: fitTop(s, top), on })
  }

  // Flip one status and go back to the newest entry, so what was just turned on
  // (newer entries sit above the old selection) is not left scrolled out of view.
  const toggle = (st: Status) => {
    surface.setState({ sel: 0, top: 0, on: { ...on, [st]: !on[st] } })
  }

  // The chips as one row of text; each chip's columns are kept for clicks.
  const chips = ORDER.map(st => `[${on[st] ? 'x' : ' '}] ${st} ${counts[st]}`)
  const spans: { st: Status; from: number; to: number }[] = []
  {
    let x = 0
    ORDER.forEach((st, i) => {
      const w = chips[i]?.length ?? 0
      spans.push({ st, from: x, to: x + w })
      x += w + 3
    })
  }

  // `?` shows the list of keys in place of the entries; any key or click closes it.
  const help = surface.state?.help === true

  // Keys: d / f / a / u toggle a filter; arrows, page keys, Home and End move.
  surface.onKey(k => {
    if (help) return surface.setState({ sel, top, on })
    if (k.key === '?') return surface.setState({ sel, top, on, help: true })
    const st = KEY_OF[k.key]
    if (st) return toggle(st)
    if (rows.length === 0) return
    if (k.key === 'up') move(sel - 1)
    else if (k.key === 'down') move(sel + 1)
    else if (k.key === 'pageup') move(sel - visible)
    else if (k.key === 'pagedown') move(sel + visible)
    else if (k.key === 'home') move(0)
    else if (k.key === 'end') move(rows.length - 1)
  })

  // Mouse: a click on a chip toggles it; a click on an entry selects it.
  surface.onPointer(p => {
    if (p.type !== 'down' || p.y < 0) return
    if (help) return surface.setState({ sel, top, on })
    if (all.length > 0 && surface.rows > 0 && p.y === surface.rows - CHIPS_FROM_BOTTOM) {
      const hit = spans.find(s => p.x >= s.from && p.x < s.to)
      if (hit) toggle(hit.st)
      return
    }
    let y = TOP_ROWS
    for (let i = top; i < Math.min(rows.length, top + visible); i++) {
      y += heightOf(i)
      if (p.y < y) return surface.setState({ sel: i, top, on })
    }
  })

  // Top right: the record count at the top of the list, '↑ n more' once scrolled.
  // Under the last visible entry, right: '↓ n more' while entries remain below.
  const topNote = all.length === 0 ? '' : top > 0 ? `↑ ${top} more` : `${rows.length} ${rows.length === 1 ? 'record' : 'records'}`
  const below = Math.max(0, rows.length - (top + visible))
  const bottomNote = below > 0 ? `↓ ${below} more` : ''

  // Footer: a blank row, the chips, then two hint rows.
  const footer =
    all.length === 0 ? (
      <Box flexDirection="column">
        <Text color={DARK}>{clipEnd('Nothing blocked, asked or failed this session.', width)}</Text>
        <Text color={DARK}>{clipEnd('? keys', width)}</Text>
      </Box>
    ) : (
      <Box flexDirection="column">
        <Text> </Text>
        <Box flexDirection="row">
          {ORDER.map((st, i) => (
            <Text key={st} color={on[st] ? COLOR[st] : DARK}>
              {chips[i] + (i < ORDER.length - 1 ? '   ' : '')}
            </Text>
          ))}
        </Box>
        <Text color={DARK}>{clipEnd('↑/↓ scroll · d/f/a/u toggle · ? keys', width)}</Text>
        <Text color={DARK}>{clipEnd('Review with /guard-log-review', width)}</Text>
      </Box>
    )

  // The list of keys: one row per key, its explanation wrapped beside it, then what
  // each status means, in the status's own color.
  if (help) {
    const textW = Math.max(8, width - KEY_COLS)
    const explain = (key: string, text: string, color?: string) =>
      wrapWords(text, textW).map((line, j) => (
        <Box key={`${key}-${j}`} flexDirection="row">
          <Text bold color={color}>{(j === 0 ? key : '').padEnd(KEY_COLS)}</Text>
          <Text color={LIGHT}>{line}</Text>
        </Box>
      ))
    return (
      <Box flexDirection="column" height="100%">
        <Box flexDirection="column" flexGrow={1}>
          <Text bold>{clipEnd('Keys of the Audit tab', width)}</Text>
          <Text> </Text>
          {KEYS.map(([key, text]) => explain(key, text))}
          <Text> </Text>
          <Text bold>{clipEnd('What the entries mean', width)}</Text>
          <Text> </Text>
          {ORDER.map(st => explain(st, MEANING[st], COLOR[st]))}
        </Box>
        <Text color={DARK}>{clipEnd('Any key goes back to the list', width)}</Text>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" height="100%">
      <Box flexDirection="column" flexGrow={1}>
        <Text color={BRIGHT}>{clipEnd(topNote, width).padStart(width)}</Text>
        {all.length > 0 && rows.length === 0 ? (
          <Text color={DARK}>{clipEnd('Nothing shown: turn a filter on below.', width)}</Text>
        ) : null}
        {rows.slice(top, top + visible).map((r, k) => {
          const i = top + k
          const mark = i === sel ? '> ' : '  '
          return (
            <Box key={`${r.time}-${i}`} flexDirection="column">
              <Text> </Text>
              <Box flexDirection="row">
                <Text bold={i === sel}>{mark}</Text>
                <Text color={COLOR[r.status]} bold>
                  {r.status}
                </Text>
                <Text bold={i === sel}>{`  ${r.tool}`}</Text>
                <Text color={i === sel ? BRIGHT : LIGHT}>{`  ${r.time}`}</Text>
              </Box>
              {(whys[i] ?? []).map((l, j) => (
                <Text key={`w${j}`} color={LIGHT} wrap="truncate-end">
                  {`    ${l}`}
                </Text>
              ))}
              {(lines[i] ?? []).map((l, j) => (
                <Text key={`c${j}`} color={DARK} wrap="truncate-end">
                  {`    ${l}`}
                </Text>
              ))}
            </Box>
          )
        })}
        {bottomNote ? (
          <Text color={BRIGHT}>{clipEnd(bottomNote, width).padStart(width)}</Text>
        ) : null}
      </Box>
      {footer}
    </Box>
  )
}

export default Audit
