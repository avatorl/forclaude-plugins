// Tests for the Audit and Agents tabs: `?`, which lists their keys, and a long audit log.
// The Files and Git tabs have their tests in explorer.test.ts and git-tab.test.ts.
// Run with: claude plugin test plugins/side-pane
import { expect, mock, test } from 'claude-code/testing'

// One of the pane's tabs as the terminal draws it.
const tab = (id: string) => ({ plugin: 'side-pane', component: 'Pane', requestId: id, surface: 'terminal', props: { bodyColumns: 60, scroll: { bodyRows: 40, bodyColumns: 60 } } }) as any

const finds = async (ui: any, text: RegExp, where?: string) => (await ui.findAll(where ? { text, in: where } : { text })).length > 0

test('? lists the keys of the Audit tab, and any key goes back', async ($, on) => {
  mock.clock(on)
  mock.env(on, {})
  const ui: any = await $.ui.mount(tab('audit'))
  const client = String((await ui.findAll({ type: 'Client' }))[0]?.key)
  expect(await finds(ui, /Nothing blocked, asked or failed/, client)).toBe(true)
  await ui.key({ key: '?' })
  expect(await finds(ui, /Keys of the Audit tab/, client)).toBe(true)
  expect(await finds(ui, /show or hide the DENY, FAIL, ASK and AUTO entries/, client)).toBe(true)
  expect(await finds(ui, /Nothing blocked, asked or failed/, client)).toBe(false)
  await ui.key({ key: 'down' })
  expect(await finds(ui, /Keys of the Audit tab/, client)).toBe(false)
  expect(await finds(ui, /Nothing blocked, asked or failed/, client)).toBe(true)
})

test('? lists the keys of the Agents tab, and ? again goes back', async ($, on) => {
  mock.clock(on)
  mock.env(on, {})
  on('agent.list', () => ({ value: [] }))
  const ui: any = await $.ui.mount(tab('agents'))
  expect(await finds(ui, /No agents launched yet/)).toBe(true)
  await ui.press({ key: 'keys' })
  expect(await finds(ui, /Keys of the Agents tab/)).toBe(true)
  expect(await finds(ui, /go back to the main conversation/)).toBe(true)
  expect(await finds(ui, /No agents launched yet/)).toBe(false)
  await ui.press({ key: 'keys' })
  expect(await finds(ui, /Keys of the Agents tab/)).toBe(false)
  expect(await finds(ui, /No agents launched yet/)).toBe(true)
})

// Claude Code refuses a list that is too long as a whole, and the tab is then blank.
test('a long audit log with long commands still shows and counts every entry', async ($, on) => {
  mock.clock(on)
  mock.env(on, { USERPROFILE: 'C:\\Users\\x' })
  const entry = (status: string, i: number) => ['2026-12-31T10:00:00', 's', status, 'Bash', '', `echo "${i}" ${'"a" '.repeat(480)}`, `id${status}${i}`, `# ${'why '.repeat(100)}`].join('\t')
  const log = Array.from({ length: 25 }, (_, i) => ['DENY', 'ASK', 'FAIL', 'AUTO'].map(s => entry(s, i)).join('\n')).join('\n')
  on('fs.stat', () => ({ value: { kind: 'file', size: log.length, mtimeMs: 1, isLink: false } }))
  on('session.id', () => ({ value: 'abc' }))
  // The same log stands in for last month's file and this month's, so each status has 50 entries.
  on('fs.read', () => ({ value: log }))
  const ui: any = await $.ui.mount(tab('audit'))
  const client = String((await ui.findAll({ type: 'Client' }))[0]?.key)
  expect(await finds(ui, /DENY 50/, client)).toBe(true)
  expect(await finds(ui, /AUTO 50/, client)).toBe(true)
  expect(await finds(ui, /200 records/, client)).toBe(true)
})
