// Tests for the Git tab when everything is committed: what it shows, and that push needs two presses.
// Run with: claude plugin test plugins/side-pane
import { expect, mock, test } from 'claude-code/testing'

// Answers git the way a clean repository with one unpushed commit would, and records every command.
const repo = (on: any, offline = false, tag = '', status = '') => {
  const ran: string[] = []
  mock.clock(on)
  mock.env(on, {})
  on('process.run', (_: any, e: any) => {
    const line = e.argv.join(' ')
    ran.push(line)
    const out = line.includes('--show-toplevel') ? 'D:/x'
      : line.includes('symbolic-ref') ? 'main'
      : line.includes('--symbolic-full-name') ? 'origin/main'
      : line.includes('--left-right') ? '0\t1'
      : line.endsWith(' remote') ? 'origin'
      : line.includes(' describe ') ? tag
      : line.includes('..HEAD') && line.includes('--count') ? '1'
      : line.includes(' status ') ? status
      : line.includes(' log ') ? 'abc1234\t5 minutes ago\tFix it'
      : ''
    // "No risky setting" is answered with 1, like git does when nothing matches.
    const exitCode = line.includes('--get-regexp') ? 1 : offline && line.includes(' fetch ') ? 128 : 0
    return { value: { exitCode, stdout: out, stderr: '' } }
  })
  return ran
}

// The Git tab as the terminal draws it.
const GIT_TAB = { plugin: 'side-pane', component: 'Pane', requestId: 'git', surface: 'terminal', props: { bodyColumns: 60, scroll: { bodyRows: 40, bodyColumns: 60 } } } as any

const shows = async (ui: any, text: RegExp) => expect(await ui.findAll({ text, in: 'git' })).not.toEqual([])

test('shows where the work stands, and p pushes only on the second press', async ($, on) => {
  const ran = repo(on)
  const ui: any = await $.ui.mount(GIT_TAB)
  // The first draw starts reading git; drawing again shows what was read.
  await ui.key({ key: 'r' })
  await shows(ui, /Committed: everything/)
  await shows(ui, /1 commit not yet/)
  await shows(ui, /Next: p to push/)
  await shows(ui, /Fix it/)
  expect(ran.some(l => l.includes(' fetch --tags '))).toBe(true)
  await ui.key({ key: 'p' })
  expect(ran.filter(l => l === 'git push')).toEqual([])
  await shows(ui, /Press p again/)
  await ui.key({ key: 'p' })
  expect(ran.filter(l => l === 'git push')).toEqual(['git push'])
})

test('says the release is unknown when the remote cannot be reached', async ($, on) => {
  repo(on, true)
  const ui: any = await $.ui.mount(GIT_TAB)
  await ui.key({ key: 'r' })
  await shows(ui, /Released: unknown/)
  await shows(ui, /Could not reach the remote/)
})

test('offers no release for a project that was never released', async ($, on) => {
  repo(on)
  const ui: any = await $.ui.mount(GIT_TAB)
  await ui.key({ key: 'r' })
  await shows(ui, /Released: no releases here/)
  await ui.key({ key: 'z' })
  expect(await ui.findAll({ text: /Press z again/, in: 'git' })).toEqual([])
})

test('offers a release when there are commits since the last one', async ($, on) => {
  repo(on, false, 'v1.0.0')
  const ui: any = await $.ui.mount(GIT_TAB)
  await ui.key({ key: 'r' })
  await shows(ui, /1 commit since v1.0.0/)
  await ui.key({ key: 'z' })
  await shows(ui, /Press z again/)
})

test('after the folder changes, a waiting push is dropped', async ($, on) => {
  const ran = repo(on)
  let folder = 'D:\\x'
  on('session.cwd', () => ({ value: folder }))
  const ui: any = await $.ui.mount(GIT_TAB)
  await ui.key({ key: 'r' })
  await ui.key({ key: 'p' })
  await shows(ui, /Press p again/)
  folder = 'D:\\y'
  await ui.key({ key: 'p' })
  expect(ran.filter(l => l === 'git push')).toEqual([])
})

test('c tells Claude that the person started the commit', async ($, on) => {
  repo(on, false, '', ' M a.txt\0')
  const notes: string[] = []
  const spawned: string[] = []
  on('ui.toast', () => ({ value: undefined }))
  on('agent.spawn', (_: any, e: any) => (spawned.push(e.subagent_type ?? e.subagentType), { model: 'haiku', agentId: 'a1' }))
  on('session.append', { door: 'note' }, ($: any, e: any, next: any) => {
    notes.push(e.message.content[0].text)
    return next(e)
  })
  const ui: any = await $.ui.mount(GIT_TAB)
  await ui.key({ key: 'r' })
  await ui.key({ key: 'c' })
  expect(spawned).toEqual(['side-pane:committer'])
  expect(notes.join()).toContain('pressed `c` in the side pane')
})

test('z pressed twice starts the releaser agent', async ($, on) => {
  repo(on, false, 'v1.0.0')
  const agents: string[] = []
  on('ui.toast', () => ({ value: undefined }))
  on('agent.spawn', (_: any, e: any) => (agents.push(e.subagent_type ?? e.subagentType), { model: 'sonnet', agentId: 'r1' }))
  const ui: any = await $.ui.mount(GIT_TAB)
  await ui.key({ key: 'r' })
  await ui.key({ key: 'z' })
  expect(agents).toEqual([])
  await ui.key({ key: 'z' })
  expect(agents).toEqual(['side-pane:releaser'])
})
