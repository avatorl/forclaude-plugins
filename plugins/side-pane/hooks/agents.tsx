// Agents tab: the client module that draws the list of subagents. Running agents
// are always on top and can be selected with Up/Down; Enter asks the hooks module
// (via post) to show the selected agent's transcript in the main view. A "main"
// row at the top goes back to the main conversation.
import type { ClientModule } from 'claude-code'

type Row = {
  id: string
  agentId?: string
  running: boolean
  status: string
  color: string
  type: string
  model: string
  dur: string
  description: string
}
type Props = { rows: Row[]; cols?: number; summary: string }
// The selection is kept by agent id, so it stays on the same agent while the
// list is redrawn and agents start or stop.
type State = { sel?: string }

const DARK = '#5c5c5c'
const clipEnd = (s: string, max: number) =>
  max <= 0 ? '' : s.length <= max ? s : max === 1 ? '…' : s.slice(0, max - 1) + '…'

const Agents: ClientModule<Props, State> = (props, surface) => {
  const { Box, Text } = surface.elements
  const rows = props.rows
  const known = [surface.columns, props.cols].filter((n): n is number => typeof n === 'number' && n > 0)
  const width = known.length > 0 ? Math.max(16, Math.min(...known) - 4) : 40

  // Only running agents the engine has an id for can be opened.
  // A "main" entry is always first: it takes the main view back from an agent.
  const agentRows = rows.filter(r => r.running && r.agentId)
  const MAIN = '__main__'
  const pickable: { id: string; agentId?: string }[] = [{ id: MAIN }, ...agentRows]
  const at = pickable.findIndex(r => r.id === surface.state?.sel)
  // Until the person moves, the first running agent is selected (else main).
  const sel = at >= 0 ? at : agentRows.length > 0 ? 1 : 0
  // The region fills the pane and scrolls by hand, as the Changes list does: each
  // agent takes 3 rows (blank, status line, description); the main row and the
  // footer take one each. The list window follows the selection.
  const PER = 3
  const visible = surface.rows > 0 ? Math.max(1, Math.floor((surface.rows - 2) / PER)) : rows.length
  const selRow = sel >= 1 ? rows.findIndex(r => r.id === pickable[sel]?.id) : 0
  const top = Math.max(0, Math.min(selRow - visible + 1 > 0 ? selRow - visible + 1 : 0, Math.max(0, rows.length - visible)))
  const move = (n: number) => {
    const r = pickable[Math.max(0, Math.min(pickable.length - 1, n))]
    if (r) surface.setState({ sel: r.id })
  }

  surface.onKey(k => {
    if (k.key === 'up') move(sel - 1)
    else if (k.key === 'down') move(sel + 1)
    else if (k.key === 'home') move(0)
    else if (k.key === 'end') move(pickable.length - 1)
    else if (k.key === 'return') {
      const r = pickable[sel]
      if (r) surface.post({ view: r.agentId ?? '' })
    }
  })

  const hint = ' · ↑/↓ select · Enter open'
  return (
    <Box flexDirection="column" height="100%">
      <Box flexDirection="column" flexGrow={1}>
        <Box flexDirection="row">
          <Text bold>{pickable[sel]?.id === MAIN ? '> ' : '  '}</Text>
          <Text bold={pickable[sel]?.id === MAIN} color="#b1b9f9">◀ main conversation</Text>
        </Box>
        {rows.length === 0 ? <Text color={DARK}>{'  No agents launched yet.'}</Text> : null}
        {rows.slice(top, top + visible).map(a => {
          const picked = pickable[sel]?.id === a.id
          // One row: status and duration always fit; the type, then the model,
          // take what room is left and are shortened or dropped.
          let room = width - 2 - a.status.length - (a.dur ? 2 + a.dur.length : 0)
          const typeText = room >= 6 ? clipEnd(a.type, room - 2) : ''
          if (typeText) room -= typeText.length + 2
          const modelText = a.model && room >= 6 ? clipEnd(a.model, room - 2) : ''
          return (
            <Box key={a.id} flexDirection="column">
              <Text> </Text>
              <Box flexDirection="row">
                <Text bold>{picked ? '> ' : '  '}</Text>
                <Text bold color={a.color}>{a.status}</Text>
                {typeText ? <Text bold={picked}>{`  ${typeText}`}</Text> : null}
                {modelText ? <Text color="#b1b9f9">{`  ${modelText}`}</Text> : null}
                {a.dur ? <Text color="#8a8a8a">{`  ${a.dur}`}</Text> : null}
              </Box>
              <Text color={DARK} wrap="truncate-end">{`    ${clipEnd(a.description, width - 4)}`}</Text>
            </Box>
          )
        })}
      </Box>
      <Text color={DARK}>{clipEnd((props.summary || '0 agents') + hint, width)}</Text>
    </Box>
  )
}

export default Agents
