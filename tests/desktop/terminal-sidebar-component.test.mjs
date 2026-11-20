import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createRenderer, h as vnode, markRaw, nextTick, reactive } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import ts from 'typescript'

const component = new URL('../../src/features/desktop/apps/TerminalSidebar.vue', import.meta.url)
const fixture = `data:text/javascript,${encodeURIComponent(`
  const f = () => globalThis.__sidebarFixture;
  export const fileSessionFor = () => f().session;
  export const sortFileEntries = entries => entries;
  export const useDesktopStore = () => f().store;
  export const desktopMessageBox = { confirm: (...args) => f().confirm(...args) };
  export const statRemotePath = async (...args) => f().stat(...args);
  export const readRemoteTextFile = async (...args) => f().readText(...args);
  export class DesktopClientError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
  }
  export default { render() { return null; } };
`)}`
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (['../shell/DesktopIcon.vue', '../shell/desktopDialogs', './fileSession', '@/api/desktop', '@/stores/desktop'].includes(specifier)) return { url: fixture, shortCircuit: true }
    if (['./fileMenu', './fileTypes', '../shell/contextMenu'].includes(specifier)) return next(new URL(`${specifier}.ts`, component).href, context)
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url !== component.href) return next(url, context)
    const script = compileScript(parse(readFileSync(component, 'utf8')).descriptor, { id: 'sidebar-test', inlineTemplate: true })
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText }
  }
})
const { default: Sidebar } = await import(component.href)
const { useDesktopContextMenu, closeDesktopContextMenu } = await import('../../src/features/desktop/shell/contextMenu.ts')
const { DesktopClientError } = await import(fixture)
hooks.deregister()

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.style = { display: '' }; this.clientHeight = 100; markRaw(this) }
  setPointerCapture() {}
  focus() { globalThis.__sidebarFixture.focus = this }
  select() { this.selectedText = true }
  get isConnected() { return parentOf.has(this) }
  closest(selector) {
    return String(this.props?.class).split(' ').includes(selector.slice(1)) ? this : parentOf.get(this)?.closest(selector)
  }
  querySelector() { return walk(this, node => node.props?.class === 'row-main') }
  getBoundingClientRect() { return { left: 12, bottom: 44 } }
}
const parentOf = new WeakMap()
const renderer = createRenderer({
  createElement: tag => new Element(tag), createText: text => ({ text }), createComment: text => ({ text }),
  setText: (node, text) => { node.text = text }, setElementText: (node, text) => { node.text = text },
  patchProp: (node, key, _old, value) => { (node.props ??= {})[key] = value },
  parentNode: node => parentOf.get(node),
  nextSibling(node) { const siblings = parentOf.get(node)?.children || []; return siblings[siblings.indexOf(node) + 1] || null },
  insert(node, parent, anchor) {
    const previous = parentOf.get(node)
    if (previous) previous.children = previous.children.filter(child => child !== node)
    parentOf.set(node, parent)
    const index = parent.children.indexOf(anchor)
    parent.children.splice(index < 0 ? parent.children.length : index, 0, node)
  },
  remove(node) {
    const parent = parentOf.get(node)
    if (parent) parent.children = parent.children.filter(child => child !== node)
    parentOf.delete(node)
  }
})
const walk = (node, predicate) => predicate(node) ? node : node.children?.map(child => walk(child, predicate)).find(Boolean)
const turn = async () => { await new Promise(resolve => setImmediate(resolve)); await nextTick() }

test('directory sidebar loads subfolders on demand and reports refresh and hidden items', async t => {
  const previousElement = globalThis.HTMLElement
  globalThis.HTMLElement = Element
  const snapshots = reactive(new Map())
  const h = { dirs: [] }
  h.session = { peek: path => snapshots.get(path), stalePaths: new Set(), async directory(path) {
    h.dirs.push(path)
    if (h.dirWait) await h.dirWait
    const entries = path === '/repo' ? [{ path: '/repo/src', name: 'src', kind: 'directory' }, { path: '/repo/tracked', name: 'tracked', kind: 'file' }, { path: '/repo/.hidden', name: '.hidden', kind: 'file' }] : []
    const snapshot = { path, entries }
    snapshots.set(path, snapshot)
    return snapshot
  } }
  globalThis.__sidebarFixture = h
  const root = new Element('root')
  const app = renderer.createApp(Sidebar, { windowId: 'w', desktopId: 'd', connectionId: 'c', context: {},
    visible: true, connected: true, cwd: '/repo', canRead: true, readError: '', reading: false, isCurrent: () => true })
  app.mount(root)
  t.after(() => { app.unmount(); globalThis.HTMLElement = previousElement; delete globalThis.__sidebarFixture })
  const prop = (key, value) => walk(root, node => node.props?.[key] === value)
  const click = (key, value) => prop(key, value).props.onClick({})
  const status = section => prop('id', `w-${section}-status`)?.text
  await turn()
  assert.deepEqual(h.dirs, ['/repo'])
  assert.equal(status('directory'), '1 个文件夹 · 1 个文件')
  assert.equal(Boolean(prop('title', '.hidden')), false)
  let finishFolder
  h.dirWait = new Promise(resolve => { finishFolder = resolve })
  click('aria-label', '显示隐藏项'); click('title', 'src'); await turn()
  const folderRow = prop('title', 'src')
  const folderContainer = parentOf.get(folderRow)
  assert.equal(folderContainer.children.at(-1)?.props?.class, 'folder-loading')
  assert.equal(folderContainer.children.at(-1)?.text ?? '', '')
  assert.equal(walk(parentOf.get(folderContainer), node => node.props?.role === 'status')?.text, '正在读取文件夹 src')
  finishFolder(); h.dirWait = null; await turn()
  assert.equal(Boolean(prop('class', 'folder-loading')), false)
  assert.equal(Boolean(prop('title', '.hidden')), true)
  assert.deepEqual(h.dirs, ['/repo', '/repo/src'])
  assert.equal(status('directory'), '1 个文件夹 · 2 个文件')
  let finishDirectory
  h.dirWait = new Promise(resolve => { finishDirectory = resolve })
  click('aria-label', '刷新目录'); await turn()
  assert.equal(status('directory'), '正在刷新目录…')
  assert.equal(Boolean(prop('class', 'folder-loading')), false)
  assert.equal(Boolean(prop('title', 'src')), true)
  finishDirectory(); h.dirWait = null; await turn()
  assert.equal(status('directory'), '1 个文件夹 · 2 个文件')

})

async function mountDirectory(t, windowIds = ['w']) {
  const previousElement = globalThis.HTMLElement
  globalThis.HTMLElement = Element
  const files = [
    { path: '/repo/sub', name: 'sub', kind: 'directory' },
    { path: '/repo/readonly', name: 'readonly', kind: 'directory', writable: false },
    ...['note.txt', 'art.png', 'script', 'data.zip'].map(name => ({ path: `/repo/${name}`, name, kind: 'file' }))
  ]
  const child = { path: '/repo/sub/deep', name: 'deep', kind: 'directory' }
  const snapshots = reactive(new Map())
  const h = { dirs: [], opens: [], writes: [], patches: [], removals: [], invalidations: [], dialogs: [], input: [],
    context: Object.freeze({ original: true }) }
  h.session = { peek: path => snapshots.get(path), stalePaths: new Set(), async directory(path) {
    h.dirs.push(path)
    const result = { path, entries: path === '/repo' ? files : path === '/repo/sub' ? [child] : [] }
    if (!snapshots.has(path)) snapshots.set(path, result)
    return snapshots.get(path)
  }, updateEntry(path, entry) {
    h.patches.push(path)
    snapshots.set(path, { path, entries: [...snapshots.get(path).entries, entry] })
  }, removeEntry(path, target) {
    h.removals.push([path, target])
    if (snapshots.has(path)) snapshots.set(path, { path, entries: snapshots.get(path).entries.filter(entry => entry.path !== target) })
  }, invalidateSubtree(path) {
    h.invalidations.push(path)
    for (const key of snapshots.keys()) if (key === path || key.startsWith(`${path}/`)) snapshots.delete(key)
  }, markDirectoryStale(path) {
    h.session.stalePaths.add(path)
  } }
  h.store = { openAppWindow(app, payload) { h.opens.push([app, payload.path]) }, async writeTerminalFile(owner, request) {
    assert.equal(owner.context === h.context, true)
    assert.deepEqual([owner.desktopId, owner.connectionId], ['d', 'c'])
    h.writes.push([owner.windowId, request])
    if (h.write) return h.write(request)
    if (request.action === 'delete') return { state: 'succeeded', result: { path: request.path } }
    const source = [...files, child].find(item => item.path === request.sourcePath)
    const name = request.action === 'create' ? request.name : request.targetName || source.name
    const directory = request.action === 'create' ? request.directory : request.targetDirectory
    const entry = { path: `${directory}/${name}`, name, kind: request.kind || source.kind }
    return { state: 'succeeded', result: { path: entry.path, entry } }
  } }
  h.confirm = (...args) => { h.dialogs.push(args); return h.confirmation?.() || Promise.resolve() }
  h.stat = (_d, _c, path, context) => { assert.equal(context === h.context, true); return files.find(entry => entry.path === path) }
  h.readText = () => { throw new DesktopClientError(415, 'UNSUPPORTED_ENCODING', '不是文本') }
  const props = reactive({ visible: true, connected: true, cwd: '/repo', owned: true })
  h.props = props
  globalThis.__sidebarFixture = h
  const windows = new Map(windowIds.map(windowId => {
    const root = new Element('root')
    const app = renderer.createApp({ render: () => vnode(Sidebar, { windowId, desktopId: 'd', connectionId: 'c', context: h.context,
      visible: props.visible, connected: props.connected, cwd: props.cwd, canRead: true, readError: '', reading: false, isCurrent: () => props.owned,
      onReadDirectory: () => h.input.push('pwd') }) })
    app.mount(root)
    return [windowId, { root, app }]
  }))
  t.after(() => { for (const { app } of windows.values()) app.unmount(); closeDesktopContextMenu(); globalThis.HTMLElement = previousElement; delete globalThis.__sidebarFixture })
  h.prop = (key, value, id = 'w') => walk(windows.get(id).root, node => node.props?.[key] === value)
  h.contextMenu = (name, id = 'w') => {
    closeDesktopContextMenu()
    const row = name === null ? h.prop('aria-label', `根目录操作：${props.cwd}`, id) : parentOf.get(h.prop('title', name, id))
    row.props.onContextmenu({ type: 'contextmenu', currentTarget: row, clientX: 12, clientY: 16, preventDefault() {}, stopPropagation() {} })
    return useDesktopContextMenu().value
  }
  h.menu = (...args) => h.contextMenu(...args).items
  h.quick = (name, label, id) => h.contextMenu(name, id).quickActions.find(item => item.label === label)
  h.newFile = async (folder = false) => {
    const item = h.menu('sub').find(item => item.id === (folder ? 'entry-new-folder' : 'entry-new-file'))
    closeDesktopContextMenu()
    item.action()
    await turn()
    return h.prop('aria-label', folder ? '新建文件夹名' : '新建文件名')
  }
  await turn()
  return h
}

test('directory menus offer the matching app only and recheck the remote object and identity', async t => {
  const h = await mountDirectory(t)
  for (const [name, label] of [['note.txt', '文本编辑器'], ['art.png', '图片查看器'], ['sub', '文件管理器']]) {
    const openWith = h.menu(name).find(item => item.label === '打开方式')
    assert.deepEqual(openWith.children.map(item => item.label), [label])
    await openWith.children[0].action()
  }
  assert.deepEqual(h.opens, [['editor', '/repo/note.txt'], ['viewer', '/repo/art.png'], ['files', '/repo/sub']])
  assert.deepEqual(h.menu('data.zip').map(item => item.id), [])
  await h.menu('script').find(item => item.label === '打开方式').children[0].action()
  assert.equal(h.opens.length, 3)
  assert.match(h.prop('id', 'w-directory-status').text, /不支持此打开方式/)
  const stale = h.menu('sub').find(item => item.id === 'entry-open-with').children[0]
  h.props.owned = false
  await stale.action()
  assert.equal(h.opens.length, 3)
})

test('folder inline creation writes once on Enter, not blur or composition, and updates only the target cache', async t => {
  const h = await mountDirectory(t)
  const key = (input, key, isComposing = false) => input.props.onKeydown({ key, isComposing, preventDefault() {}, stopPropagation() {} })
  const name = (input, value) => input.props.onInput({ target: { value } })
  let input = await h.newFile()
  assert.equal(h.focus === input, true)
  assert.equal(h.prop('title', 'sub').props['aria-expanded'], true)
  assert.equal(input.props.value, '')
  name(input, 'draft.txt')
  assert.equal(typeof input.props.onBlur, 'undefined')
  key(input, 'Enter', true); await turn()
  assert.equal(h.writes.length, 0)
  key(input, 'Escape'); await turn()
  assert.equal(Boolean(h.prop('aria-label', '新建文件名')), false)
  assert.equal(h.focus.props.title, 'sub')
  input = await h.newFile()
  name(input, 'subfile.txt'); key(input, 'Enter'); key(input, 'Enter'); await turn()
  assert.deepEqual(h.writes, [['w', { action: 'create', directory: '/repo/sub', name: 'subfile.txt', kind: 'file' }]])
  assert.deepEqual(h.patches, ['/repo/sub'])
  assert.equal(Boolean(h.prop('title', 'subfile.txt')), true)
  assert.equal(Boolean(h.prop('aria-label', '新建文件名')), false)
})

test('conflict keeps the name; unknown and identity changes never retry or patch a different session', async t => {
  const h = await mountDirectory(t)
  const enter = input => input.props.onKeydown({ key: 'Enter', preventDefault() {}, stopPropagation() {} })
  let input = await h.newFile()
  input.props.onInput({ target: { value: 'taken.txt' } })
  h.write = () => { throw new DesktopClientError(409, 'FILE_CONFLICT', '同名文件已存在') }
  enter(input); await turn()
  assert.equal(input.props.value, 'taken.txt')
  assert.equal(h.prop('id', 'w-edit-error').text, '同名文件已存在')
  h.write = () => ({ state: 'unknown', result: { path: '/repo/sub/taken.txt' } })
  enter(input); await turn()
  assert.match(h.prop('id', 'w-directory-status').text, /请刷新核对/)
  assert.equal(h.session.stalePaths.has('/repo/sub'), true)
  assert.equal(Boolean(h.prop('aria-label', '新建文件名')), false)
  assert.equal(h.writes.length, 2)
  input = await h.newFile()
  input.props.onInput({ target: { value: 'later.txt' } })
  const wait = Promise.withResolvers()
  h.write = () => wait.promise
  enter(input); await turn()
  h.props.owned = false
  wait.resolve({ state: 'succeeded', result: { entry: { path: '/repo/sub/later.txt', name: 'later.txt', kind: 'file' } } })
  await turn()
  assert.deepEqual(h.patches, [])
  assert.equal(Boolean(h.prop('aria-label', '新建文件名')), false)
  assert.equal(h.writes.length, 3)
})

test('disconnect during a create drops the draft, reports an uncertain write and does not resubmit', async t => {
  const h = await mountDirectory(t)
  const input = await h.newFile()
  input.props.onInput({ target: { value: 'in-flight.txt' } })
  const reply = Promise.withResolvers()
  h.write = () => reply.promise
  input.props.onKeydown({ key: 'Enter', preventDefault() {}, stopPropagation() {} })
  h.props.connected = false
  await turn()
  assert.equal(Boolean(h.prop('aria-label', '新建文件名')), false)
  reply.reject(new DesktopClientError(0, 'NETWORK_ERROR', '连接已断开'))
  await turn()
  assert.match(h.prop('id', 'w-directory-status').text, /in-flight.txt.*请刷新核对/)
  assert.deepEqual(h.patches, [])
  h.props.connected = true
  await turn()
  assert.equal(h.writes.length, 1)
})

const editKey = (input, key) => input.props.onKeydown({ key, preventDefault() {}, stopPropagation() {} })
const editName = (input, value) => input.props.onInput({ target: { value } })

test('new folder inserts a child draft and sends only a directory create for that folder', async t => {
  const h = await mountDirectory(t)
  const menu = h.contextMenu('sub')
  assert.deepEqual(menu.quickActions.map(item => [item.label, item.icon]), [
    ['复制', 'copy'], ['粘贴', 'paste'], ['剪切', 'cut'], ['删除', 'trash'], ['重命名', 'rename']
  ])
  assert.deepEqual(h.menu('readonly').filter(item => item.id.startsWith('entry-new')).map(item => item.disabledReason),
    ['没有文件夹写入权限', '没有文件夹写入权限'])
  assert.equal(Boolean(h.prop('aria-label', 'data.zip的更多操作')), true)
  const input = await h.newFile(true)
  assert.equal(h.focus === input, true)
  const fileRow = parentOf.get(parentOf.get(h.prop('title', 'sub')))
  assert.equal(walk(fileRow, node => node === input) === input, true)
  assert.equal(typeof input.props.onBlur, 'undefined')
  editName(input, '子 文件夹'); editKey(input, 'Enter'); editKey(input, 'Enter'); await turn()
  assert.deepEqual(h.writes, [['w', { action: 'create', directory: '/repo/sub', name: '子 文件夹', kind: 'directory' }]])
  assert.deepEqual(h.patches, ['/repo/sub'])
  assert.equal(h.prop('title', '子 文件夹').props['aria-expanded'], false)
  assert.deepEqual(h.opens, [])
  assert.deepEqual(h.input, [])
})

test('file copy and cut use only this terminal: paste targets a folder or root, and never reuses a cut after success', async t => {
  const h = await mountDirectory(t, ['w', 'w2'])
  assert.equal(h.quick('sub', '粘贴').disabled, true)
  h.quick('data.zip', '复制').action()
  assert.deepEqual(h.writes, [])
  assert.equal(h.quick(null, '粘贴', 'w2').disabled, true)
  assert.equal(h.quick('art.png', '粘贴').disabledReason, '只能粘贴到文件夹')
  assert.equal(h.quick('readonly', '粘贴').disabledReason, '没有文件夹写入权限')
  h.prop('title', 'sub').props.onClick(); await turn()
  await h.quick('sub', '粘贴').action(); await turn()
  assert.deepEqual(h.writes, [['w', { action: 'transfer', sourcePath: '/repo/data.zip', targetDirectory: '/repo/sub', mode: 'copy' }]])
  assert.deepEqual(h.patches, ['/repo/sub'])
  assert.deepEqual(h.removals, [])
  assert.equal(h.quick(null, '粘贴').disabled, false)
  h.quick('sub', '剪切').action()
  assert.equal(h.quick('deep', '粘贴').disabledReason, '不能粘贴到自身或子目录')
  assert.equal(h.quick(null, '粘贴').disabledReason, '已在此文件夹中')
  h.quick('deep', '剪切').action()
  await h.quick(null, '粘贴').action(); await turn()
  assert.deepEqual(h.writes[1], ['w', { action: 'transfer', sourcePath: '/repo/sub/deep', targetDirectory: '/repo', mode: 'cut' }])
  assert.deepEqual(h.removals, [['/repo/sub', '/repo/sub/deep']])
  assert.deepEqual(h.invalidations, ['/repo/sub/deep', '/repo/deep'])
  assert.equal(h.quick(null, '粘贴').disabled, true)
  assert.equal(h.quick(null, '粘贴', 'w2').disabled, true)
  assert.deepEqual(h.opens, [])
  assert.deepEqual(h.input, [])
})

test('rename stays in the original row, preserves a conflict and removes the old folder cache only on success', async t => {
  const h = await mountDirectory(t)
  h.prop('title', 'sub').props.onClick(); await turn()
  h.quick('sub', '重命名').action(); await turn()
  let input = h.prop('aria-label', '重命名')
  assert.equal(parentOf.get(input) === parentOf.get(h.prop('title', 'sub')), true)
  assert.equal(input.props.value, 'sub')
  assert.equal(input.selectedText, true)
  editKey(input, 'Escape'); await turn()
  assert.equal(h.focus.props.title, 'sub')
  assert.deepEqual(h.writes, [])
  h.quick('sub', '重命名').action(); await turn()
  input = h.prop('aria-label', '重命名')
  editName(input, 'readonly')
  h.write = () => { throw new DesktopClientError(409, 'FILE_CONFLICT', '目标位置已存在同名文件或文件夹') }
  editKey(input, 'Enter'); await turn()
  assert.equal(input.props.value, 'readonly')
  assert.match(h.prop('id', 'w-edit-error').text, /同名/)
  assert.deepEqual(h.removals, [])
  delete h.write
  editName(input, 'renamed'); editKey(input, 'Enter'); await turn()
  assert.deepEqual(h.writes[1], ['w', { action: 'transfer', sourcePath: '/repo/sub', targetDirectory: '/repo', targetName: 'renamed', mode: 'cut' }])
  assert.equal(Boolean(h.prop('title', 'sub')), false)
  assert.equal(Boolean(h.prop('title', 'deep')), false)
  assert.equal(h.prop('title', 'renamed').props['aria-expanded'], false)
  assert.deepEqual(h.invalidations, ['/repo/sub', '/repo/renamed'])
  assert.deepEqual(h.patches, ['/repo'])
})

test('pasting a directory into its original parent proposes a distinct copy name without touching the source', async t => {
  const h = await mountDirectory(t)
  h.quick('sub', '复制').action()
  await h.quick(null, '粘贴').action(); await turn()
  await h.quick(null, '粘贴').action(); await turn()
  assert.deepEqual(h.writes.map(([, request]) => request.targetName), ['sub - 副本', 'sub - 副本 (2)'])
  assert.deepEqual(h.removals, [])
  assert.equal(Boolean(h.prop('title', 'sub')), true)
  assert.equal(Boolean(h.prop('title', 'sub - 副本 (2)')), true)
})

test('delete confirms the exact folder and its children, then touches cache and local clipboard only on success', async t => {
  const h = await mountDirectory(t)
  h.prop('title', 'sub').props.onClick(); await turn()
  h.quick('deep', '复制').action()
  h.confirmation = () => Promise.reject('cancel')
  await h.quick('sub', '删除').action(); await turn()
  assert.match(h.dialogs[0][0], /\/repo\/sub.*所有子项.*永久删除/)
  assert.deepEqual(h.writes, [])
  assert.equal(h.quick(null, '粘贴').disabled, false)
  const dialog = Promise.withResolvers()
  h.confirmation = () => dialog.promise
  const deleting = h.quick('sub', '删除').action()
  await turn()
  assert.deepEqual(h.writes, [])
  dialog.resolve(); await deleting; await turn()
  assert.deepEqual(h.writes, [['w', { action: 'delete', path: '/repo/sub' }]])
  assert.equal(Boolean(h.prop('title', 'sub')), false)
  assert.deepEqual(h.invalidations, ['/repo/sub'])
  assert.equal(h.quick(null, '粘贴').disabled, true)
})

test('disconnect clears the clipboard and disarms a saved paste or an unfinished delete confirmation', async t => {
  const h = await mountDirectory(t)
  h.quick('note.txt', '复制').action()
  const paste = h.quick('sub', '粘贴')
  const dialog = Promise.withResolvers()
  h.confirmation = () => dialog.promise
  const deleting = h.quick('sub', '删除').action()
  h.props.connected = false; await turn()
  h.props.connected = true; await turn()
  dialog.resolve(); await deleting
  await paste.action()
  assert.equal(h.quick('sub', '粘贴').disabled, true)
  assert.deepEqual(h.writes, [])
})

test('a failed recursive move can be partial: supersede both parent reads, discard subtree, and do not replay', async t => {
  const h = await mountDirectory(t)
  h.prop('title', 'sub').props.onClick(); await turn()
  h.quick('deep', '剪切').action()
  h.write = () => { throw new DesktopClientError(403, 'PERMISSION_DENIED', '删除子项失败') }
  await h.quick(null, '粘贴').action(); await turn()
  assert.match(h.prop('id', 'w-directory-status').text, /可能已部分完成.*刷新核对/)
  assert.deepEqual([...h.session.stalePaths].sort(), ['/repo', '/repo/sub'])
  assert.deepEqual(h.invalidations, ['/repo/deep', '/repo/sub/deep'])
  assert.deepEqual(h.patches, [])
  assert.deepEqual(h.removals, [])
  assert.equal(h.quick(null, '粘贴').disabled, true)
  assert.equal(h.writes.length, 1)
})
