// Tests for auto-open: the pane opens when a session starts unless the person turned
// that off. Run with: claude plugin test plugins/side-pane
import { expect, mock, test } from 'claude-code/testing'

// Starts a session with the given saved setting, runs an optional /side-pane command,
// and reports which panes were opened, whether any asked for focus, and the setting afterwards.
const start = async ($: any, on: any, saved: Record<string, any>, isInteractive = true, args?: string) => {
  const opened: any[] = []
  mock.store(on, saved)
  mock.clock(on)
  mock.env(on, {})
  on('ui.open', (_: any, e: any) => {
    opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))
  on('command.register', () => ({ value: undefined }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: 'D:\\x', surface: isInteractive ? 'terminal' : null, isInteractive })
  if (args !== undefined) await $.command.run({ command: 'side-pane', args })
  // Asking for the setting afterwards reads it back from storage.
  const reply = args === undefined ? undefined : await $.command.run({ command: 'side-pane', args: 'auto-open' })
  return { ids: opened.map(p => p.id), focus: opened.some(p => p.focus), reply }
}

test('opens all four tabs at start, Files last so it shows, without taking the keyboard', async ($, on) => {
  const r = await start($, on, {})
  expect(r.ids).toEqual(['git', 'agents', 'audit', 'files'])
  expect(r.focus).toBe(false)
})

test('stays closed at start when turned off', async ($, on) => {
  expect((await start($, on, { autoOpen: false })).ids).toEqual([])
})

test('stays closed in a scripted run', async ($, on) => {
  expect((await start($, on, {}, false)).ids).toEqual([])
})

test('auto-open off is saved, and opens nothing', async ($, on) => {
  const r = await start($, on, { autoOpen: true }, false, 'auto-open off')
  expect(r.ids).toEqual([])
  expect(r.reply.text).toContain('Auto-open is off')
})
