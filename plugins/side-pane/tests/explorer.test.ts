// Tests for the Explorer view of the Files tab: what it lists, where `@` puts a path,
// how it stays current, what the mouse wheel, `h` and `?` do, and how the filter
// (`/`) and the search (`f`) narrow the list.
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
const world = (on: any, tree: Record<string, any[]>, leads: Record<string, 'dir' | 'file'> = {}) => {
  const box = { text: '', cursor: 0, isOpen: true }
  const ignored: string[] = []
  const git: { files: string[] | null } = { files: null }
  const filled: any[] = []
  const copied: string[] = []
  const toasts: string[] = []
  const ran: string[] = []
  const lists: string[] = []
  const clock = mock.clock(on)
  mock.env(on, {})
  mock.store(on, { autoOpen: false })
  on('session.cwd', () => ({ value: ROOT }))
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
  on('fs.exists', () => ({ value: false }))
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
  return { box, ignored, git, filled, copied, toasts, ran, lists, clock, tree }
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
  await shows(ui, /5 items · D:\\proj/)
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

test('h hides what git ignores and names that start with a dot, and h again shows them', async ($, on) => {
  const { ignored, ran } = world(on, { [ROOT]: [dir('.git'), dir('node_modules'), dir('src'), file('.env'), file('debug.log'), file('app.ts')] })
  ignored.push('node_modules', 'debug.log')
  const ui = await open($)
  await shows(ui, /6 items/)
  expect(ran.filter(l => l.includes('check-ignore'))).toEqual([])
  await ui.key({ key: 'h' })
  expect(await drawn(ui)).toEqual(['src/', 'app.ts'])
  await shows(ui, /2 items · 4 hidden \(h shows them\)/)
  await ui.key({ key: 'h' })
  await shows(ui, /6 items/)
  await shows(ui, /node_modules\//)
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
  await shows(ui, /f10\.txt/)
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

test('@ in the Changes view types the path into the prompt too', async ($, on) => {
  const { filled, copied } = world(on, TREE())
  on('tool.call', { tool: 'Write' }, () => ({ result: { type: 'create' } }))
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}\\src\\new.ts`, content: 'a\nb' })
  const ui = await open($)
  await ui.key({ key: 'right' })
  await shows(ui, /new\.ts/)
  await ui.key({ key: '@' })
  expect(filled).toEqual([{ text: '@src/new.ts ', mode: 'insert' }])
  expect(copied).toEqual([])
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
  await ui.key({ key: '/' })
  await type(ui, 'rh@v')
  // "h", "r", "@" and "v" went into the text: nothing was hidden, viewed or typed into the prompt.
  await shows(ui, /Filter: rh@v▌ · 0 of 5 items/)
  await shows(ui, /No name in this folder contains "rh@v"/)
  expect(filled).toEqual([])
  expect(ran.filter(r => r.includes('check-ignore'))).toEqual([])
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
  await shows(ui, /2 items · D:\\proj\\src/)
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
  // The first row of the list is under the header row.
  await ui.pointer({ type: 'down', x: 3, y: 1, button: 'left' })
  await ui.pointer({ type: 'down', x: 3, y: 1, button: 'left' })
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
