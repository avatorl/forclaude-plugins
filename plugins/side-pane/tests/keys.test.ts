// Tests for `?`, which lists the keys in the Audit and Agents tabs. The Files and
// Git tabs have theirs in explorer.test.ts and git-tab.test.ts.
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
