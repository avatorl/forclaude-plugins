// Tests for the Git tab: what it shows, which keys it offers, and that anything that is
// published, undone or merged needs two presses.
// Run with: claude plugin test plugins/side-pane
import { expect, mock, test } from 'claude-code/testing'

// The repository the fake git below describes. By default: on main, everything committed,
// one commit not pushed, never released, connected to GitHub.
const START = {
  branch: 'main', branches: ['main'], upstream: 'origin/main', behind: 0, ahead: 1, tag: '', status: '',
  isOffline: false, hasRemote: true, own: 0, unpushed: 'abc1234', parents: 'aaa111 bbb222', setAside: '', conflict: false, isStaged: false,
}

// Answers git from that description and records every command. Tests change `git` as they go.
const repo = (on: any, over: Partial<typeof START> = {}) => {
  const git = { ...START, ...over }
  const ran: string[] = []
  const toasts: string[] = []
  mock.clock(on)
  mock.env(on, {})
  on('ui.toast', (_: any, e: any) => (toasts.push(String(e.text ?? e.message ?? JSON.stringify(e))), { value: undefined }))
  on('process.run', (_: any, e: any) => {
    const line = e.argv.join(' ')
    ran.push(line)
    const out = line.includes('--show-toplevel') ? 'D:/x'
      : line.includes('refs/remotes/origin/HEAD') ? 'origin/main'
      : line.includes('symbolic-ref') ? git.branch
      : line.includes('--symbolic-full-name') ? git.upstream
      : line.includes('--no-merged') ? git.setAside
      : line.includes('for-each-ref') ? git.branches.join('\n')
      : line.includes('--left-right') ? `${git.behind}\t${git.ahead}`
      : line.endsWith(' get-url origin') ? (git.hasRemote ? 'https://github.com/a/b.git' : '')
      : line.endsWith(' remote') ? (git.hasRemote ? 'origin' : '')
      : line.includes(' describe ') ? git.tag
      : line.includes('--parents') ? git.parents
      : line.includes('--not --remotes') ? git.unpushed
      : line.includes('refs/heads/main..HEAD') ? String(git.own)
      : line.includes('..HEAD') ? '1'
      : line.includes(' status ') ? git.status
      : line.includes(' log ') ? 'abc1234\t5 minutes ago\tFix it'
      : ''
    // "No risky setting" is answered with 1, like git does when nothing matches.
    const exitCode = line.includes('--get-regexp') ? 1
      : git.isOffline && line.includes(' fetch ') ? 128
      : line.includes('merge-tree') && git.conflict ? 1
      : line.includes('--cached --quiet') && git.isStaged ? 1
      : 0
    return { value: { exitCode, stdout: out, stderr: '' } }
  })
  return { git, ran, toasts, did: (start: string) => ran.filter(l => l.startsWith(start)) }
}

// The Git tab as the terminal draws it, in a pane of this width.
const tab = (cols = 60) => ({ plugin: 'side-pane', component: 'Pane', requestId: 'git', surface: 'terminal', props: { bodyColumns: cols, scroll: { bodyRows: 40, bodyColumns: cols } } }) as any

// Opens the tab. The first draw starts reading git; `r` draws what was read.
const open = async ($: any, cols?: number) => {
  const ui: any = await $.ui.mount(tab(cols))
  await ui.key({ key: 'r' })
  return ui
}

const finds = async (ui: any, text: RegExp) => (await ui.findAll({ text, in: 'git' })).length > 0
const shows = async (ui: any, text: RegExp) => expect([String(text), await finds(ui, text)]).toEqual([String(text), true])
const hides = async (ui: any, text: RegExp) => expect([String(text), await finds(ui, text)]).toEqual([String(text), false])

// Records the agents that are started, and the notes left for Claude.
const agents = (on: any) => {
  const started: any[] = []
  const notes: string[] = []
  on('agent.spawn', (_: any, e: any) => (started.push(e), { model: 'sonnet', agentId: `a${started.length}` }))
  on('session.append', { door: 'note' }, (_: any, e: any, next: any) => (notes.push(e.message.content[0].text), next(e)))
  return { started, notes, types: () => started.map(e => e.subagent_type ?? e.subagentType) }
}

test('shows where the work stands, and p pushes only on the second press', async ($, on) => {
  const { ran, did } = repo(on)
  const ui = await open($)
  await shows(ui, /Branch: main/)
  await shows(ui, /Committed: everything/)
  await shows(ui, /1 commit not yet/)
  await shows(ui, /Next: p to push/)
  await shows(ui, /Fix it/)
  expect(ran.some(l => l.includes(' fetch --tags '))).toBe(true)
  await ui.key({ key: 'p' })
  expect(did('git push')).toEqual([])
  await shows(ui, /Press p again to push 1 commit to GitHub/)
  await ui.key({ key: 'p' })
  expect(did('git push')).toEqual(['git push'])
})

test('a push whose facts changed meanwhile is asked about again', async ($, on) => {
  const { git, did } = repo(on)
  const ui = await open($)
  await ui.key({ key: 'p' })
  git.ahead = 2
  await ui.key({ key: 'p' })
  expect(did('git push')).toEqual([])
  await shows(ui, /push 2 commits/)
})

test('explains newer commits on GitHub and does not push over them', async ($, on) => {
  const { did, toasts } = repo(on, { behind: 3 })
  const ui = await open($)
  await shows(ui, /3 newer commits on GitHub/)
  await shows(ui, /ask Claude to bring in the commits/)
  await hides(ui, /p push/)
  await ui.key({ key: 'p' })
  await ui.key({ key: 'p' })
  expect(did('git push')).toEqual([])
  expect(toasts.join()).toContain('Ask Claude to bring them in first')
})

test('says the release is unknown when the remote cannot be reached', async ($, on) => {
  repo(on, { isOffline: true })
  const ui = await open($)
  await shows(ui, /Released: unknown/)
  await shows(ui, /Could not reach the remote/)
})

test('offers no release for a project that was never released, and says why', async ($, on) => {
  const { toasts } = repo(on)
  const ui = await open($)
  await shows(ui, /Released: no releases here/)
  await hides(ui, /z release/)
  await ui.key({ key: 'z' })
  await hides(ui, /Press z again/)
  expect(toasts.join()).toContain('no releases yet')
})

test('z pressed twice starts the releaser agent', async ($, on) => {
  repo(on, { tag: 'v1.0.0' })
  const { types } = agents(on)
  const ui = await open($)
  await shows(ui, /1 commit since v1.0.0/)
  await ui.key({ key: 'z' })
  await shows(ui, /Press z again/)
  expect(types()).toEqual([])
  await ui.key({ key: 'z' })
  expect(types()).toEqual(['side-pane:releaser'])
})

test('offers no push and no release for a project that is only on this PC, and says why', async ($, on) => {
  const { did, toasts } = repo(on, { hasRemote: false, upstream: '', tag: 'v1.0.0' })
  const { types } = agents(on)
  const ui = await open($)
  await shows(ui, /Not pushed: not connected to GitHub/)
  await shows(ui, /1 commit since v1.0.0/)
  await shows(ui, /Next: nothing to do/)
  await hides(ui, /p push/)
  await hides(ui, /z release/)
  for (const key of ['p', 'p', 'z', 'z']) await ui.key({ key })
  expect(did('git push')).toEqual([])
  expect(types()).toEqual([])
  expect(toasts.join()).toContain('nowhere to push')
  expect(toasts.join()).toContain('nowhere to publish a release')
})

test('never releases from a branch', async ($, on) => {
  const { toasts } = repo(on, { tag: 'v1.0.0', branch: 'try', branches: ['main', 'try'], upstream: '', own: 1 })
  const { types } = agents(on)
  const ui = await open($)
  await hides(ui, /z release/)
  await ui.key({ key: 'z' })
  await ui.key({ key: 'z' })
  expect(types()).toEqual([])
  expect(toasts.join()).toContain('Releases are made only from main')
})

test('after the folder changes, a waiting push is dropped', async ($, on) => {
  const { did } = repo(on)
  let folder = 'D:\\x'
  on('session.cwd', () => ({ value: folder }))
  const ui = await open($)
  await ui.key({ key: 'p' })
  await shows(ui, /Press p again/)
  folder = 'D:\\y'
  await ui.key({ key: 'p' })
  expect(did('git push')).toEqual([])
})

test('c starts the committer and tells Claude that the person did it', async ($, on) => {
  repo(on, { status: ' M a.txt\0' })
  const { types, notes } = agents(on)
  const ui = await open($)
  await ui.key({ key: 'c' })
  expect(types()).toEqual(['side-pane:committer'])
  expect(notes.join()).toContain('pressed `c` in the side pane')
  await shows(ui, /An agent is committing/)
})

test('c with nothing to commit starts nothing and says why', async ($, on) => {
  const { toasts } = repo(on)
  const { types } = agents(on)
  const ui = await open($)
  await ui.key({ key: 'c' })
  expect(types()).toEqual([])
  expect(toasts.join()).toContain('Nothing to commit')
})

test('s has the reviewer check the changes, without files that look like secrets', async ($, on) => {
  const { ran } = repo(on, { status: ' M a.txt\0?? my-password.txt\0' })
  const { started, types } = agents(on)
  const ui = await open($)
  await ui.key({ key: 's' })
  expect(types()).toEqual(['side-pane:reviewer'])
  expect(started[0].prompt).toContain('a.txt')
  expect(started[0].prompt).not.toContain('my-password')
  expect(ran.some(l => l.includes(' diff HEAD ') && l.includes('*password*'))).toBe(true)
  await shows(ui, /reviewer agent is reading/)
  // Back on the list, the check goes on and does not hold up a commit.
  await ui.key({ key: 'q' })
  await shows(ui, /An agent is checking the changes/)
  await ui.key({ key: 'c' })
  expect(types()).toEqual(['side-pane:reviewer', 'side-pane:committer'])
})

test('u undoes the last commit only on the second press, and touches no files', async ($, on) => {
  const { did } = repo(on)
  const ui = await open($)
  await shows(ui, /u undo commit/)
  await ui.key({ key: 'u' })
  await shows(ui, /Press u again to undo the commit "Fix it"/)
  expect(did('git reset')).toEqual([])
  await ui.key({ key: 'u' })
  expect(did('git reset')).toEqual(['git reset -q --mixed bbb222'])
})

test('u keeps what was staged', async ($, on) => {
  const { did } = repo(on, { isStaged: true, status: 'M  a.txt\0' })
  const ui = await open($)
  await ui.key({ key: 'u' })
  await ui.key({ key: 'u' })
  expect(did('git reset')).toEqual(['git reset -q --soft bbb222'])
})

// Each of these commits must stay: [what is special about it, the repository, the reason shown].
const KEPT: [string, Partial<typeof START>, string][] = [
  ['pushed', { unpushed: '', ahead: 0 }, 'already on GitHub'],
  ['first', { parents: 'aaa111' }, 'very first commit'],
  ['merge', { parents: 'aaa111 bbb222 ccc333' }, 'joined two branches'],
]
for (const [name, over, why] of KEPT)
  test(`u refuses to undo a ${name} commit`, async ($, on) => {
    const { did, toasts } = repo(on, over)
    const ui = await open($)
    await hides(ui, /u undo commit/)
    await ui.key({ key: 'u' })
    await ui.key({ key: 'u' })
    expect(did('git reset')).toEqual([])
    expect(toasts.join()).toContain(why)
  })

test('b starts a branch, and q leaves without doing anything', async ($, on) => {
  const { did } = repo(on)
  const ui = await open($)
  await ui.key({ key: 'b' })
  await shows(ui, /> Start a new branch/)
  await ui.key({ key: 'q' })
  await hides(ui, /Start a new branch/)
  expect(did('git switch')).toEqual([])
  await ui.key({ key: 'b' })
  await ui.key({ key: 'return' })
  expect(did('git switch').length).toBe(1)
  expect(did('git switch')[0]).toMatch(/^git switch -q --no-track -c branch-\d{4}-\d\d-\d\d$/)
})

test('b goes back to a branch that was set aside, but not with uncommitted files', async ($, on) => {
  const { git, did, toasts } = repo(on, { branches: ['main', 'try'], setAside: 'try\t2 days ago', status: ' M a.txt\0' })
  const ui = await open($)
  await ui.key({ key: 'b' })
  await ui.key({ key: 'down' })
  await shows(ui, /> Go back to try/)
  await ui.key({ key: 'return' })
  expect(did('git switch')).toEqual([])
  expect(toasts.join()).toContain('Commit your changes first')
  git.status = ''
  await ui.key({ key: 'return' })
  expect(did('git switch')).toEqual(['git switch -q --no-guess --no-overwrite-ignore try'])
})

const SIDE = { branch: 'try', branches: ['main', 'try'], upstream: '', own: 2 }

test('a branch is merged only on the second Enter', async ($, on) => {
  const { did } = repo(on, SIDE)
  const ui = await open($)
  await shows(ui, /try \(2 commits not in main\)/)
  await shows(ui, /Not pushed: this branch is not on GitHub/)
  await shows(ui, /Next: b to keep/)
  await ui.key({ key: 'b' })
  await ui.key({ key: 'return' })
  await shows(ui, /Press Enter again to merge 2 commits/)
  // Moving away takes the question back.
  await ui.key({ key: 'down' })
  await hides(ui, /Press Enter again/)
  await ui.key({ key: 'up' })
  await ui.key({ key: 'return' })
  expect(did('git merge')).toEqual([])
  await ui.key({ key: 'return' })
  expect(did('git switch')).toEqual(['git switch -q --no-guess --no-overwrite-ignore main'])
  expect(did('git merge')).toEqual(['git merge -q --no-overwrite-ignore -m Merge try into main refs/heads/try'])
  expect(did('git push')).toEqual([])
})

test('a conflict stops the merge before anything is changed', async ($, on) => {
  const { did } = repo(on, { ...SIDE, conflict: true })
  const ui = await open($)
  await ui.key({ key: 'b' })
  await ui.key({ key: 'return' })
  await ui.key({ key: 'return' })
  await shows(ui, /Not merged/)
  expect([...did('git switch'), ...did('git merge ')]).toEqual([])
})

test('a branch with uncommitted files must be committed first', async ($, on) => {
  const { did, toasts } = repo(on, { ...SIDE, status: ' M a.txt\0' })
  const ui = await open($)
  await hides(ui, /b branch/)
  await ui.key({ key: 'b' })
  expect(toasts.join()).toContain('Commit your changes first')
  expect(did('git switch')).toEqual([])
})

test('in a narrow pane every key and the next step can still be read', async ($, on) => {
  repo(on, { status: ' M a.txt\0' })
  const ui = await open($, 28)
  for (const text of [/Branch: main/, /Next: c to commit/, /s check/, /c commit/, /u undo commit/, /b branch/]) await shows(ui, text)
})

test('@ on a Git row still copies the path, and types nothing into the prompt', async ($, on) => {
  repo(on, { status: ' M a.txt\0' })
  const copied: string[] = []
  const filled: any[] = []
  on('ui.copy', (_: any, e: any) => (copied.push(String(e.text)), { value: { isCopied: true } }))
  on('prompt.fill', (_: any, e: any) => (filled.push(e), { isFilled: true }))
  const ui = await open($)
  await ui.key({ key: '@' })
  expect(copied.length).toBe(1)
  expect(copied[0]).toMatch(/^@.*a\.txt$/)
  expect(filled).toEqual([])
})

test('? lists the keys of the Git tab, and q goes back to where the work stands', async ($, on) => {
  repo(on, { status: ' M a.txt\0' })
  const ui = await open($)
  await shows(ui, /\? keys/)
  await ui.key({ key: '?' })
  await shows(ui, /Keys of the Git tab/)
  await shows(ui, /undo commit: take back the last commit/)
  await hides(ui, /Branch: main/)
  await ui.key({ key: 'q' })
  await shows(ui, /Branch: main/)
  await hides(ui, /Keys of the Git tab/)
})

test('? also opens over the choices of b, and going back shows them again', async ($, on) => {
  const { did } = repo(on)
  const ui = await open($)
  await ui.key({ key: 'b' })
  await shows(ui, /Enter choose/)
  await ui.key({ key: '?' })
  await shows(ui, /Keys of the Git tab/)
  await ui.key({ key: '?' })
  await shows(ui, /Enter choose/)
  expect(did('git switch')).toEqual([])
  expect(did('git checkout')).toEqual([])
})

// Claude Code refuses a list that is too long as a whole, and the tab is then blank.
// A new repository can have thousands of files that were never committed.
test('thousands of uncommitted files show as a shortened list with the real count', async ($, on) => {
  const status = Array.from({ length: 3400 }, (_, i) => `?? _BACKUP/a-folder-with-a-long-name/another-folder/definition/pages/page-${String(i).padStart(4, '0')}.json\0`).join('')
  repo(on, { status })
  const { types } = agents(on)
  const ui = await open($)
  await shows(ui, /Committed: 3400 files not yet/)
  await shows(ui, /page-0000\.json/)
  await shows(ui, /^first \d+ of 3400 changed/)
  await ui.key({ key: 'c' })
  expect(types()).toEqual(['side-pane:committer'])
})

test('a very large file is cut to what can be shown, and q goes back to the same place in the list', async ($, on) => {
  repo(on, { status: Array.from({ length: 900 }, (_, i) => ` M f${String(i).padStart(3, '0')}.txt\0`).join('') })
  // Quotes and line breaks take two characters each on their way to the tab.
  const text = '"a" "b" "c"\n'.repeat(30_000)
  on('fs.stat', () => ({ value: { kind: 'file', size: text.length, mtimeMs: 1, isLink: false } }))
  on('fs.read', (_: any, e: any) => ({ value: text.slice(0, e.length ?? text.length) }))
  const ui = await open($)
  for (let i = 0; i < 30; i++) await ui.key({ key: 'down' })
  await shows(ui, /^f030\.txt/)
  await ui.key({ key: 'v' })
  await shows(ui, /f030\.txt · line 1-/)
  await ui.key({ key: 'end' })
  await shows(ui, /file cut here/)
  await ui.key({ key: 'q' })
  await shows(ui, /^f030\.txt/)
  await shows(ui, /Committed: 900 files not yet/)
})
