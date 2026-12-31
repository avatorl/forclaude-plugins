// Tests for the Explorer view of the Files tab: what it lists, where `@` puts a path,
// how it stays current, what the mouse wheel, `h` and `?` do, and how the filter
// (`/`) and the search (`f`) narrow the list. The tests of the Session view, which lists
// the folders Claude works in, are at the end.
// Run with: claude plugin test plugins/side-pane
import { expect, mock, test } from 'claude-code/testing'

// The session's folder in these tests.
const ROOT = 'D:\\proj'

// One item of a folder, as the file system reports it.
const file = (name: string) => ({ name, kind: 'file', size: 10, mtimeMs: 1, isLink: false })
const dir = (name: string) => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })
const link = (name: string) => ({ name, kind: 'other', size: 0, mtimeMs: 0, isLink: true })

// A made-up disk and prompt box. `tree` maps a folder's path to its items; `leads` says
// what each link leads to; `ignored` holds the names git ignores; `git.files` is what
// git lists as the project's files (null: the folder is not in a repository). Tests
// change them as they go, and read back what was typed into the prompt, copied, shown or run.
// `session.folders` is the engine's own list of added folders (undefined: it gives none).
const world = (on: any, tree: Record<string, any[]>, leads: Record<string, 'dir' | 'file'> = {}, env: Record<string, string> = {}) => {
  const box = { text: '', cursor: 0, isOpen: true }
  const ignored: string[] = []
  const git: { files: string[] | null } = { files: null }
  const session: { cwd: string; root: string; scratchpad?: string; transcript: string; folders: { path: string; source: string }[] | undefined } = { cwd: ROOT, root: ROOT, transcript: '', folders: [] }
  const filled: any[] = []
  const copied: string[] = []
  const toasts: string[] = []
  const ran: string[] = []
  const lists: string[] = []
  const clock = mock.clock(on)
  mock.env(on, env)
  mock.store(on, { autoOpen: false })
  on('session.cwd', () => ({ value: session.cwd }))
  on('session.info', () => ({ value: { transcriptPath: session.transcript, scratchpadDir: session.scratchpad } }))
  on('session.root', () => ({ value: session.root }))
  on('state.get', { plugin: 'engine', key: 'rules' }, () => ({ value: { value: session.folders && { rules: [], directories: session.folders }, version: 1 } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [{ id: 'files', title: 'Files', isShown: true, isFocused: true, isPlaced: true }] }))
  on('ui.toast', (_: any, e: any) => (toasts.push(String(e.text)), { value: undefined }))
  on('ui.copy', (_: any, e: any) => (copied.push(String(e.text)), { value: { isCopied: true } }))
  on('prompt.read', () => ({ value: { text: box.text, cursor: box.cursor } }))
  on('prompt.fill', (_: any, e: any) => (filled.push({ text: e.text, mode: e.mode }), { isFilled: box.isOpen }))
  // A folder that is not in the tree does not exist: listing it fails.
  on('fs.list', (_: any, e: any) => {
    lists.push(e.path)
    if (!tree[e.path]) throw new Error('fs.list failed: ENOENT')
    return { value: tree[e.path] }
  })
  // A link answers with what it leads to (a link named in no `leads` is broken); any
  // other path answers as the item the tree holds for it.
  on('fs.stat', (_: any, e: any) => {
    const kind = leads[e.path]
    if (kind) return { value: { kind, size: 0, mtimeMs: 0, isLink: true, version: 1 } }
    const cut = e.path.lastIndexOf('\\')
    const item = tree[e.path.slice(0, cut)]?.find(en => en.name === e.path.slice(cut + 1))
    if (!item || item.isLink) throw new Error('fs.stat failed: ENOENT')
    return { value: { kind: item.kind, size: 5000, mtimeMs: 1, isLink: false, version: 1 } }
  })
  // Only what the tests name exists: a folder of the tree, or a path in `leads`.
  on('fs.exists', (_: any, e: any) => ({ value: !!tree[e.path] || !!leads[e.path] }))
  // git ls-files answers with the project's files, and git check-ignore with the
  // ignored names among those it was given.
  on('process.run', (_: any, e: any) => {
    ran.push(e.argv.join(' '))
    if (e.argv.includes('ls-files') && git.files) return { value: { exitCode: 0, stdout: git.files.join('\u0000') + '\u0000', stderr: '', isStdoutTruncated: false } }
    if (!e.argv.includes('check-ignore')) return { value: { exitCode: 1, stdout: '', stderr: '' } }
    const asked = String(e.init?.stdin ?? '').split('\u0000').filter(Boolean)
    const hits = asked.filter(p => ignored.includes(p.replace(/\/$/, '')))
    return { value: { exitCode: hits.length > 0 ? 0 : 1, stdout: hits.join('\u0000'), stderr: '' } }
  })
  return { box, ignored, git, session, filled, copied, toasts, ran, lists, clock, tree }
}

// The Files tab as the terminal draws it, in a pane of this size.
const open = async ($: any, cols = 60, rows = 0) => {
  const ui: any = await $.ui.mount({ plugin: 'side-pane', component: 'Pane', requestId: 'files', surface: 'terminal', props: { bodyColumns: cols, scroll: { bodyRows: rows || 40, bodyColumns: cols } } } as any)
  if (rows > 0) await ui.resize({ columns: cols, rows })
  return ui
}

const finds = async (ui: any, text: RegExp) => (await ui.findAll({ text, in: 'files' })).length > 0
const shows = async (ui: any, text: RegExp) => expect([String(text), await finds(ui, text)]).toEqual([String(text), true])
const hides = async (ui: any, text: RegExp) => expect([String(text), await finds(ui, text)]).toEqual([String(text), false])
// The text of the selected row (the one drawn with "> " in front).
const selected = async (ui: any) => {
  const rows: any[] = await ui.findAll({ type: 'Box', text: /^> /, in: 'files' })
  return String(rows.at(-1)?.text ?? '').replace(/^> /, '')
}
// The names of the rows drawn, top to bottom (folders end in "/"). Only a row has a
// key: the box around the whole list, which shows the same text, has none.
const drawn = async (ui: any) =>
  (await ui.findAll({ type: 'Box', text: /^(> | {2})\S/, in: 'files' }))
    .filter((r: any) => r.key !== undefined)
    .map((r: any) => String(r.text).slice(2))
    .filter((t: string) => !t.startsWith('▶') && t !== '../')
// Presses the down key until the named row is selected.
const select = async (ui: any, name: string) => {
  for (let i = 0; i < 50 && (await selected(ui)) !== name; i++) await ui.key({ key: 'down' })
  expect(await selected(ui)).toBe(name)
}
// Types a text into the pane, one key at a time.
const type = async (ui: any, text: string) => {
  for (const ch of text) await ui.key({ key: ch })
}
// One turn of the mouse wheel over the Files tab, as the engine reports it.
const wheel = ($: any, by: number) =>
  $.ui.scroll({ component: 'Pane', requestId: 'files', offset: Math.max(0, by), by, bodyRows: 12, contentRows: 12, origin: { kind: 'person' } })

const TREE = () => ({
  [ROOT]: [file('zeta.txt'), dir('src'), file('README.md'), dir('docs'), file('My Notes.md')],
  [`${ROOT}\\src`]: [file('app.ts')],
  [`${ROOT}\\docs`]: [],
})

test('lists folders first, then files, A to Z, with the count', async ($, on) => {
  world(on, TREE())
  const ui = await open($)
  expect(await drawn(ui)).toEqual(['docs/', 'src/', 'My Notes.md', 'README.md', 'zeta.txt'])
  await shows(ui, /^5 items$/)
  await shows(ui, /^D:\\proj$/)
})

test('@ types the path into the prompt box at the cursor, not the clipboard', async ($, on) => {
  const { filled, copied, toasts } = world(on, TREE())
  const ui = await open($)
  await select(ui, 'README.md')
  await ui.key({ key: '@' })
  expect(filled).toEqual([{ text: '@README.md ', mode: 'insert' }])
  expect(copied).toEqual([])
  expect(toasts.join()).toContain('Added @README.md to the prompt')
})

test('@ puts a space before the path when the draft does not end in one, and quotes a path with a space', async ($, on) => {
  const { box, filled } = world(on, TREE())
  box.text = 'look at'
  box.cursor = 7
  const ui = await open($)
  await select(ui, 'My Notes.md')
  await ui.key({ key: '@' })
  expect(filled).toEqual([{ text: ' @"My Notes.md" ', mode: 'insert' }])
})

test('@ on a file in a subfolder gives the path from the session folder, and on a folder ends in a slash', async ($, on) => {
  const { filled } = world(on, TREE())
  const ui = await open($)
  await select(ui, 'src/')
  await ui.key({ key: '@' })
  await ui.key({ key: 'return' })
  await select(ui, 'app.ts')
  await ui.key({ key: '@' })
  expect(filled.map(f => f.text)).toEqual(['@src/ ', '@src/app.ts '])
})

test('@ falls back to the clipboard when the prompt box does not take the text', async ($, on) => {
  const { box, copied, toasts } = world(on, TREE())
  box.isOpen = false
  const ui = await open($)
  await select(ui, 'zeta.txt')
  await ui.key({ key: '@' })
  expect(copied).toEqual(['@zeta.txt'])
  expect(toasts.join()).toContain('Copied @zeta.txt')
})

test('r reads the folder again', async ($, on) => {
  const { tree } = world(on, TREE())
  const ui = await open($)
  tree[ROOT]!.push(file('new.txt'))
  await hides(ui, /new\.txt/)
  await ui.key({ key: 'r' })
  await shows(ui, /new\.txt/)
})

test('the timer shows a new file within 5 seconds, and the selection stays on the same file', async ($, on) => {
  const { tree, clock } = world(on, TREE())
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  const ui = await open($)
  await select(ui, 'README.md')
  tree[ROOT]!.push(file('Alpha.md'), dir('assets'))
  await clock.advance(5000)
  await shows(ui, /Alpha\.md/)
  await shows(ui, /assets\//)
  expect(await selected(ui)).toBe('README.md')
})

test('the timer lists the folder once per turn and leaves an unchanged folder alone', async ($, on) => {
  const { lists, clock } = world(on, TREE())
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await open($)
  const before = lists.length
  await clock.advance(5000)
  await clock.advance(5000)
  expect(lists.length - before).toBe(2)
})

test('what git ignores and names that start with a dot are hidden at the start, and h shows and hides them', async ($, on) => {
  const { ignored, ran } = world(on, { [ROOT]: [dir('.git'), dir('node_modules'), dir('src'), file('.editorconfig'), file('debug.log'), file('app.ts')] })
  ignored.push('node_modules', 'debug.log')
  const ui = await open($)
  expect(await drawn(ui)).toEqual(['src/', 'app.ts'])
  await shows(ui, /2 items · 4 hidden \(h shows them\)/)
  await ui.key({ key: 'h' })
  await shows(ui, /^6 items$/)
  await shows(ui, /node_modules\//)
  // While everything is shown, git is not asked what it ignores.
  const asked = ran.filter(l => l.includes('check-ignore')).length
  await ui.key({ key: 'r' })
  expect(ran.filter(l => l.includes('check-ignore')).length).toBe(asked)
  await ui.key({ key: 'h' })
  expect(await drawn(ui)).toEqual(['src/', 'app.ts'])
})

test('a junction is marked with an arrow, and Enter goes into it', async ($, on) => {
  world(on, { [ROOT]: [link('shared'), link('gone'), link('pointer.txt'), file('a.txt')], [`${ROOT}\\shared`]: [file('inside.txt')] }, { [`${ROOT}\\shared`]: 'dir', [`${ROOT}\\pointer.txt`]: 'file' })
  const ui = await open($)
  expect(await drawn(ui)).toEqual(['shared/ →', 'a.txt', 'gone → ?', 'pointer.txt →'])
  await select(ui, 'shared/ →')
  await ui.key({ key: 'return' })
  await shows(ui, /inside\.txt/)
  await shows(ui, /D:\\proj\\shared/)
})

test('a folder with more than 500 items says how many there are', async ($, on) => {
  world(on, { [ROOT]: Array.from({ length: 600 }, (_, i) => file(`f${String(i).padStart(3, '0')}.txt`)) })
  const ui = await open($)
  await shows(ui, /500 of 600 items/)
})

test('a large file can be viewed from a folder with many long names, and q goes back to the same file', async ($, on) => {
  world(on, { [ROOT]: Array.from({ length: 500 }, (_, i) => file(`${String(i).padStart(3, '0')}-${'long-name-'.repeat(20)}.txt`)) })
  on('fs.read', () => ({ value: 'a "quoted" line\n'.repeat(10_000) }))
  const ui = await open($, 60, 20)
  await shows(ui, /\d+ of 500 items/)
  for (let i = 0; i < 40; i++) await ui.key({ key: 'down' })
  const before = await selected(ui)
  await ui.key({ key: 'v' })
  await shows(ui, /line 1-/)
  await ui.key({ key: 'end' })
  await shows(ui, /file cut here/)
  await ui.key({ key: 'q' })
  expect(await selected(ui)).toBe(before)
})

test('a long file name keeps its extension', async ($, on) => {
  world(on, { [ROOT]: [file('a-very-long-file-name-for-a-narrow-pane.component.tsx')] })
  const ui = await open($, 30)
  await shows(ui, /^a-very-long-file-na…ent\.tsx$/)
})

test('a deleted folder falls back to the session folder', async ($, on) => {
  const { tree } = world(on, TREE())
  const ui = await open($)
  await select(ui, 'src/')
  await ui.key({ key: 'return' })
  await shows(ui, /app\.ts/)
  delete tree[`${ROOT}\\src`]
  tree[ROOT] = tree[ROOT]!.filter(en => en.name !== 'src')
  await ui.key({ key: 'r' })
  await shows(ui, /README\.md/)
  await hides(ui, /src\//)
})

test('? lists the keys, and q goes back to the list', async ($, on) => {
  world(on, TREE())
  const ui = await open($)
  await ui.key({ key: '?' })
  await shows(ui, /Keys of the Files tab/)
  await shows(ui, /put @path into the prompt box/)
  await hides(ui, /README\.md/)
  await ui.key({ key: 'q' })
  await shows(ui, /README\.md/)
  await hides(ui, /put @path into the prompt box/)
})

test('the mouse wheel scrolls the list, and the selection stays in view', async ($, on) => {
  const { lists } = world(on, { [ROOT]: Array.from({ length: 30 }, (_, i) => file(`f${String(i).padStart(2, '0')}.txt`)) })
  const ui = await open($, 60, 12)
  await shows(ui, /f00\.txt/)
  const before = lists.length
  await wheel($, 5)
  await hides(ui, /f00\.txt/)
  await shows(ui, /f09\.txt/)
  expect(await selected(ui)).toBe('f04.txt')
  // Scrolling reads nothing from the disk.
  expect(lists.length).toBe(before)
  await wheel($, -5)
  await shows(ui, /f00\.txt/)
})

test('the mouse wheel scrolls a file being viewed', async ($, on) => {
  world(on, { [ROOT]: [file('long.txt')] })
  on('fs.read', () => ({ value: Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join('\n') }))
  const ui = await open($, 60, 12)
  await select(ui, 'long.txt')
  await ui.key({ key: 'v' })
  await shows(ui, /line 1$/)
  await wheel($, 3)
  await hides(ui, /line 1$/)
  await shows(ui, /line 4$/)
})

test('? over a file being viewed lists the keys, and going back returns to the same line', async ($, on) => {
  world(on, { [ROOT]: [file('long.txt')] })
  on('fs.read', () => ({ value: Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join('\n') }))
  const ui = await open($, 60, 12)
  await select(ui, 'long.txt')
  await ui.key({ key: 'v' })
  await ui.key({ key: 'down' })
  await ui.key({ key: 'down' })
  await shows(ui, /line 3$/)
  await hides(ui, /line 2$/)
  await ui.key({ key: '?' })
  await shows(ui, /Keys of the Files tab/)
  await ui.key({ key: 'q' })
  await shows(ui, /line 3$/)
  await hides(ui, /line 2$/)
  await hides(ui, /Keys of the Files tab/)
})

test('/ narrows the folder as you type, without reading the disk, and the letters run no key', async ($, on) => {
  const { lists, ran, filled } = world(on, TREE())
  const ui = await open($)
  const before = lists.length
  const asked = ran.length
  await ui.key({ key: '/' })
  await type(ui, 'rh@v')
  // "h", "r", "@" and "v" went into the text: nothing was hidden, viewed or typed into the prompt.
  await shows(ui, /Filter: rh@v▌ · 0 of 5 items/)
  await shows(ui, /No name in this folder contains "rh@v"/)
  expect(filled).toEqual([])
  expect(ran.length).toBe(asked)
  for (let i = 0; i < 3; i++) await ui.key({ key: 'backspace' })
  await type(ui, 'e')
  expect(await drawn(ui)).toEqual(['README.md'])
  await shows(ui, /Filter: re▌ · 1 of 5 items/)
  expect(lists.length).toBe(before)
})

test('a filter matches every word in any order and whatever the case', async ($, on) => {
  world(on, TREE())
  const ui = await open($)
  await ui.key({ key: '/' })
  await type(ui, 'MD notes')
  expect(await drawn(ui)).toEqual(['My Notes.md'])
})

test('Enter keeps the filtered list for the usual keys, and Backspace shows everything again', async ($, on) => {
  const { filled } = world(on, TREE())
  const ui = await open($)
  await ui.key({ key: '/' })
  await type(ui, 'md')
  await ui.key({ key: 'return' })
  await shows(ui, /Filter: md · 2 of 5 items/)
  expect(await drawn(ui)).toEqual(['My Notes.md', 'README.md'])
  await select(ui, 'README.md')
  await ui.key({ key: '@' })
  expect(filled).toEqual([{ text: '@README.md ', mode: 'insert' }])
  await ui.key({ key: 'backspace' })
  expect(await drawn(ui)).toEqual(['docs/', 'src/', 'My Notes.md', 'README.md', 'zeta.txt'])
  await hides(ui, /Filter:/)
})

test('Backspace on an empty filter leaves it, and going into a folder clears it', async ($, on) => {
  world(on, TREE())
  const ui = await open($)
  await ui.key({ key: '/' })
  await shows(ui, /Filter: ▌/)
  await ui.key({ key: 'backspace' })
  await hides(ui, /Filter:/)
  await ui.key({ key: '/' })
  await type(ui, 'sr')
  await ui.key({ key: 'return' })
  await select(ui, 'src/')
  await ui.key({ key: 'return' })
  expect(await drawn(ui)).toEqual(['app.ts'])
  await hides(ui, /Filter:/)
})

test('a filter finds a name beyond the first 500 of a large folder', async ($, on) => {
  world(on, { [ROOT]: [...Array.from({ length: 600 }, (_, i) => file(`f${String(i).padStart(4, '0')}.txt`)), file('zz-last.md')] })
  const ui = await open($)
  await shows(ui, /500 of 601 items/)
  await ui.key({ key: '/' })
  await type(ui, 'zz')
  expect(await drawn(ui)).toEqual(['zz-last.md'])
  await shows(ui, /Filter: zz▌ · 1 of 601 items/)
})

test('f finds a file anywhere in the project from the list git gives, names first', async ($, on) => {
  const { git, ran } = world(on, TREE())
  git.files = ['README.md', 'src/app.ts', 'src/deep/app-helper.ts', 'app/readme.txt', 'docs/guide.md']
  const ui = await open($)
  await ui.key({ key: 'f' })
  await shows(ui, /Type part of a file name or of its path/)
  await type(ui, 'app')
  // The two files named app… come before the one that only lies in a folder named app.
  expect(await drawn(ui)).toEqual(['src/app.ts', 'src/deep/app-helper.ts', 'app/readme.txt'])
  await shows(ui, /Find: app▌ · 3 matches/)
  // The list of files was asked for once, not once per letter.
  expect(ran.filter(r => r.includes('ls-files')).length).toBe(1)
  expect(ran.find(r => r.includes('ls-files'))).toContain('--exclude-standard')
})

test('Enter on a found file shows its folder with the file selected, and closes the search', async ($, on) => {
  const { git } = world(on, { ...TREE(), [`${ROOT}\\src`]: [file('aaa.ts'), file('app.ts')] })
  git.files = ['README.md', 'src/aaa.ts', 'src/app.ts']
  const ui = await open($)
  await ui.key({ key: 'f' })
  await type(ui, 'app')
  await ui.key({ key: 'return' })
  await shows(ui, /Find: app · 1 match$/)
  await ui.key({ key: 'return' })
  await hides(ui, /Find:/)
  await shows(ui, /^2 items$/)
  await shows(ui, /^D:\\proj\\src$/)
  expect(await selected(ui)).toBe('app.ts')
})

test('@ and v work on a found file with its path from the session folder', async ($, on) => {
  const { git, filled } = world(on, TREE())
  git.files = ['README.md', 'src/app.ts']
  on('fs.read', () => ({ value: 'export const app = 1' }))
  const ui = await open($)
  await ui.key({ key: 'f' })
  await type(ui, 'app')
  await ui.key({ key: 'return' })
  await ui.key({ key: '@' })
  expect(filled).toEqual([{ text: '@src/app.ts ', mode: 'insert' }])
  await ui.key({ key: 'v' })
  await shows(ui, /export const app = 1/)
  await ui.key({ key: 'q' })
  // The search is still there when the viewer closes.
  await shows(ui, /Find: app · 1 match$/)
})

test('Backspace closes a search and shows the folder again', async ($, on) => {
  const { git } = world(on, TREE())
  git.files = ['README.md', 'src/app.ts']
  const ui = await open($)
  await ui.key({ key: 'f' })
  await type(ui, 'zzz')
  await shows(ui, /No file matches "zzz"/)
  await ui.key({ key: 'return' })
  await ui.key({ key: 'backspace' })
  await hides(ui, /Find:/)
  expect(await drawn(ui)).toEqual(['docs/', 'src/', 'My Notes.md', 'README.md', 'zeta.txt'])
})

test('outside a git repository f reads the folders itself, skipping dot folders and node_modules', async ($, on) => {
  world(on, {
    [ROOT]: [dir('src'), dir('.git'), dir('node_modules'), file('README.md')],
    [`${ROOT}\\src`]: [file('app.ts')],
    [`${ROOT}\\.git`]: [file('app-config')],
    [`${ROOT}\\node_modules`]: [file('app.js')],
  })
  const ui = await open($)
  await ui.key({ key: 'f' })
  await type(ui, 'app')
  expect(await drawn(ui)).toEqual(['src/app.ts'])
})

test('a message naming a file the search did not list is not acted on', async ($, on) => {
  const { git, filled, copied } = world(on, TREE())
  git.files = ['README.md']
  const reads: string[] = []
  on('fs.read', (_: any, e: any) => (reads.push(e.path), { value: 'secret' }))
  const ui = await open($)
  await ui.key({ key: 'f' })
  await type(ui, 'read')
  await ui.post({ refFound: '../secret.txt' })
  await ui.post({ viewFound: 'C:/Windows/win.ini' })
  await ui.post({ jump: '../../elsewhere/x.txt' })
  await ui.post({ focusFound: '../secret.txt' })
  expect(filled).toEqual([])
  expect(copied).toEqual([])
  expect(reads).toEqual([])
  await hides(ui, /secret/)
  // The search is still showing the session's own file.
  expect(await drawn(ui)).toEqual(['README.md'])
})

test('a double click into a folder while a filter is being typed ends the filter', async ($, on) => {
  world(on, TREE())
  const ui = await open($, 60, 14)
  await ui.key({ key: '/' })
  await type(ui, 'sr')
  expect(await drawn(ui)).toEqual(['src/'])
  // The first row of the list is under the views' names and the folder's path.
  await ui.pointer({ type: 'down', x: 3, y: 2, button: 'left' })
  await ui.pointer({ type: 'down', x: 3, y: 2, button: 'left' })
  expect(await drawn(ui)).toEqual(['app.ts'])
  await hides(ui, /Filter:/)
})

test('r while a search is showing reads the list of files again', async ($, on) => {
  const { git, ran } = world(on, TREE())
  git.files = ['README.md']
  const ui = await open($)
  await ui.key({ key: 'f' })
  await type(ui, 'new')
  await ui.key({ key: 'return' })
  await shows(ui, /No file matches "new"/)
  git.files = ['README.md', 'src/new-file.ts']
  await ui.key({ key: 'r' })
  expect(await drawn(ui)).toEqual(['src/new-file.ts'])
  expect(ran.filter(r => r.includes('ls-files')).length).toBe(2)
})

test('a filter stays applied when the folder changes on disk, and the timer shows the new match', async ($, on) => {
  const { tree, clock } = world(on, TREE())
  const ui = await open($)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await ui.key({ key: '/' })
  await type(ui, 'md')
  await ui.key({ key: 'return' })
  expect(await drawn(ui)).toEqual(['My Notes.md', 'README.md'])
  tree[ROOT]!.push(file('added.md'), file('other.txt'))
  await clock.advance(5000)
  expect(await drawn(ui)).toEqual(['added.md', 'My Notes.md', 'README.md'])
  await shows(ui, /Filter: md · 3 of 7 items/)
})

test('in a narrow pane the Explorer shows every key hint on more lines instead of cutting them', async ($, on) => {
  world(on, TREE())
  const ui = await open($, 34, 20)
  await shows(ui, /\? keys/)
  await shows(ui, /f find/)
  await shows(ui, /\/ filter/)
  await shows(ui, /Backspace up/)
})

// All text the Files tab draws, one drawn line per item, top to bottom.
const textLines = async (ui: any): Promise<string[]> => (await ui.findAll({ type: 'Text', in: 'files' })).map((t: any) => String(t.text))

test('the folder being shown stands above the list, wrapped instead of cut, and clicks still hit the right row', async ($, on) => {
  const deep = `${ROOT}\\a-folder-with-a-long-name\\another-long-folder-name`
  world(on, {
    [ROOT]: [dir('a-folder-with-a-long-name')],
    [`${ROOT}\\a-folder-with-a-long-name`]: [dir('another-long-folder-name')],
    [deep]: [file('one.txt'), file('two.txt')],
  })
  const ui = await open($, 34, 24)
  for (const name of ['a-folder-with-a-long-name/', 'another-long-folder-name/']) {
    await select(ui, name)
    await ui.key({ key: 'return' })
  }
  // The three lines of the path come right before the row that opens the session folder.
  const lines = await textLines(ui)
  const at = lines.indexOf('D:\\proj\\')
  expect(lines.slice(at, at + 3)).toEqual(['D:\\proj\\', 'a-folder-with-a-long-name\\', 'another-long-folder-name'])
  expect(lines.slice(at + 3).join(' ')).toContain('Open session folder')
  // Row 0 has the views, rows 1 to 3 the path, 4 "Open session folder", 5 "..", 6 one.txt.
  await ui.pointer({ type: 'down', x: 3, y: 6, button: 'left' })
  expect(await selected(ui)).toBe('one.txt')
  // A click on the path changes nothing.
  await ui.pointer({ type: 'down', x: 3, y: 2, button: 'left' })
  expect(await selected(ui)).toBe('one.txt')
})

test('a search names the session folder, because that is where it looks', async ($, on) => {
  const { git } = world(on, TREE())
  git.files = ['README.md']
  const ui = await open($)
  await select(ui, 'src/')
  await ui.key({ key: 'return' })
  await shows(ui, /^D:\\proj\\src$/)
  await ui.key({ key: 'f' })
  await shows(ui, /^D:\\proj$/)
  await ui.key({ key: 'backspace' })
  await shows(ui, /^D:\\proj\\src$/)
})

// Goes from the Explorer to the Session view.
const toSession = async (ui: any) => {
  await ui.key({ key: 'right' })
  await shows(ui, /\[Session\]/)
}

test('the Session view lists the main folder once, then the added ones with where they came from', async ($, on) => {
  const { session } = world(on, TREE())
  // The engine names the main folder too, with other slashes, and one folder twice.
  session.folders = [
    { path: 'd:/PROJ/', source: 'session' },
    { path: 'E:/shared/docs', source: 'session' },
    { path: 'D:\\', source: 'cli' },
    { path: 'E:\\shared\\docs', source: 'project' },
    { path: 'E:\\new', source: 'a-source-of-a-later-version' },
  ]
  const ui = await open($)
  await toSession(ui)
  const lines = (await textLines(ui)).filter(l => /^(> | {2})\S/.test(l))
  expect(lines).toEqual(['> D:\\proj', '  main folder', '  E:\\shared\\docs', '  added in this session', '  D:\\', '  added at the start with --add-dir', '  E:\\new', '  added'])
  await shows(ui, /^4 folders$/)
  await hides(ui, /Open session folder/)
})

test('the Session view says when Claude Code gives no list of folders', async ($, on) => {
  const { session } = world(on, TREE())
  session.folders = undefined
  const ui = await open($, 100)
  await toSession(ui)
  await shows(ui, /does not say here whether other folders were added/)
  await shows(ui, /^1 folder$/)
})

test('left and right, and a click on a name, switch between the two views', async ($, on) => {
  world(on, TREE())
  const ui = await open($)
  await shows(ui, /\[Explorer\]/)
  await hides(ui, /Changes/)
  await ui.key({ key: 'left' })
  await shows(ui, /\[Explorer\]/)
  await ui.key({ key: 'right' })
  await ui.key({ key: 'right' })
  await shows(ui, /\[Session\]/)
  await ui.key({ key: 'left' })
  await shows(ui, /\[Explorer\]/)
  // The names stand at columns 0 and 11.
  for (const [x, name] of [[12, 'Session'], [3, 'Explorer'], [19, 'Session']] as const) {
    await ui.pointer({ type: 'down', x, y: 0, button: 'left' })
    await shows(ui, new RegExp(`\\[${name}\\]`))
  }
})

test('@ in the Session view gives a full path, or one from the session folder for a folder inside it', async ($, on) => {
  const { session, filled } = world(on, TREE())
  session.folders = [{ path: 'D:\\', source: 'session' }, { path: 'E:\\My Docs', source: 'session' }, { path: `${ROOT}\\src`, source: 'session' }]
  const ui = await open($)
  await toSession(ui)
  for (let i = 0; i < 4; i++) {
    await ui.key({ key: '@' })
    await ui.key({ key: 'down' })
  }
  expect(filled.map(f => f.text)).toEqual(['@D:/proj/ ', '@D:/ ', '@"E:/My Docs/" ', '@src/ '])
})

test('Enter browses an added folder in the Explorer, never above it, and the main folder leads back', async ($, on) => {
  const { session, git, filled, ran } = world(on, { ...TREE(), 'E:\\docs': [dir('2026'), file('plan.md')], 'E:\\docs\\2026': [file('q1.md')] })
  session.folders = [{ path: 'E:/docs', source: 'session' }]
  const ui = await open($)
  await toSession(ui)
  await ui.key({ key: 'down' })
  await ui.key({ key: 'return' })
  await shows(ui, /\[Explorer\]/)
  await shows(ui, /^E:\\docs$/)
  expect(await drawn(ui)).toEqual(['2026/', 'plan.md'])
  // At its top, Backspace goes nowhere; in a subfolder it goes up.
  await ui.key({ key: 'backspace' })
  await shows(ui, /^E:\\docs$/)
  await select(ui, '2026/')
  await ui.key({ key: 'return' })
  await shows(ui, /^E:\\docs\\2026$/)
  await select(ui, 'q1.md')
  await ui.key({ key: '@' })
  await ui.key({ key: 'backspace' })
  await shows(ui, /^E:\\docs$/)
  // A search looks through that folder too.
  git.files = ['2026/q1.md', 'plan.md']
  await ui.key({ key: 'f' })
  await type(ui, 'q1')
  await ui.key({ key: 'return' })
  await ui.key({ key: '@' })
  expect(filled.map(f => f.text)).toEqual(['@E:/docs/2026/q1.md ', '@E:/docs/2026/q1.md '])
  await ui.key({ key: 'return' })
  await shows(ui, /^E:\\docs\\2026$/)
  // The top row opens the added folder, not the session's.
  await ui.key({ key: 'home' })
  await shows(ui, /Open top folder in Total Commander/)
  await ui.key({ key: 'return' })
  expect(ran.at(-1)).toBe('explorer.exe E:\\docs')
  await toSession(ui)
  await ui.key({ key: 'return' })
  await shows(ui, /^D:\\proj$/)
  await shows(ui, /Open session folder in Total Commander/)
})

test('an added folder stays in the Explorer after a cd, and is left when it is no longer part of the session', async ($, on) => {
  const { session, clock } = world(on, { ...TREE(), 'E:\\docs': [file('plan.md')] })
  session.folders = [{ path: 'E:\\docs', source: 'session' }]
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  const ui = await open($)
  await toSession(ui)
  await ui.key({ key: 'down' })
  await ui.key({ key: 'return' })
  session.cwd = `${ROOT}\\src`
  await clock.advance(5000)
  await shows(ui, /^E:\\docs$/)
  session.folders = []
  await clock.advance(5000)
  await shows(ui, /^D:\\proj\\src$/)
})

test('the Session view shows the current folder only when a cd moved it, within 5 seconds', async ($, on) => {
  const { session, clock } = world(on, TREE())
  session.folders = [{ path: `${ROOT}/docs`, source: 'session' }]
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  const ui = await open($, 100)
  await toSession(ui)
  await hides(ui, /current folder/)
  session.cwd = `${ROOT}\\src`
  await clock.advance(5000)
  await shows(ui, /^ {2}D:\\proj\\src$/)
  await shows(ui, /current folder: Claude's commands run here now$/)
  await shows(ui, /^3 folders$/)
  // In a folder that was also added, there is one row that says both.
  session.cwd = `${ROOT}\\docs`
  await clock.advance(5000)
  await shows(ui, /run here now \(added in this session\)$/)
  await shows(ui, /^2 folders$/)
})

test('the Session view lists the scratchpad, the transcript and the audit log, when they are there', async ($, on) => {
  const leads: Record<string, 'dir' | 'file'> = { 'T:\\pad': 'dir', 'C:\\t\\s1.jsonl': 'file' }
  const { session, ran, filled, clock } = world(on, { ...TREE(), 'T:\\pad': [file('note.txt')] }, leads, { USERPROFILE: 'C:\\me' })
  on('session.id', () => ({ value: 's1' }))
  session.scratchpad = 'T:\\pad'
  session.transcript = 'C:\\t\\s1.jsonl'
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  const ui = await open($, 100)
  await toSession(ui)
  await shows(ui, /^2 folders · 1 file$/)
  await hides(ui, /audit log/)
  // The log is made with its first entry, and then shows up by itself.
  const now = new Date()
  const log = `C:\\me\\.claude\\audit\\${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}\\s1.log`
  leads[log.replace('C:\\me\\.claude\\audit\\', 'C:\\me/.claude/audit/').replace('\\s1.log', '/s1.log')] = 'file'
  leads[log] = 'file'
  await clock.advance(5000)
  await shows(ui, /^2 folders · 2 files$/)
  await shows(ui, /audit log of this session/)
  // Enter opens a file, `o` shows it in its folder, `@` names it without a slash.
  await ui.key({ key: 'end' })
  await ui.key({ key: 'return' })
  await ui.key({ key: 'o' })
  await ui.key({ key: '@' })
  await ui.key({ key: 'up' })
  await ui.key({ key: 'return' })
  expect(ran.filter(r => r.startsWith('explorer.exe'))).toEqual([`explorer.exe ${log}`, `explorer.exe /select,${log}`, 'explorer.exe C:\\t\\s1.jsonl'])
  expect(filled.map(f => f.text)).toEqual([`@${log.replace(/\\/g, '/')} `])
  // The scratchpad is a folder: Enter browses it.
  await ui.key({ key: 'up' })
  await ui.key({ key: 'return' })
  await shows(ui, /^T:\\pad$/)
  expect(await drawn(ui)).toEqual(['note.txt'])
})

test('o opens a folder in Total Commander, a double click browses it, and one that is gone is explained', async ($, on) => {
  const { session, ran, toasts } = world(on, { ...TREE(), 'E:\\docs': [file('plan.md')] })
  session.folders = [{ path: 'E:/docs', source: 'session' }, { path: 'F:\\gone', source: 'session' }]
  const ui = await open($, 60, 30)
  await toSession(ui)
  await ui.key({ key: 'end' })
  await ui.key({ key: 'o' })
  expect(ran.filter(r => r.startsWith('explorer.exe'))).toEqual([])
  expect(toasts.join()).toContain('F:\\gone could not be opened')
  await ui.key({ key: 'up' })
  await ui.key({ key: 'o' })
  expect(ran.filter(r => r.startsWith('explorer.exe'))).toEqual(['explorer.exe E:\\docs'])
  // Each row takes a blank line, its path and what it is: E:\docs is on lines 4 to 6.
  await ui.pointer({ type: 'down', x: 3, y: 5, button: 'left' })
  await ui.pointer({ type: 'down', x: 3, y: 5, button: 'left' })
  await shows(ui, /^E:\\docs$/)
  expect(await drawn(ui)).toEqual(['plan.md'])
})

test('a message naming a folder that is not in the session is not acted on', async ($, on) => {
  const { ran, filled, copied } = world(on, TREE(), { 'C:\\Windows': 'dir' })
  const ui = await open($)
  await ui.post({ openPlace: 'C:\\Windows' })
  await ui.post({ openPlace: 'C:\\Windows', focus: true })
  await ui.post({ refPlace: 'C:\\Windows' })
  expect([ran.filter(r => r.startsWith('explorer.exe')), filled, copied]).toEqual([[], [], []])
  await shows(ui, /^D:\\proj$/)
})

test('in a small pane long folders wrap, and the selected one is always in sight', async ($, on) => {
  const { session } = world(on, TREE())
  session.folders = Array.from({ length: 6 }, (_, i) => ({ path: `E:\\a-rather-long-folder-name\\project-number-${i}`, source: 'session' }))
  const ui = await open($, 34, 14)
  await toSession(ui)
  await hides(ui, /project-number-5/)
  await ui.key({ key: 'end' })
  await shows(ui, /^> E:\\a-rather-long-folder-name\\$/)
  await shows(ui, /^ {2}project-number-5$/)
  await hides(ui, /D:\\proj/)
  await wheel($, -3)
  await ui.key({ key: 'home' })
  await shows(ui, /^> D:\\proj$/)
  await shows(ui, /\? keys/)
})

test('Enter on a found file that is hidden shows the hidden names, with the file selected', async ($, on) => {
  const { git } = world(on, { [ROOT]: [dir('.github'), file('.editorconfig'), file('app.ts')] })
  git.files = ['.editorconfig', 'app.ts']
  const ui = await open($)
  await ui.key({ key: 'f' })
  await type(ui, 'app')
  await ui.key({ key: 'return' })
  await ui.key({ key: 'return' })
  // An ordinary file changes nothing about what is hidden.
  expect(await drawn(ui)).toEqual(['app.ts'])
  await ui.key({ key: 'f' })
  await type(ui, 'editorc')
  await ui.key({ key: 'return' })
  await ui.key({ key: 'return' })
  expect(await drawn(ui)).toEqual(['.github/', '.editorconfig', 'app.ts'])
  expect(await selected(ui)).toBe('.editorconfig')
})

test('a filter that finds nothing says that hidden names were left out', async ($, on) => {
  world(on, { [ROOT]: [file('.editorconfig'), file('app.ts')] })
  const ui = await open($, 100)
  await ui.key({ key: '/' })
  await type(ui, 'editor')
  await shows(ui, /Hidden names \(1\) were not looked at/)
  await ui.key({ key: 'return' })
  await ui.key({ key: 'h' })
  expect(await drawn(ui)).toEqual(['.editorconfig'])
})
