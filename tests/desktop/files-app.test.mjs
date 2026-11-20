import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import { createRenderer, h, nextTick, reactive } from 'vue'
import { parse, compileScript } from 'vue/compiler-sfc'
import ts from 'typescript'

// Real FilesApp SFC. Remote APIs, shell menus and the separately tested queue
// are explicit adapters. This cannot certify browser layout or contrast.
const adapter = `data:text/javascript,${encodeURIComponent(`
  import { defineComponent, h, cloneVNode } from '${import.meta.resolve('vue')}';
  const f = () => globalThis.__filesFixture;
  export const ElPopover = defineComponent({ props: ['visible'], emits: ['update:visible'], setup(props, { slots, emit }) { return () => h('div', {}, [slots.reference?.().map(node => cloneVNode(node, { onClick: () => emit('update:visible', !props.visible) }, true)), props.visible ? slots.default?.() : null]); } });
  export function getDesktopCacheScope() { return f().scope; }
  export function captureDesktopRequestContext() { return Object.freeze({ scope: f().scope }); }
  export function isDesktopRequestContextCurrent(context) { return context.scope === f().scope; }
  export function useDesktopStore() { return f().store; }
  export function useModeStore() { return f().modeStore || {}; }
  export const colorPalettes = [];
  export function useRouter() { return { push: () => {} }; }
  export function useDesktopUploadsStore() { return f().uploads; }
  export const UPLOAD_WARNING_BYTES = 20 * 1024 * 1024;
  export const desktopMessageBox = { confirm: async () => { await f().confirm?.(); }, alert: async (message, title) => { f().alerts.push({ message, title }); }, prompt: async () => ({ value: 'renamed.txt' }) };
  export async function getFileShortcuts() { f().shortcutCalls++; return f().shortcuts ? await f().shortcuts() : { homePath: '/home/u', language: 'zh', missingIds: ['desktop','documents','pictures','music','videos'], directories: [
    { id: 'home', label: '用户目录', path: '/home/u', kind: 'home' },
    { id: 'downloads', label: '下载', path: '/home/u/Downloads', kind: 'standard' },
    { id: 'root', label: '根目录', path: '/', kind: 'root' }
  ] }; }
  export async function listDirectoryEntries(_d, _c, options) { f().calls.push(options); return f().list(options); }
  export async function statRemotePath(_d, _c, path, context) { f().stats.push(path); f().contexts.push(context); return f().stat ? await f().stat(path) : f().entries.find(entry => entry.path === path || entry.name === path.split('/').pop()); }
  export async function readRemoteTextFile(d, c, path, context) {
    f().reads.push({ d, c, path, context }); if (f().textError) throw f().textError;
    return f().read ? await f().read(path) : { path, text: 'remote text', version: 'observed', bom: false, newline: 'lf' };
  }
  export async function saveRemoteTextFile(d, c, body, context) { f().saves.push({ d, c, body, context }); if (f().saveError) throw f().saveError; return f().saveReply ? await f().saveReply() : { state: 'succeeded', result: { newVersion: 'saved' } }; }
  export async function getSystemSectionState(d, c, section, context) { f().systemReads.push({ d, c, section, context }); return f().systemRead(section); }
  export async function executeSystemAction(d, c, body, context) { f().actions.push({ d, c, body, context }); return f().actionReply ? await f().actionReply() : { operationId: 'system-operation', state: 'succeeded' }; }
  export async function probeSystemCapabilities(d, c, context) { f().probes.push({ d, c, context }); return f().probeReply(); }
  export async function previewRemoteBinaryFile(_d, _c, _body, context) { f().previews++; f().contexts.push(context); return f().preview ? await f().preview() : { blob: new Blob(['image']) }; }
  export class Compartment { of(value) { return value; } reconfigure(value) { return value; } }
  export const basicSetup = [], keymap = { of: value => value };
  const doc = text => ({ toString: () => text, length: text.length });
  export const EditorState = { readOnly: { of: value => value }, create: ({ doc: text, extensions }) => ({ doc: doc(text), extensions }) };
  export class EditorView {
    static editable = { of: value => value }; static updateListener = { of: listener => ({ listener }) }; static lineWrapping = [];
    constructor({ state }) { this.state = state; f().editor = this; }
    dispatch({ changes }) { if (!changes) return; const text = this.state.doc.toString(); this.state.doc = doc(text.slice(0, changes.from) + changes.insert + text.slice(changes.to)); for (const ext of this.state.extensions) ext?.listener?.({ docChanged: true }); }
    destroy() { this.destroyed = true; }
  }
  export function openDesktopContextMenu(menu) { f().menu = menu; }
  export const sharedDesktopRuntime = { onEvent(fn) { f().event = fn; return () => {}; } };
`)} ` .trim()
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (['@/api/desktop', '@/stores/desktop', '@/stores/counter', '@/stores/desktopUploads', '@/features/desktop/runtime/DesktopRuntime', '@codemirror/state', '@codemirror/view', 'codemirror', 'vue-router', 'element-plus'].includes(specifier) || specifier.endsWith('/css') || specifier.endsWith('/contextMenu') || specifier.endsWith('/desktopDialogs')) return { url: adapter, shortCircuit: true }
    if (specifier.startsWith('@/') && specifier.endsWith('.vue')) return next(new URL(`../../src/${specifier.slice(2)}`, import.meta.url).href, context)
    if (specifier.startsWith('@/')) return next(new URL(`../../src/${specifier.slice(2)}.ts`, import.meta.url).href, context)
    if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) return next(new URL(`${specifier}.ts`, context.parentURL).href, context)
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.vue')) return next(url, context)
    const { descriptor } = parse(fs.readFileSync(new URL(url), 'utf8'))
    const script = compileScript(descriptor, { id: 'files-test', inlineTemplate: true, templateOptions: { compilerOptions: { hoistStatic: false } } })
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText }
  }
})
const { default: FilesApp } = await import('../../src/features/desktop/apps/FilesApp.vue')
const { default: UploadPanel } = await import('../../src/features/desktop/shell/DesktopUploadPanel.vue')
const presentation = await import('../../src/features/desktop/apps/filePresentation.ts')
const { clearFileSessions, fileSessionFor } = await import('../../src/features/desktop/apps/fileSession.ts')
const { default: PropertiesApp } = await import('../../src/features/desktop/apps/PropertiesApp.vue')
const { default: ViewerApp } = await import('../../src/features/desktop/apps/ViewerApp.vue')
const { default: EditorApp } = await import('../../src/features/desktop/apps/EditorApp.vue')
const { default: EditorDocument } = await import('../../src/features/desktop/apps/EditorDocument.vue')
const { default: SystemControls } = await import('../../src/features/desktop/shell/DesktopSystemControls.vue')
const { default: GuidancePanel } = await import('../../src/features/desktop/shell/SystemGuidancePanel.vue')
const { default: TasksDiagnosticsApp } = await import('../../src/features/desktop/apps/TasksDiagnosticsApp.vue')
const { default: NetworkInfoPanel } = await import('../../src/features/desktop/shell/NetworkInfoPanel.vue')
const { default: SettingsApp } = await import('../../src/features/desktop/apps/SettingsApp.vue')
hooks.deregister()
const setParent = (node, parent) => Object.defineProperty(node, 'parent', { value: parent, writable: true, configurable: true, enumerable: false })
class TestElement {
  constructor(tag) { this.tag = tag; this.tagName = tag.toUpperCase(); this.children = []; this.props = {}; this.style = {} }
  get options() { return this.children.filter(node => node.tag === 'option') }
  addEventListener() {}
  getRootNode() { return globalThis.document }
  focus() {}
  select() {}
  closest() { return null }
  querySelector() { return null }
  querySelectorAll() { return [] }
  setPointerCapture(id) { this.capture = id }
  hasPointerCapture(id) { return this.capture === id }
  releasePointerCapture() { this.capture = null }
  getBoundingClientRect() { return { left: 120, bottom: 96 } }
}
const renderer = createRenderer({
  createElement: tag => new TestElement(tag),
  createText: text => ({ text, children: [] }), createComment: () => ({ children: [] }),
  setText: (node, text) => { node.text = text }, setElementText: (node, text) => { node.text = text },
  patchProp: (node, key, _old, value) => { node.props[key] = value; if (key === 'value') node.value = value },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] || null,
  insert(node, parent, anchor) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, parent); const i = anchor ? parent.children.indexOf(anchor) : -1; if (i < 0) parent.children.push(node); else parent.children.splice(i, 0, node) },
  remove(node) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, null) }
})
const turn = async () => { await nextTick(); await new Promise(resolve => setImmediate(resolve)); await nextTick() }
const walk = node => [node, ...node.children.flatMap(walk)]
const text = node => [node.text || '', ...node.children.map(text)].join('')
const event = target => ({ type: 'click', preventDefault() {}, stopPropagation() {}, currentTarget: target, target, clientX: 0, clientY: 0 })
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const file = (name = 'complete-file-name.conf') => ({ name, path: `/home/u/${name}`, kind: 'file', mode: 0o100640, size: '1025', mtime: 1710000000000, uid: 1000, gid: 1000 })
const page = (path, entries = []) => ({ path, entries, totalCount: entries.length, directoryCounts: { totalCount: 401, fileCount: 400, directoryCount: 1, otherCount: 0 }, nextCursor: null })
async function mount(t, Component = FilesApp, configure) {
  clearFileSessions()
  const previous = { HTMLElement: globalThis.HTMLElement, document: globalThis.document, Document: globalThis.Document }
  globalThis.HTMLElement = TestElement
  globalThis.Document = class { activeElement = null }
  globalThis.document = new globalThis.Document()
  const f = { scope: 'local-web:instance-A:account-A:1', contexts: [], reads: [], saves: [], systemReads: [], actions: [], probes: [], operations: [], deleted: [], calls: [], stats: [], shortcutCalls: 0, previews: 0, opened: [], entries: [file()], queued: [], created: [], starts: [], alerts: [], list: options => page(options.path, f.entries), store: reactive({
    configurationIdentity: 'account-A:1', filesShowHidden: false, desktopId: 'd', activeConnection: { connectionId: 'c', homePath: '/home/u', target: { host: 'host', port: 22, username: 'u', fingerprint: 'SHA256:original', algorithm: 'ssh-ed25519' } }, isConnected: true, closePending: false,
    operations: [], capabilitiesMap: new Map(), browserDownloads: {},
    setEditorDocumentDirty(_window, _document, value) { f.dirty = value.dirty; f.save = value.saveHandler }, updateEditorDocumentPath(_window, _document, path) { f.savedPath = path }, bindRecoveredEditor(_window, id) { f.recoveredId = id },
    setFilesShowHidden(value) { this.filesShowHidden = value }, openAppWindow(...args) { f.opened.push(args) }, upsertOperation(op) { f.operations.push(op) }, getCapability(id) { return this.capabilitiesMap.get(id) || null },
    setFileClipboard(mode, entry) { this.fileClipboard = { mode, entry, connectionId: this.activeConnection.connectionId } },
    deleteFileEntry: async (_window, path) => { f.deleted.push(path); return { state: 'succeeded' } },
    createFileEntry: async (_window, payload) => { f.created.push(payload); return { state: 'succeeded', result: { path: `${payload.directory}/${payload.name}` } } }
  }), uploads: reactive({ items: [], visible: true, running: false, pendingCount: 1,
    enqueue(files, target) { f.queued.push({ files, target }) },
    setVisible(value) { this.visible = value }, remove(id) { this.items = this.items.filter(item => item.id !== id); if (!this.items.length) this.visible = false },
    canRetry() { return true },
    retryFailed(id) {
      let changed = false
      for (const item of this.items) {
        if (item.state === 'error' && (!id || item.id === id)) { item.state = 'pending'; item.error = ''; changed = true }
      }
      return changed
    },
    clearFailed() { this.items = this.items.filter(item => item.state !== 'error'); if (!this.items.length) this.visible = false },
    start: async options => { f.starts.push(options) }
  }) }
  globalThis.__filesFixture = f
  await configure?.(f)
  const root = { children: [] }
  const app = renderer.createApp({ render: () => h(Component, { windowId: 'files-window', ...f.props }) })
  app.mount(root)
  const extraApps = []
  t.after(() => { for (const extra of extraApps) extra.unmount(); app.unmount(); clearFileSessions(); Object.assign(globalThis, previous); delete globalThis.__filesFixture })
  f.initialRows = walk(root).filter(node => node.props?.['data-entry-row'] !== undefined).length
  f.addWindow = () => {
    const root = { children: [] }
    const extra = renderer.createApp({ render: () => h(FilesApp, { windowId: 'second-window' }) })
    extra.mount(root); extraApps.push(extra)
    return () => walk(root)
  }
  f.nodes = () => walk(root)
  f.button = label => f.nodes().find(node => node.tag === 'button' && (node.props['aria-label'] === label || text(node).trim() === label))
  f.byClass = cls => f.nodes().find(node => String(node.props?.class || '').split(' ').includes(cls))
  f.click = async label => { const button = f.button(label); await button.props.onClick(event(button)); await turn() }
  f.update = async (node, value) => { node.props['onUpdate:modelValue'](value); await turn() }
  await turn()
  return f
}

test('shortcut feedback is immediate and latest navigation wins without showing old rows under the new path', async t => {
  const f = await mount(t)
  const slow = deferred(), latest = deferred()
  f.list = options => options.path === '/home/u' ? latest.promise : slow.promise
  const first = f.button('下载').props.onClick(event()); await turn()
  assert.equal(text(f.byClass('address-display')), '/home/u/Downloads')
  assert.equal(f.button('下载').props['aria-current'], 'location')
  assert.equal(Boolean(f.nodes().find(node => node.props?.['data-entry-row'] !== undefined)), false)
  assert.equal(f.nodes().filter(node => node.tag === 'th').length, 4)
  assert.equal(Boolean(f.byClass('loading-spinner')), true)
  assert.equal(text(f.byClass('content-state')).includes('/home/u/Downloads'), false)
  const second = f.button('用户目录').props.onClick(event()); await turn()
  latest.resolve(page('/home/u', [])); await second; await turn()
  slow.resolve(page('/home/u/Downloads', [file('old')])); await first; await turn()
  assert.equal(text(f.byClass('address-display')), '/home/u')
  assert.equal(f.nodes().some(node => node.tag === 'td' && text(node).includes('old')), false)
})

test('navigation failure restores the successful directory and history is not advanced on failure', async t => {
  const f = await mount(t)
  f.list = async () => { throw new Error('Permission denied') }
  await f.click('下载')
  assert.equal(text(f.byClass('address-display')), '/home/u')
  assert.equal(f.button('后退').props.disabled, true)
  assert.equal(f.alerts.some(item => item.message.includes('/home/u/Downloads')), true)
  assert.equal(f.nodes().some(node => node.props?.role === 'alert'), false)
  assert.equal(f.nodes().some(node => node.tag === 'td' && text(node).includes('complete-file-name')), true)
})

test('filter and hidden preferences use the complete cached snapshot without a request', async t => {
  const f = await mount(t)
  f.entries = [file('visible.txt'), file('.hidden')]
  await f.click('强制刷新当前目录')
  const calls = f.calls.length
  const search = f.nodes().find(node => node.props?.type === 'search')
  await f.update(search, 'HIDDEN')
  await f.byClass('filter-form').props.onSubmit(event()); await turn()
  assert.equal(f.nodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 0)
  f.store.setFilesShowHidden(true); await turn()
  assert.equal(f.nodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 1)
  assert.equal(f.calls.length, calls)
  assert.equal(text(f.byClass('directory-summary')), '2项 · 文件2 · 文件夹0 · 匹配1')
})

test('single-click address editing keeps an unsubmitted draft when an earlier request returns', async t => {
  const f = await mount(t)
  const slow = deferred()
  f.list = () => slow.promise
  const navigation = f.button('下载').props.onClick(event()); await turn()
  await f.click('目录路径，单击编辑')
  const input = f.nodes().find(node => node.props?.['aria-label'] === '目录路径')
  await f.update(input, '/my/unsubmitted/path')
  slow.resolve(page('/home/u/Downloads')); await navigation; await turn()
  assert.equal(input.value, '/my/unsubmitted/path')
  assert.equal(Boolean(f.byClass('address-form')), true)
  input.props.onKeydown({ key: 'Escape', stopPropagation() {} }); await turn()
  assert.equal(text(f.byClass('address-display')), '/home/u/Downloads')
})

test('headers cycle through asc, desc and default; filtering submits via its form; views do not fetch', async t => {
  const f = await mount(t)
  const reads = f.calls.length
  const colWidth = f.nodes().find(node => node.tag === 'col').props.style.width
  const originalRow = f.nodes().find(node => node.props?.['data-entry-row'] !== undefined)
  await f.click('大小')
  assert.equal(f.nodes().some(node => node === originalRow), true)
  assert.equal(f.nodes().find(node => node.tag === 'th' && node.props['aria-sort'] === 'ascending').children[0].tag, 'button')
  await f.click('大小 ↑')
  assert.equal(f.nodes().some(node => node.tag === 'th' && node.props['aria-sort'] === 'descending'), true)
  await f.click('大小 ↓')
  assert.equal(f.calls.length, reads)
  assert.equal(f.nodes().find(node => node.tag === 'col').props.style.width, colWidth)
  assert.equal(Boolean(f.byClass('file-table').props.style?.width), false)
  assert.equal(f.nodes().some(node => node.props?.role === 'status' && text(node).includes('正在翻箱倒柜')), false)
  assert.equal(f.nodes().filter(node => node.tag === 'th' && node.props['aria-sort'] === 'none').length, 4)
  const search = f.nodes().find(node => node.props?.type === 'search')
  await f.update(search, 'name')
  await f.byClass('filter-form').props.onSubmit(event()); await turn()
  assert.equal(f.calls.length, reads)
  const row = f.nodes().find(node => node.props?.['data-entry-row'] !== undefined)
  row.props.onClick(); await turn()
  assert.equal(text(f.byClass('directory-summary')), '1项 · 文件1 · 文件夹0 · 匹配1')
  assert.equal(f.byClass('status-text').props.title, '1项 · 文件1 · 文件夹0 · 匹配1 | complete-file-name.conf · 1.0KiB · -rw-r-----')
  assert.equal(f.nodes().filter(node => String(node.props?.class).includes('status-tag')).length, 2)
  assert.equal(f.nodes().some(node => node.tag === 'details' || node.props?.type === 'checkbox'), false)
  const calls = f.calls.length
  await f.click('缩略图视图（类型图标）')
  assert.equal(f.calls.length, calls)
  assert.equal(f.byClass('file-tile').props['aria-pressed'], true)
  await f.click('表格视图')
  assert.equal(f.nodes().find(node => node.props?.['data-entry-row'] !== undefined).props['aria-selected'], true)
})

test('only a successful content pane drop reads files and enqueues, and target remains the opened directory', async t => {
  const f = await mount(t)
  const source = { name: 'local.txt', size: 1 }
  let reads = 0
  const drop = { ...event(), dataTransfer: { items: [], get files() { reads++; return [source] } } }
  assert.equal(typeof f.byClass('files-app').props.onDrop, 'undefined')
  assert.equal(typeof f.byClass('shortcut-sidebar').props.onDrop, 'undefined')
  f.byClass('file-list-pane').props.onDrop(drop)
  assert.equal(reads, 1)
  assert.equal(f.queued.length, 1)
  assert.equal(f.queued[0].target.directory, '/home/u')
  const slow = deferred(); f.list = () => slow.promise
  const loading = f.button('下载').props.onClick(event()); await turn()
  f.byClass('file-list-pane').props.onDrop(drop)
  assert.equal(reads, 1)
  assert.equal(f.queued.length, 1)
  slow.resolve(page('/home/u/Downloads')); await loading; await turn()
  assert.equal(f.queued[0].target.directory, '/home/u')
})

test('bottom refresh requests a fresh first page, updates metadata, shows refresh overlay and blocks duplicate clicks', async t => {
  const f = await mount(t)
  f.nodes().find(node => node.props?.['data-entry-row'] !== undefined).props.onClick(); await turn()
  const slow = deferred()
  f.list = () => slow.promise
  const firstRefresh = f.button('强制刷新当前目录').props.onClick(event()); await turn()
  assert.equal(Boolean(f.byClass('refresh-overlay')), true)
  assert.equal(f.button('强制刷新当前目录').props.disabled, true)
  const callsDuringRefresh = f.calls.length
  await f.button('强制刷新当前目录').props.onClick(event()); await turn()
  await f.click('文件操作菜单')
  const menuRefresh = f.menu.items.find(item => item.id === 'dir-refresh')
  assert.equal(menuRefresh.disabled, true)
  await menuRefresh.action(); await turn()
  assert.equal(f.calls.length, callsDuringRefresh)
  assert.equal(f.nodes().some(node => node.props?.['data-entry-row'] !== undefined), true)
  slow.resolve(page('/home/u', [{ ...file(), mode: 0o100700 }]))
  await firstRefresh; await turn()
  assert.equal(Boolean(f.byClass('refresh-overlay')), false)
  assert.equal(f.calls.at(-1).cursor, undefined)
  assert.equal(text(f.byClass('file-statusbar')).includes('-rwx------'), true)
  assert.equal(text(f.byClass('file-statusbar')).includes('(0700)'), false)
  f.entries = []
  f.list = options => page(options.path, f.entries)
  await f.click('强制刷新当前目录')
  assert.equal(text(f.byClass('file-statusbar')).includes('complete-file-name'), false)
})

test('complete snapshots render in local pages and loading more never reads the network', async t => {
  const f = await mount(t)
  f.entries = Array.from({ length: 401 }, (_, i) => file(`file-${i}.txt`))
  await f.click('强制刷新当前目录')
  const calls = f.calls.length
  assert.equal(f.nodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 200)
  await f.click('加载更多')
  assert.equal(f.nodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 400)
  await f.click('加载更多')
  assert.equal(f.nodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 401)
  assert.equal(f.calls.length, calls)
})

test('upload panel merges path and filename, uses background fill progress, locks active items and separates failed items', async t => {
  const f = await mount(t, UploadPanel)
  f.uploads.items.push({ id: 'one', name: 'local.txt', directory: '/original', size: 4, state: 'pending', confirmedBytes: 0, operation: null, error: '' })
  await turn()
  assert.equal(f.starts.length, 0)
  assert.equal(text(f.byClass('upload-panel')).includes('/original/local.txt'), true)
  assert.equal(Boolean(f.button('移除 local.txt')), true)
  await f.click('开始上传（1）')
  assert.equal(f.starts.length, 1)
  f.uploads.items[0].state = 'uploading'
  f.uploads.items[0].confirmedBytes = 2
  f.uploads.items[0].operation = { state: 'committing', cancellable: false }
  await turn()
  assert.equal(f.byClass('upload-block').props.style['--upload-progress'], '50%')
  assert.equal(text(f.byClass('upload-panel')).includes('提交中（不可取消）'), true)
  assert.equal(text(f.byClass('upload-panel')).includes('上传成功'), false)
  assert.equal(Boolean(f.button('取消上传')), false)
  assert.equal(Boolean(f.button('移除 local.txt')), false)
  await f.click('收起上传列表')
  assert.equal(Boolean(f.byClass('upload-panel')), false)
  await f.click('上传列表（1）')
  assert.equal(Boolean(f.byClass('upload-panel')), true)

  // Failed items automatically switch to failed tab, support retry and clear
  f.uploads.items[0].state = 'error'
  f.uploads.items[0].error = '写入失败'
  await turn()
  assert.equal(Boolean(f.button('上传失败 · 1')), true)
  assert.equal(text(f.byClass('upload-panel')).includes('写入失败'), true)
  await f.click('清空失败')
  assert.equal(Boolean(f.byClass('upload-panel')), false)
})

test('new-entry conflicts keep the input, while confirmed creation patches the cache and selects the result', async t => {
  const f = await mount(t)
  await f.click('文件操作菜单')
  await f.menu.items.find(item => item.id === 'dir-new-file').action(); await turn()
  const input = f.nodes().find(node => node.props?.id === 'create-files-window')
  assert.equal(input.value, '新建文件.txt')
  await f.update(input, 'created.txt')
  const create = f.store.createFileEntry
  f.store.createFileEntry = async () => { throw new Error('同名对象已存在') }
  await f.byClass('create-form').props.onSubmit(event()); await turn()
  assert.equal(input.value, 'created.txt')
  assert.equal(f.alerts.some(item => item.message.includes('同名')), true)
  f.store.createFileEntry = create
  const canonicalCreate = f.store.createFileEntry
  f.store.createFileEntry = async (...args) => {
    const result = await canonicalCreate(...args)
    result.result.path = '/canonical-home/u/created.txt'
    return result
  }
  f.entries = [file('created.txt')]
  const reads = f.calls.length
  await input.props.onBlur(); await turn()
  assert.equal(f.calls.length, reads)
  assert.equal(f.created[0].directory, '/home/u')
  assert.equal(f.created[0].kind, 'file')
  assert.equal(Boolean(f.byClass('selected-name')), true)
  assert.equal(text(f.byClass('selected-name')), 'created.txt')
})

test('clickable path segments navigate to ancestor directories while context menu offers open terminal here without ancestor menu', async t => {
  const f = await mount(t)
  assert.equal(Boolean(f.button('根目录')), false)
  assert.equal(text(f.byClass('shortcut-sidebar')).includes('系统位置'), false)
  await f.click('文件操作菜单')
  assert.equal(f.menu.items.some(item => item.id === 'dir-ancestors'), false)
  assert.deepEqual(f.menu.quickActions.map(item => item.id), ['dir-paste'])
  assert.equal(f.menu.quickActions[0].disabledReason, '文件剪贴板为空')
  const openTerm = f.menu.items.find(item => item.id === 'dir-open-terminal')
  assert.equal(Boolean(openTerm), true)
  openTerm.action()
  assert.deepEqual(f.opened.at(-1), ['terminal', { path: '/home/u' }, true])
  const homeSegment = f.nodes().find(node => String(node.props?.class || '').includes('path-segment') && text(node) === 'home')
  await homeSegment.props.onClick(event(homeSegment)); await turn()
  assert.equal(text(f.byClass('address-display')), '/home')
  assert.equal(Boolean(f.button('编辑路径')), false)
  await f.click('目录路径，单击编辑')
  await f.update(f.nodes().find(node => node.props?.['aria-label'] === '目录路径'), '/')
  await f.byClass('address-form').props.onSubmit(event()); await turn()
  assert.equal(f.calls.at(-1).path, '/')
})

test('empty directories show only a centered named folder icon, distinct from filtered and failed content', async t => {
  const f = await mount(t)
  f.entries = []
  await f.click('强制刷新当前目录')
  assert.equal(f.byClass('empty-folder').props.role, 'img')
  assert.equal(f.byClass('empty-folder').props['aria-label'], '空文件夹')
  assert.equal(text(f.byClass('empty-folder')), '')
  assert.equal(text(f.byClass('file-list-pane')).includes('此文件夹为空'), false)
  assert.equal(f.nodes().filter(node => node.tag === 'th').length, 4)
  await f.click('缩略图视图（类型图标）')
  assert.equal(f.nodes().some(node => node.tag === 'th'), false)
  assert.equal(Boolean(f.byClass('empty-folder')), true)
  await f.update(f.nodes().find(node => node.props?.type === 'search'), 'missing')
  await f.byClass('filter-form').props.onSubmit(event()); await turn()
  assert.equal(Boolean(f.byClass('empty-folder')), false)
  assert.equal(text(f.byClass('content-state')), '当前目录没有匹配条目')
  f.list = async () => { throw new Error('unavailable') }
  await f.click('强制刷新当前目录')
  assert.equal(text(f.byClass('content-state')), '目录读取失败，请重试')
})

test('visible more buttons anchor to their bounds while row context menus keep pointer coordinates', async t => {
  const f = await mount(t)
  await f.click('文件操作菜单')
  assert.deepEqual({ x: f.menu.x, y: f.menu.y }, { x: 120, y: 96 })
  const row = f.nodes().find(node => node.props?.['data-entry-row'] !== undefined)
  row.props.onContextmenu({ ...event(row), type: 'contextmenu', clientX: 340, clientY: 250 }); await turn()
  assert.deepEqual({ x: f.menu.x, y: f.menu.y }, { x: 340, y: 250 })
  await f.click('选中项操作菜单')
  assert.deepEqual({ x: f.menu.x, y: f.menu.y }, { x: 120, y: 96 })
  assert.equal(f.button('应用当前目录筛选').parent.props.class, 'filter-form')
})

test('an uncertain creation keeps its target visible without refreshing or repeating the write', async t => {
  const f = await mount(t)
  await f.click('文件操作菜单')
  await f.menu.items.find(item => item.id === 'dir-new-folder').action(); await turn()
  await f.update(f.nodes().find(node => node.props?.id === 'create-files-window'), 'uncertain')
  let writes = 0
  f.store.createFileEntry = async () => { writes++; return { state: 'unknown', result: { path: '/canonical/uncertain' } } }
  const reads = f.calls.length
  await f.byClass('create-form').props.onSubmit(event()); await turn()
  assert.equal(writes, 1)
  assert.equal(f.calls.length, reads)
  assert.equal(Boolean(f.byClass('create-form')), false)
  assert.equal(f.alerts.some(item => item.message.includes('/canonical/uncertain') && item.message.includes('不要重复创建')), true)
})

test('home loads without waiting for shortcut verification; seven entries remain until resolved', async t => {
  const pending = deferred()
  const f = await mount(t, FilesApp, f => { f.shortcuts = () => pending.promise })
  assert.equal(f.calls[0].path, '/home/u')
  assert.equal(f.nodes().filter(node => String(node.props?.class || '').split(' ').includes('shortcut-item')).length, 7)
  assert.equal(f.nodes().some(node => node.props?.['data-entry-row'] !== undefined), true)
  pending.resolve({ homePath: '/home/u', language: 'zh', missingIds: ['desktop', 'documents', 'pictures', 'music', 'videos'], directories: [
    { id: 'home', label: '用户目录', path: '/home/u', kind: 'home' },
    { id: 'downloads', label: '下载', path: '', kind: 'standard', availability: 'unknown', reason: '权限不足' }
  ] }); await turn()
  assert.equal(Boolean(f.button('用户目录')), true)
  assert.equal(Boolean(f.button('下载·')), true)
  await f.click('下载·')
  assert.equal(f.alerts.some(item => item.message.includes('权限不足')), true)
  assert.equal(f.calls.length, 1)
})

test('prefetched actual home is rendered on the first frame and reused by another file window', async t => {
  const f = await mount(t, FilesApp, async f => {
    f.store.activeConnection.homePath = '/'
    const session = fileSessionFor('d', 'c')
    await session.shortcuts()
    await session.directory('/home/u')
  })
  assert.equal(f.initialRows, 1)
  assert.equal(text(f.byClass('address-display')), '/home/u')
  const reads = f.calls.length, shortcutReads = f.shortcutCalls
  const secondNodes = f.addWindow(); await turn()
  assert.equal(secondNodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 1)
  assert.equal(f.calls.length, reads)
  assert.equal(f.shortcutCalls, shortcutReads)
  fileSessionFor('d', 'c').updateEntry('/home/u', file('shared.txt')); await turn()
  assert.equal(f.nodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 2)
  assert.equal(secondNodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 2)
  clearFileSessions(); await turn()
  assert.equal(f.nodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 0)
  assert.equal(secondNodes().filter(node => node.props?.['data-entry-row'] !== undefined).length, 0)
})

test('late shortcut discovery corrects a provisional home without waiting for its old directory read', async t => {
  const shortcuts = deferred(), root = deferred()
  const f = await mount(t, FilesApp, f => {
    f.store.activeConnection.homePath = '/'
    f.shortcuts = () => shortcuts.promise
    f.list = options => options.path === '/' ? root.promise : page(options.path, [file()])
  })
  shortcuts.resolve({ homePath: '/home/u', directories: [{ id: 'home', label: 'Home', path: '/home/u', kind: 'home' }] }); await turn()
  assert.equal(text(f.byClass('address-display')), '/home/u')
  root.resolve(page('/', [])); await turn()
  assert.equal(text(f.byClass('address-display')), '/home/u')
})

test('late home discovery never overrides an explicit user navigation', async t => {
  const shortcuts = deferred()
  const f = await mount(t, FilesApp, f => { f.shortcuts = () => shortcuts.promise })
  await f.click('目录路径，单击编辑')
  await f.update(f.nodes().find(node => node.props?.['aria-label'] === '目录路径'), '/chosen')
  await f.byClass('address-form').props.onSubmit(event()); await turn()
  shortcuts.resolve({ homePath: '/actual/home', directories: [] }); await turn()
  assert.equal(text(f.byClass('address-display')), '/chosen')
  assert.equal(f.calls.some(call => call.path === '/actual/home'), false)
})

test('dragging and keyboard resizing share column widths without sorting or rereading', async t => {
  const f = await mount(t)
  const handle = f.nodes().find(node => node.props?.['aria-label'] === '调整名称列宽')
  const reads = f.calls.length
  handle.props.onPointerdown({ ...event(handle), button: 0, pointerId: 1, clientX: 280 })
  handle.props.onPointermove({ pointerId: 1, clientX: 340 }); await turn()
  assert.equal(handle.props['aria-valuenow'], 340)
  assert.equal(f.nodes().find(node => node.tag === 'col').props.style.width, '340px')
  handle.props.onPointerup({ pointerId: 1 })
  handle.props.onKeydown({ ...event(handle), key: 'ArrowLeft' }); await turn()
  assert.equal(handle.props['aria-valuenow'], 324)
  assert.equal(f.nodes().filter(node => node.tag === 'th' && node.props['aria-sort'] === 'none').length, 4)
  await f.click('大小')
  assert.equal(f.nodes().find(node => node.tag === 'col').props.style.width, '324px')
  assert.equal(f.calls.length, reads)
})

test('history uses cached directories, and failed manual refresh retains rows and selection', async t => {
  const f = await mount(t)
  await f.click('下载')
  const reads = f.calls.length
  await f.click('后退')
  assert.equal(f.calls.length, reads)
  const row = f.nodes().find(node => node.props?.['data-entry-row'] !== undefined)
  row.props.onClick(); await turn()
  const pending = deferred(); f.list = () => pending.promise
  const refresh = f.button('强制刷新当前目录').props.onClick(event()); await turn()
  assert.equal(f.nodes().some(node => node === row), true)
  assert.equal(Boolean(f.byClass('selected-name')), true)
  pending.reject(new Error('disconnected')); await refresh; await turn()
  assert.equal(f.nodes().some(node => node === row), true)
  assert.equal(f.alerts.some(item => item.message.includes('disconnected')), true)
})

test('default opens and context actions follow file types, with open-with submenu, terminal opening and independent property tool', async t => {
  const f = await mount(t)
  const dirEntry = { name: 'subfolder', path: '/home/u/subfolder', kind: 'directory', mode: 0o040755, size: '4096', mtime: 1710000000000 }
  f.entries = [file('image.png'), file('note.txt'), file('archive.zip'), file('binary'), dirEntry]
  await f.click('强制刷新当前目录')
  const row = name => f.nodes().find(node => node.props?.['data-entry-row'] !== undefined && text(node).includes(name))
  await row('image.png').props.onDblclick(); await turn()
  await row('note.txt').props.onDblclick(); await turn()
  const stats = f.stats.length
  await row('archive.zip').props.onDblclick(); await turn()
  assert.equal(f.stats.length, stats)
  assert.deepEqual(f.opened.map(item => item[0]), ['viewer', 'editor'])
  f.textError = Object.assign(new Error('binary'), { code: 'UNSUPPORTED_ENCODING' })
  await row('binary').props.onDblclick(); await turn()
  assert.equal(f.opened.length, 2)
  row('archive.zip').props.onContextmenu(event()); await turn()
  assert.deepEqual(f.menu.items.map(item => item.id), ['entry-open-with', 'entry-download', 'entry-props'])
  assert.deepEqual(f.menu.quickActions.map(item => item.id), ['entry-copy', 'entry-paste-into', 'entry-cut', 'entry-delete', 'entry-rename'])
  const openWith = f.menu.items.find(item => item.id === 'entry-open-with')
  assert.deepEqual(openWith.children.map(item => item.id), ['entry-open-editor', 'entry-open-viewer'])
  await openWith.children.find(item => item.id === 'entry-open-editor').action(); await turn()
  assert.equal(f.opened.at(-1)[0], 'editor')
  f.menu.quickActions.find(item => item.id === 'entry-copy').action()
  assert.equal(f.store.fileClipboard.entry.name, 'archive.zip')
  const pastes = []
  f.store.pasteFileClipboard = async (_window, directory) => { pastes.push(directory); return { state: 'succeeded' } }
  const filePaste = f.menu.quickActions.find(item => item.id === 'entry-paste-into')
  assert.equal(filePaste.disabled, true)
  assert.equal(filePaste.disabledReason, '只能粘贴到文件夹')
  await filePaste.action()
  assert.deepEqual(pastes, [])
  f.menu.items.find(item => item.id === 'entry-props').action(); await turn()
  assert.equal(f.opened.at(-1)[0], 'properties')
  row('subfolder').props.onContextmenu(event()); await turn()
  const folderPaste = f.menu.quickActions.find(item => item.id === 'entry-paste-into')
  assert.equal(folderPaste.disabled, false)
  await folderPaste.action()
  assert.deepEqual(pastes, ['/home/u/subfolder'])
  const dirTerminal = f.menu.items.find(item => item.id === 'entry-open-terminal')
  assert.equal(Boolean(dirTerminal), true)
  dirTerminal.action()
  assert.deepEqual(f.opened.at(-1), ['terminal', { path: '/home/u/subfolder' }, true])
  const shortcut = f.button('下载')
  await shortcut.props.onContextmenu(event(shortcut))
  assert.deepEqual(f.menu.quickActions.map(item => item.id), ['shortcut-paste-downloads'])
  await f.menu.quickActions[0].action()
  await f.click('文件操作菜单')
  await f.menu.quickActions[0].action()
  assert.deepEqual(pastes, ['/home/u/subfolder', '/home/u/Downloads', '/home/u'])
})

test('property component only reads stat and groups full details, never image bytes', async t => {
  const f = await mount(t, PropertiesApp, f => { f.props = { path: '/home/u/image.png' }; f.entries = [file('image.png')] })
  assert.equal(f.stats.length, 1)
  assert.equal(f.previews, 0)
  assert.deepEqual(f.nodes().filter(node => node.tag === 'section').map(node => node.props['aria-label']), ['基本信息', '位置', '权限'])
  assert.equal(text(f.byClass('property-path')), '/home/u/image.png')
})

test('image component renders image controls without a property dump, centers without scrollbars by default and exposes explicit properties', async t => {
  const f = await mount(t, ViewerApp, f => { f.props = { path: '/home/u/image.png' }; f.entries = [file('image.png')] })
  assert.equal(f.previews, 1)
  assert.equal(f.nodes().some(node => node.tag === 'dl'), false)
  const imgNode = f.nodes().find(node => node.tag === 'img')
  assert.equal(Boolean(imgNode), true)
  assert.equal(imgNode.props.style.maxWidth, '100%')
  assert.equal(imgNode.props.style.maxHeight, '100%')
  assert.equal(String(f.byClass('image-area').props.class || '').includes('is-scrollable'), false)
  await f.click('属性')
  assert.equal(f.opened[0][0], 'properties')
})

test('old image window ignores a late stat after connection changes and disables actions', async t => {
  const stat = deferred()
  const f = await mount(t, ViewerApp, f => { f.props = { path: '/home/u/image.png', connectionId: 'c' }; f.stat = () => stat.promise })
  f.store.activeConnection = { connectionId: 'new', homePath: '/home/new' }; await turn()
  stat.resolve(file('image.png')); await turn()
  assert.equal(f.previews, 0)
  assert.equal(f.button('属性').props.disabled, true)
  assert.equal(f.button('下载').props.disabled, true)
  assert.equal(f.nodes().some(node => node.tag === 'img'), false)
})

test('an old property window cannot stat the new connection even if lazily mounted after switching', async t => {
  const f = await mount(t, PropertiesApp, f => { f.props = { path: '/home/u/note.txt', connectionId: 'old' } })
  assert.equal(f.stats.length, 0)
  assert.equal(f.nodes().some(node => node.tag === 'dl'), false)
  assert.equal(f.alerts.some(item => item.message.includes('连接不可用')), true)
  assert.equal(f.nodes().some(node => node.props?.role === 'status' && text(node).includes('连接不可用')), true)
})

function replaceIdentity(f) {
  f.scope = 'local-web:instance-B:account-B:2'
  f.store.configurationIdentity = 'account-B:2'
}
function configureEditor(f) {
  f.props = { windowId: 'editor-window', documentId: 'document', path: '/home/u/note.txt', initialConnectionId: 'c', target: f.store.activeConnection.target }
}

test('image identity: a late preview cannot create an object URL after an identity switch with identical resource IDs', async t => {
  const wait = deferred()
  const f = await mount(t, ViewerApp, f => { f.props = { path: '/home/u/image.png' }; f.entries = [file('image.png')]; f.preview = () => wait.promise })
  assert.equal(f.previews, 1)
  replaceIdentity(f)
  await turn()
  wait.resolve({ blob: new Blob(['old account image']) })
  await turn()
  assert.equal(f.nodes().some(node => node.tag === 'img'), false)
  assert.equal(f.button('下载').props.disabled, true)
  assert.equal(f.button('属性').props.disabled, true)
  assert.equal(f.contexts.every(context => context?.scope === 'local-web:instance-A:account-A:1'), true)
})

test('property identity: late stat data cannot be shown under a replacement account with the same resource IDs', async t => {
  const wait = deferred()
  const f = await mount(t, PropertiesApp, f => { f.props = { path: '/home/u/secret.txt' }; f.stat = () => wait.promise })
  replaceIdentity(f)
  await turn()
  wait.resolve(file('secret.txt'))
  await turn()
  assert.equal(f.nodes().some(node => node.tag === 'dl'), false)
  assert.equal(f.contexts[0]?.scope, 'local-web:instance-A:account-A:1')
})

test('files identity: late open/stat cannot launch an old file under a replacement account', async t => {
  const f = await mount(t)
  const wait = deferred()
  f.stat = () => wait.promise
  const row = f.nodes().find(node => node.props?.['data-entry-row'] !== undefined)
  const work = row.props.onDblclick()
  replaceIdentity(f)
  wait.resolve(file())
  await work
  assert.equal(f.opened.length, 0)
  assert.equal(f.contexts[0]?.scope, 'local-web:instance-A:account-A:1')
})

test('files identity: a pending deletion confirmation cannot submit through a replacement account', async t => {
  const f = await mount(t)
  const row = f.nodes().find(node => node.props?.['data-entry-row'] !== undefined)
  row.props.onContextmenu(event(row))
  const wait = deferred()
  f.confirm = () => wait.promise
  const work = f.menu.quickActions.find(item => item.id === 'entry-delete').action()
  await turn()
  replaceIdentity(f)
  wait.resolve()
  await work
  assert.equal(f.deleted.length, 0)
})

test('files identity: a retained menu action cannot reopen the old entry or set a new-account clipboard', async t => {
  const f = await mount(t)
  const row = f.nodes().find(node => node.props?.['data-entry-row'] !== undefined)
  row.props.onContextmenu(event(row))
  const menu = f.menu
  replaceIdentity(f)
  await turn()
  menu.quickActions.find(item => item.id === 'entry-copy').action()
  menu.items.find(item => item.id === 'entry-props').action()
  assert.equal(Boolean(f.store.fileClipboard), false)
  assert.equal(f.opened.length, 0)
  assert.equal(f.nodes().some(node => node.props?.['data-entry-row'] !== undefined), false)
})

test('editor identity: a retained draft cannot save through a replacement account with identical resource IDs', async t => {
  const f = await mount(t, EditorDocument, configureEditor)
  f.editor.dispatch({ changes: { from: 0, to: f.editor.state.doc.length, insert: 'unsaved original draft' } })
  replaceIdentity(f)
  await turn()
  assert.equal(await f.save(), false)
  assert.equal(f.saves.length, 0)
  assert.equal(f.dirty, true)
  assert.equal(f.editor.state.doc.toString(), 'unsaved original draft')
})

test('editor identity: an overwrite confirmation cannot borrow a replacement account while it is pending', async t => {
  const f = await mount(t, EditorDocument, configureEditor)
  f.saveError = new Error('FILE_CONFLICT')
  await f.save()
  await turn()
  delete f.saveError
  f.saves.length = 0
  f.editor.dispatch({ changes: { from: 0, to: f.editor.state.doc.length, insert: 'draft' } })
  const wait = deferred()
  f.confirm = () => wait.promise
  const pending = f.button('确认覆盖当前版本')
  assert.equal(Boolean(pending), true)
  const work = pending.props.onClick()
  await turn()
  replaceIdentity(f)
  await turn()
  wait.resolve()
  await work
  assert.equal(f.saves.length, 0)
})

test('editor identity: same-target draft recovery remains available only within the original desktop identity', async t => {
  const f = await mount(t, EditorDocument, configureEditor)
  f.editor.dispatch({ changes: { from: 0, to: f.editor.state.doc.length, insert: 'recoverable draft' } })
  f.store.activeConnection = { ...f.store.activeConnection, connectionId: 'new' }
  await turn()
  await f.click('核对新版本并恢复草稿')
  assert.equal(f.recoveredId, 'new')
  assert.equal(f.editor.state.doc.toString(), 'recoverable draft')
  assert.equal(f.dirty, true)
  assert.equal(f.saves.length, 0)
  replaceIdentity(f)
  f.store.activeConnection = { ...f.store.activeConnection, connectionId: 'new-account-connection' }
  await turn()
  assert.equal(Boolean(f.button('核对新版本并恢复草稿')), false)
})

test('editor identity: an initial read arriving after replacement cannot create an editor', async t => {
  const wait = deferred()
  const f = await mount(t, EditorDocument, f => { configureEditor(f); f.read = () => wait.promise })
  replaceIdentity(f)
  wait.resolve({ path: f.props.path, text: 'old secret', version: 'old', newline: 'lf' })
  await turn()
  assert.equal(Boolean(f.editor), false)
  assert.equal(f.reads[0].context.scope, 'local-web:instance-A:account-A:1')
})

test('editor identity: a late save receipt cannot mark the retained original draft as saved', async t => {
  const f = await mount(t, EditorDocument, configureEditor)
  f.editor.dispatch({ changes: { from: 0, to: f.editor.state.doc.length, insert: 'keep this draft' } })
  const wait = deferred()
  f.saveReply = () => wait.promise
  const work = f.save()
  replaceIdentity(f)
  wait.resolve({ state: 'succeeded', result: { newVersion: 'late-version' } })
  assert.equal(await work, false)
  assert.equal(f.dirty, true)
  assert.equal(f.savedPath, undefined)
  assert.equal(f.editor.state.doc.toString(), 'keep this draft')
  assert.equal(f.saves[0].context.scope, 'local-web:instance-A:account-A:1')
})

test('editor identity: an open save-as picker closes on replacement without submitting or losing the draft', async t => {
  const f = await mount(t, EditorDocument, configureEditor)
  f.editor.dispatch({ changes: { from: 0, to: f.editor.state.doc.length, insert: 'save-as draft' } })
  const work = f.button('另存为').props.onClick()
  await turn()
  assert.equal(f.nodes().some(node => node.props?.role === 'dialog'), true)
  replaceIdentity(f)
  await work
  await turn()
  assert.equal(f.nodes().some(node => node.props?.role === 'dialog'), false)
  assert.equal(f.saves.length, 0)
  assert.equal(f.editor.state.doc.toString(), 'save-as draft')
})

test('editor identity: a recovery confirmation cannot associate a draft after account replacement', async t => {
  const f = await mount(t, EditorDocument, configureEditor)
  f.editor.dispatch({ changes: { from: 0, to: f.editor.state.doc.length, insert: 'recovery draft' } })
  f.store.activeConnection = { ...f.store.activeConnection, connectionId: 'new' }
  const wait = deferred()
  f.confirm = () => wait.promise
  await turn()
  const work = f.button('核对新版本并恢复草稿').props.onClick()
  await turn()
  replaceIdentity(f)
  wait.resolve()
  await work
  assert.equal(f.recoveredId, undefined)
  assert.equal(f.editor.state.doc.toString(), 'recovery draft')
  assert.equal(f.dirty, true)
  assert.equal(f.saves.length, 0)
})

test('editor tabs and toolbar: borderless tabs show dirty dot on close button and toolbar offers minimalist icons with encoding selector', async t => {
  const closed = []
  const f = await mount(t, EditorApp, f => {
    f.props = { windowId: 'editor-window' }
    f.store.windows = [{
      windowId: 'editor-window',
      appId: 'editor',
      activeDocumentId: 'doc-1',
      documents: [
        { id: 'doc-1', path: '/home/u/very-long-configuration-filename.conf', label: 'very-long-configuration-filename.conf', connectionId: 'c', target: f.store.activeConnection.target, dirty: false }
      ]
    }]
    f.store.setEditorDocumentDirty = (_winId, docId, value) => {
      const doc = f.store.windows[0].documents.find(item => item.id === docId)
      if (doc) doc.dirty = value.dirty
      f.dirty = value.dirty
      f.save = value.saveHandler
    }
    f.store.requestCloseDocument = async (winId, docId) => {
      closed.push([winId, docId])
      return true
    }
  })

  const tabBtn = f.nodes().find(node => node.props?.role === 'tab')
  assert.equal(tabBtn.props.title, '/home/u/very-long-configuration-filename.conf')
  assert.equal(text(tabBtn).trim(), 'very-long-configuration-filename.conf')

  const closeBtn = f.byClass('tab-close-btn')
  assert.equal(Boolean(f.byClass('tab-dirty-dot')), false)

  // Save and Save-As are icon-only buttons with title tooltips
  const saveBtn = f.button('保存')
  const saveAsBtn = f.button('另存为')
  assert.equal(text(saveBtn).trim(), '')
  assert.equal(text(saveAsBtn).trim(), '')
  assert.equal(Boolean(saveBtn.props.title), true)
  assert.equal(Boolean(saveAsBtn.props.title), true)

  // Encoding dropdown has common options and updates dirty/bom state
  const encodingSelect = f.nodes().find(node => node.tag === 'select' && node.props['aria-label'] === '编码类型')
  assert.equal(Boolean(encodingSelect), true)
  assert.deepEqual(encodingSelect.options.map(opt => opt.props.value), ['utf-8', 'utf-8-bom', 'gbk', 'gb18030', 'iso-8859-1'])

  await f.update(encodingSelect, 'utf-8-bom')
  await encodingSelect.props.onChange?.()
  await turn()
  assert.equal(f.dirty, true)
  assert.equal(Boolean(f.byClass('tab-dirty-dot')), true)
  assert.equal(String(closeBtn.props.class || '').includes('is-dirty'), true)

  await closeBtn.props.onClick(event(closeBtn))
  assert.deepEqual(closed, [['editor-window', 'doc-1']])
})

test('editor untitled document and save-picker: hides redundant untitled/unsaved text, uses icon-only up/refresh, caches parent directory and shows loading spinner', async t => {
  const dirEntry = { name: 'sub', path: '/home/u/sub', kind: 'directory', mode: 0o040755, size: '4096', mtime: 1710000000000 }
  const subFile = { name: 'inside.txt', path: '/home/u/sub/inside.txt', kind: 'file', mode: 0o100640, size: '12', mtime: 1710000000000 }
  let subWait = null
  const f = await mount(t, EditorDocument, f => {
    f.props = { windowId: 'editor-window', documentId: 'doc-untitled', path: '', initialConnectionId: 'c', target: f.store.activeConnection.target }
    f.list = options => {
      if (options.path === '/home/u/sub') return subWait ? subWait.promise : page('/home/u/sub', [subFile])
      return page(options.path, [dirEntry, file('root.txt')])
    }
  })

  // Untitled document does not render '未命名文档' or '未保存的新文档' in toolbar
  assert.equal(Boolean(f.byClass('meta-path')), false)
  assert.equal(Boolean(f.byClass('meta-badge')), false)
  assert.equal(f.nodes().some(node => text(node).includes('未命名文档') || text(node).includes('未保存的新文档')), false)

  // Open save picker via save button on untitled document
  const saveWork = f.button('保存').props.onClick()
  await turn()
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].path, '/home/u')

  // Up and Refresh buttons are icon-only (no '上一级' text)
  const upBtn = f.button('上一级')
  const refreshBtn = f.button('刷新目录')
  assert.equal(Boolean(upBtn), true)
  assert.equal(Boolean(refreshBtn), true)
  assert.equal(text(upBtn).trim(), '')
  assert.equal(text(refreshBtn).trim(), '')

  // Directory entries do not render '进入目录' or '选择文件' text
  const entryBtns = f.nodes().filter(node => String(node.props?.class || '').split(' ').includes('picker-entry-btn'))
  assert.equal(entryBtns.length, 2)
  assert.equal(entryBtns.some(btn => text(btn).includes('进入目录') || text(btn).includes('选择文件')), false)

  // Entering subdirectory with network delay shows loading spinner
  subWait = deferred()
  const subBtn = entryBtns.find(btn => text(btn).trim() === 'sub')
  const navWork = subBtn.props.onClick()
  await turn()
  assert.equal(Boolean(f.byClass('picker-loading')), true)
  assert.equal(Boolean(f.byClass('picker-loading-spinner')), true)
  subWait.resolve(page('/home/u/sub', [subFile]))
  await navWork
  await turn()
  assert.equal(Boolean(f.byClass('picker-loading')), false)
  assert.equal(f.calls.length, 2)

  // Going back to parent directory uses cache without a new network request
  await f.click('上一级')
  assert.equal(f.calls.length, 2)
  assert.equal(f.nodes().some(node => String(node.props?.class || '').includes('picker-entry-btn') && text(node).trim() === 'root.txt'), true)

  // Manual refresh button forces a network reload of the current directory
  await f.click('刷新目录')
  assert.equal(f.calls.length, 3)
  assert.equal(f.calls.at(-1).path, '/home/u')

  // Submitting save target keeps picker open with loading button until both remote save and directory reconcile finish
  const nameInput = f.nodes().find(node => node.tag === 'input' && node.props.placeholder === '输入保存文件名')
  await f.update(nameInput, 'new-note.txt')
  const saveWait = deferred()
  const reconcileWait = deferred()
  f.stat = path => reconcileWait.promise.then(() => ({ name: 'new-note.txt', path, kind: 'file', mode: 0o100640, size: '5', mtime: 1710000000000 }))
  f.saveReply = () => saveWait.promise
  const pickerFooter = f.byClass('picker-footer')
  const submitWork = pickerFooter.props.onSubmit(event(pickerFooter))
  await turn()
  // Picker remains open and submit button shows loading state while saveRemoteTextFile is pending
  assert.equal(Boolean(f.byClass('save-picker')), true)
  const submitBtn = f.nodes().find(node => node.tag === 'button' && node.props?.type === 'submit' && String(node.props?.class || '').includes('is-primary'))
  assert.equal(Boolean(submitBtn?.props.disabled), true)
  assert.equal(text(submitBtn).includes('保存中…'), true)
  assert.equal(Boolean(f.byClass('btn-spin-icon')), true)

  saveWait.resolve({ state: 'succeeded', result: { newVersion: 'v-saved' } })
  await turn()
  // Picker still remains open while directory cache reconcile is pending
  assert.equal(Boolean(f.byClass('save-picker')), true)
  assert.equal(Boolean(submitBtn?.props.disabled), true)

  reconcileWait.resolve()
  await submitWork
  await saveWork
  await turn()
  assert.equal(Boolean(f.byClass('save-picker')), false)
  assert.equal(f.savedPath, '/home/u/new-note.txt')
})

function wifiState() {
  return { capability: { readable: true, writable: true, details: { checkpointTransactionVersion: 1 } },
    adapters: [{ id: 'wifi-1', name: 'Wireless', currentNetwork: null, ipAddresses: [] }],
    networks: [{ networkId: 'network-1', adapterId: 'wifi-1', ssidDisplay: 'Original Wi-Fi', security: 'wpa2-psk', signal: 70 }] }
}

function networkCapability(part, overrides = {}) {
  return { id: `network.${part}`, provider: 'iproute2/sysfs', state: 'available', readable: true, writable: false,
    reasonCode: null, providerVersion: null, details: { message: `network ${part}`, partial: false }, observedAt: 10, ...overrides }
}
function networkState() {
  const hardware = { devicePath: '/sys/devices/pci0000:00/0000:00:01.0', bus: 'pci', driver: 'virtio_net', permanentMac: null,
    driverVersion: null, firmwareVersion: null, busInfo: null, vendorId: '0x1af4', deviceId: '0x1000', subsystemVendorId: null,
    subsystemDeviceId: null, manufacturer: null, product: null, speedMbps: 1000, duplex: 'full', driverReasonCode: null }
  const address = { family: 'inet', address: '192.0.2.7', prefixLength: 24, netmask: '255.255.255.0', scope: 'global', broadcast: '192.0.2.255', peer: null, validLifetime: 3600, preferredLifetime: 1800 }
  return { capability: { id: 'network', provider: 'NetworkManager', state: 'missing-dependency', readable: false, writable: false, reasonCode: 'NM_NOT_RUNNING', details: null }, adapters: [], networks: [], observedAt: 10,
    inventory: { observedAt: 10, capabilities: ['interfaces', 'addresses', 'routes', 'dns', 'hardware'].map(id => networkCapability(id)),
      interfaces: [
        { id: '2', ifindex: 2, name: 'enp1s0', kind: 'ether', hardwareClass: 'hardware', medium: 'ethernet', adminUp: true, carrier: true, operstate: 'up', mac: '02:00:00:00:00:01', mtu: 1500, master: null, link: null, hardware,
          statistics: { rx_bytes: '18446744073709551615', tx_packets: '10' }, addresses: [address, { ...address, family: 'inet6', address: '2001:db8::7', prefixLength: 64, netmask: null, broadcast: null, validLifetime: 4294967295 }] },
        { id: '4', ifindex: 4, name: 'veth0', kind: 'veth', hardwareClass: 'virtual', medium: 'other', adminUp: false, carrier: false, operstate: 'down', mac: '02:00:00:00:00:02', mtu: 1500, master: 'br0', link: 5,
          hardware: { ...hardware, devicePath: null, bus: null, driver: null }, statistics: {}, addresses: [] }
      ],
      routes: [{ family: 'inet', destination: 'default', gateway: '192.0.2.1', device: 'enp1s0', metric: 100, table: 'main', protocol: 'dhcp', type: 'unicast', nextHops: [] }],
      dns: { source: 'resolv.conf', resolvConfServers: ['127.0.0.53'], stubResolvers: ['127.0.0.53'], servers: [], searchDomains: ['example.test'], links: [] }
    }
  }
}
const panelText = f => f.nodes().filter(node => node.tag === 'section' && node.props?.class === 'network-info').map(text).join('')
const chooseInterface = async (f, name) => {
  const button = f.nodes().find(node => node.tag === 'button' && String(node.props?.class || '').split(' ').includes('network-interface') && walk(node).some(child => child.tag === 'strong' && text(child) === name))
  assert.equal(Boolean(button), true)
  await button.props.onClick(event(button)); await turn()
}
const toggleSystemInterfaces = async f => f.click(text(f.byClass('network-group-toggle')).trim())

test('network: settings renders the complete baseline without helper/NM and keeps Wi-Fi separate', async t => {
  const state = networkState()
  const f = await mount(t, SettingsApp, f => {
    f.store.windows = [{ windowId: 'files-window', payload: { initialTab: 'network' } }]
    f.store.capabilitiesMap.set('network', state.capability)
    f.systemRead = () => state
  })
  assert.equal(Boolean(f.button('网络')), true)
  assert.match(panelText(f), /enp1s0.*有线/s)
  assert.doesNotMatch(panelText(f), /veth0/)
  assert.match(panelText(f), /192\.0\.2\.7\/24/)
  await chooseInterface(f, 'enp1s0')
  assert.match(panelText(f), /255\.255\.255\.0/)
  assert.match(panelText(f), /2001:db8::7\/64/)
  assert.match(panelText(f), /本地 DNS stub.*127\.0\.0\.53/s)
  assert.equal(f.systemReads.some(read => read.section === 'network-details'), false)
  const wifiToggle = f.button('Wi-Fi 连接')
  assert.equal(wifiToggle.props['aria-expanded'], false)
  assert.equal(f.nodes().some(node => node.props?.id === wifiToggle.props['aria-controls']), true)
  assert.equal(f.nodes().some(node => node.tag === 'form'), false)
  await f.click('Wi-Fi 连接')
  assert.equal(f.button('Wi-Fi 连接').props['aria-expanded'], true)
  assert.equal(Boolean(f.button('查看 Wi-Fi 能力诊断')), true)
  await toggleSystemInterfaces(f)
  assert.match(panelText(f), /veth0.*软件虚拟.*已停用/s)
  await chooseInterface(f, 'veth0')
  assert.match(panelText(f), /该接口当前未分配 IP 地址/)
  assert.equal(f.actions.length, 0)
})

for (const [size, label] of [['1x1', '打开网络设置'], ['2x1', '网络设置'], ['2x2', '打开设置']]) {
  test(`network: ${size} tile summarizes wired interfaces without NM and opens network settings`, async t => {
    const state = networkState()
    const f = await mount(t, SystemControls, f => {
      f.props = { section: 'wifi', tile: true, size }
      f.systemRead = () => state
      f.store.toggleLauncher = () => {}
      f.store.capabilitiesMap.set('network', state.capability)
    })
    assert.match(text(f.byClass('tile-summary')), /enp1s0/)
    assert.equal(f.nodes().some(node => node.tag === 'form'), false)
    assert.deepEqual(f.systemReads.map(read => read.section), ['network'])
    if (size === '1x1') {
      await f.click(label)
      assert.deepEqual(f.opened.at(-1), ['settings', { initialTab: 'network' }])
    } else {
      // 2x1/2x2 settings and refresh actions live in the tile header menu, not the tile body.
      assert.equal(Boolean(f.button(label)), false)
    }
    assert.equal(f.actions.length, 0)
  })
}

for (const size of ['1x1', '2x1', '2x2']) {
  test(`network: ${size} has a distinct information budget with two active links`, async t => {
    const state = networkState(), wired = state.inventory.interfaces[0]
    state.inventory.dns.links.push({ ifindex: wired.ifindex, name: wired.name, servers: ['192.0.2.53'], domains: [] })
    state.inventory.interfaces.push({ ...wired, id: 'wlan0', ifindex: 8, name: 'wlan0', medium: 'wireless', addresses: [{ ...wired.addresses[1], address: 'fd00::1234' }] })
    const f = await mount(t, SystemControls, f => { f.props = { section: 'wifi', tile: true, size }; f.systemRead = () => state })
    const content = text(f.byClass('tile-summary'))
    assert.match(content, /enp1s0/)
    assert.equal(content.includes('wlan0'), size !== '1x1')
    assert.equal(content.includes('MAC 地址'), size === '2x2')
    assert.equal(content.includes('192.0.2.53'), size === '2x2')
    assert.equal(content.includes('2001:db8::7'), size === '2x2')
    assert.equal(content.split('192.0.2.7').length - 1, 1)
    assert.deepEqual(f.systemReads.map(read => read.section), ['network'])
    if (size === '2x2') assert.deepEqual(walk(f.byClass('tile-network-fields')).filter(node => node.tag === 'dt').map(text), ['IPv4', 'IPv6', '接口 DNS', 'MAC 地址'])
  })
}

test('network: settings cards expose key fields and semantic tags before requesting optional hardware details', async t => {
  const state = networkState()
  const f = await mount(t, NetworkInfoPanel, f => { f.props = { state, refreshing: false } })
  const card = f.byClass('network-interface'), content = text(card)
  for (const value of ['IPv4', '192.0.2.7/24', 'IPv6', '2001:db8::7/64', '本地 DNS stub', '127.0.0.53', 'MAC 地址', '02:00:00:00:00:01']) assert.equal(content.includes(value), true)
  const tags = walk(card).filter(node => String(node.props?.class || '').split(' ').includes('network-tag'))
  assert.deepEqual(tags.map(text), ['有线', '硬件关联', '链路已连接', '默认路由'])
  assert.equal(tags.some(node => String(node.props.class).includes('is-success')), true)
  assert.equal(card.props['aria-expanded'], false)
  assert.equal(Boolean(f.byClass('network-selected')), false)
  assert.equal(Boolean(f.button('更多信息')), false)
  await chooseInterface(f, 'enp1s0')
  for (const value of ['virtio_net', 'pci', '1000 Mb/s']) assert.equal(panelText(f).includes(value), true)
  assert.equal(f.systemReads.length, 0)
  assert.equal(f.button('更多信息').props['aria-expanded'], false)
})

test('network: settings groups keep default-route virtual and unknown interfaces visible, with system count and lazy folding', async t => {
  const state = networkState(), base = state.inventory.interfaces[0]
  Object.assign(state.inventory.interfaces[1], { adminUp: true, carrier: true, operstate: 'up', addresses: base.addresses })
  state.inventory.interfaces.push(
    { ...base, id: 'br', ifindex: 5, name: 'br0', hardwareClass: 'virtual', medium: 'other' },
    { ...base, id: 'unknown', ifindex: 6, name: 'unknown0', hardwareClass: 'unknown', medium: 'unknown', adminUp: false, addresses: [] },
    { ...base, id: 'lo', ifindex: 1, name: 'lo', kind: 'loopback', hardwareClass: 'virtual', medium: 'other' }
  )
  state.inventory.routes[0].nextHops.push({ device: 'br0', gateway: '192.0.2.1', weight: 1 })
  const before = JSON.stringify(state)
  const f = await mount(t, NetworkInfoPanel, f => { f.props = { state, refreshing: false } })
  const names = () => f.nodes().filter(node => node.tag === 'strong' && node.parent?.props?.class === 'network-card-header').map(text)
  assert.deepEqual(names(), ['br0', 'enp1s0', 'unknown0'])
  const toggle = f.byClass('network-group-toggle')
  assert.equal(text(toggle).trim(), '虚拟与系统接口（2）')
  assert.equal(toggle.props['aria-expanded'], false)
  assert.equal(f.nodes().some(node => node.props?.id === toggle.props['aria-controls']), true)
  assert.equal(Boolean(f.button('全部接口')), false)
  await toggleSystemInterfaces(f)
  assert.equal(f.byClass('network-group-toggle').props['aria-expanded'], true)
  assert.deepEqual(names(), ['br0', 'enp1s0', 'unknown0', 'veth0', 'lo'])
  await chooseInterface(f, 'veth0')
  assert.equal(f.byClass('network-selected').props['aria-label'], 'veth0 网络详情')
  await toggleSystemInterfaces(f)
  assert.equal(Boolean(f.byClass('network-selected')), false)
  await toggleSystemInterfaces(f)
  assert.equal(f.nodes().filter(node => node.tag === 'button' && node.props?.class === 'network-interface').every(node => node.props['aria-expanded'] === false), true)
  assert.equal(f.systemReads.length, 0)
  assert.equal(JSON.stringify(state), before)
})

test('network: interface details belong to their own card, only one opens, and the top more entry remains lazy', async t => {
  const state = networkState(), base = state.inventory.interfaces[0]
  state.inventory.interfaces.push({ ...base, id: 'wlan', ifindex: 8, name: 'wlan0', medium: 'wireless' })
  const f = await mount(t, NetworkInfoPanel, f => { f.props = { state, refreshing: false }; f.systemRead = () => state })
  const first = f.byClass('network-interface')
  assert.equal(f.nodes().some(node => node.props?.id === first.props['aria-controls']), true)
  await chooseInterface(f, 'enp1s0')
  const detail = f.byClass('network-selected'), wrapper = detail.parent, card = wrapper.parent
  assert.equal(card.tag, 'li')
  assert.equal(card.props.class.includes('network-interface-card'), true)
  assert.equal(card.children[0].props['aria-controls'], wrapper.props.id)
  assert.equal(card.children[0].props['aria-expanded'], true)
  assert.equal(detail.children[0].tag, 'header')
  assert.equal(walk(detail.children[0]).some(node => node === f.button('更多信息')), true)
  assert.equal(text(detail.children[0]).includes('更多信息'), true)
  assert.equal(f.systemReads.length, 0)
  await f.click('更多信息')
  const content = walk(f.byClass('network-selected'))
  assert.equal(content.indexOf(f.byClass('network-more')) < content.findIndex(node => node.tag === 'h5' && text(node) === '网关与解析配置'), true)
  assert.equal(f.systemReads.length, 1)
  await chooseInterface(f, 'wlan0')
  assert.equal(f.nodes().filter(node => String(node.props?.class || '').split(' ').includes('network-selected')).length, 1)
  assert.equal(f.byClass('network-selected').props['aria-label'], 'wlan0 网络详情')
  assert.equal(f.button('更多信息').props['aria-expanded'], false)
  await chooseInterface(f, 'wlan0')
  assert.equal(Boolean(f.byClass('network-selected')), false)
  await chooseInterface(f, 'enp1s0'); await f.click('更多信息')
  assert.equal(f.systemReads.length, 1)
  assert.equal(f.actions.length, 0)
})

test('network: an all-virtual settings snapshot offers a folded list instead of claiming no interfaces', async t => {
  const state = networkState()
  state.inventory.interfaces.shift(); state.inventory.routes = []
  const f = await mount(t, NetworkInfoPanel, f => { f.props = { state, refreshing: false } })
  assert.match(panelText(f), /常用接口（0）.*未发现常用接口.*虚拟与系统接口（1）/s)
  assert.doesNotMatch(panelText(f), /当前网络命名空间未发现接口|veth0/)
  await toggleSystemInterfaces(f)
  assert.match(panelText(f), /veth0/)
  await chooseInterface(f, 'veth0')
  assert.match(text(f.byClass('network-selected')), /该接口当前未分配 IP 地址/)
  assert.equal(f.systemReads.length, 0)
})

test('network: regrouping a selected virtual route closes hidden details, and identity change resets the system group', async t => {
  const state = networkState(), item = state.inventory.interfaces[1]
  state.inventory.routes.push({ ...state.inventory.routes[0], device: item.name, metric: 200 })
  const f = await mount(t, NetworkInfoPanel, f => { f.props = reactive({ state, refreshing: false }) })
  await chooseInterface(f, 'veth0')
  f.props.state.inventory.routes.pop(); await turn()
  assert.equal(Boolean(f.byClass('network-selected')), false)
  await toggleSystemInterfaces(f)
  await chooseInterface(f, 'veth0')
  replaceIdentity(f); await turn()
  assert.equal(f.byClass('network-group-toggle').props['aria-expanded'], false)
  assert.equal(Boolean(f.byClass('network-selected')), false)
  assert.equal(f.systemReads.length, 0)
})

test('network: tray updates cached network state every 30 seconds only while open and never automatically scans', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => wifiState() })
  t.mock.timers.tick(60000); await turn()
  assert.equal(f.systemReads.length, 1)
  await f.click('打开网络菜单')
  const before = f.systemReads.length
  t.mock.timers.tick(29999); await turn()
  assert.equal(f.systemReads.length, before)
  t.mock.timers.tick(1); await turn()
  assert.equal(f.systemReads.length, before + 1)
  assert.equal(f.actions.length, 0)
  const wait = deferred(); f.systemRead = () => wait.promise
  t.mock.timers.tick(30000); await turn()
  t.mock.timers.tick(90000); await turn()
  assert.equal(f.systemReads.length, before + 2)
  wait.resolve(wifiState()); await turn()
  await f.click('打开网络菜单')
  t.mock.timers.tick(60000); await turn()
  assert.equal(f.systemReads.length, before + 2)
})

test('network: identity changes close the tray and stop its interval without accepting an old receipt', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => wifiState() })
  await f.click('打开网络菜单')
  const wait = deferred(); f.systemRead = () => wait.promise
  t.mock.timers.tick(30000); await turn()
  replaceIdentity(f); f.store.isConnected = false; await turn()
  const before = f.systemReads.length
  wait.resolve(wifiState()); await turn()
  t.mock.timers.tick(60000); await turn()
  assert.equal(f.systemReads.length, before)
  assert.equal(Boolean(f.byClass('network-quick-menu')), false)
  assert.equal(f.alerts.length, 0)
})

test('network: a 30s list refresh preserves a password for the same device/network and does not scan', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => wifiState() })
  await f.click('打开网络菜单'); await f.click('选择 Original Wi-Fi')
  await f.update(f.nodes().find(node => node.props?.type === 'password'), 'unfinished-password')
  await f.update(f.nodes().find(node => node.props?.type === 'checkbox'), true)
  t.mock.timers.tick(30000); await turn()
  assert.equal(f.nodes().find(node => node.props?.type === 'password').value, 'unfinished-password')
  assert.equal(f.nodes().find(node => node.props?.type === 'checkbox').checked, true)
  assert.equal(f.actions.length, 0)
  assert.equal(f.systemReads.length, 3)
})

for (const change of ['device', 'security', 'selected network disappears']) {
  test(`network: a 30s refresh clears credentials when ${change}`, async t => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
    const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => wifiState() })
    await f.click('打开网络菜单'); await f.click('选择 Original Wi-Fi')
    await f.update(f.nodes().find(node => node.props?.type === 'password'), 'must-clear-after-change')
    await f.update(f.nodes().find(node => node.props?.type === 'checkbox'), true)
    const changed = wifiState()
    if (change === 'device') {
      changed.adapters[0].id = 'wifi-2'
      changed.networks[0].adapterId = 'wifi-2'
    } else if (change === 'security') changed.networks[0].security = 'wpa3-sae'
    else changed.networks = []
    f.systemRead = () => changed
    t.mock.timers.tick(30000); await turn()
    if (change === 'selected network disappears') {
      assert.equal(f.nodes().some(node => node.props?.type === 'password'), false)
      f.systemRead = () => wifiState()
      t.mock.timers.tick(30000); await turn()
    }
    assert.equal(f.nodes().find(node => node.props?.type === 'password').value, '')
    assert.equal(f.nodes().find(node => node.props?.type === 'checkbox').checked, false)
    assert.equal(f.actions.length, 0)
  })
}

for (const [medium, expected] of [['ethernet', 'M5 3h14'], ['wireless', 'M2 8a16'], ['other', 'M8 3h8']]) {
  test(`network: tray icon follows the primary ${medium} link`, async t => {
    const state = networkState(); state.inventory.interfaces[0].medium = medium
    const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => state })
    assert.equal(walk(f.button('打开网络菜单')).find(node => node.tag === 'path').props.d.startsWith(expected), true)
  })
}

test('network: unavailable Wi-Fi switch shows actual state, is guarded and keeps readable networks', async t => {
  const state = wifiState(); state.adapters[0].enabled = true
  const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => state })
  await f.click('打开网络菜单')
  const toggle = f.button('Wi-Fi 开关')
  assert.equal(toggle.props.role, 'switch')
  assert.equal(toggle.props['aria-checked'], true)
  assert.equal(toggle.props.disabled, true)
  assert.match(text(f.byClass('wifi-panel')), /Wi-Fi 开关暂不可用，请前往环境诊断/)
  assert.equal(Boolean(f.button('选择 Original Wi-Fi')), true)
  await f.click('Wi-Fi 开关')
  assert.equal(f.actions.length, 0)
})

test('network: explicitly supported switch waits for risk confirmation and does not optimistically change device state', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const state = wifiState(); state.adapters[0].enabled = true; state.capability.details.networkSwitchTransactionVersion = 1
  const wait = deferred(); let confirmations = 0
  const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => state; f.confirm = () => { confirmations++; return wait.promise } })
  await f.click('打开网络菜单'); await f.click('Wi-Fi 开关')
  const before = f.systemReads.length
  t.mock.timers.tick(60000); await turn()
  assert.equal(f.systemReads.length, before)
  assert.equal(f.actions.length, 0)
  assert.equal(f.button('Wi-Fi 开关').props['aria-checked'], true)
  assert.equal(f.button('网络设置').props.disabled, true)
  wait.resolve(); await turn()
  assert.equal(confirmations, 1)
  assert.deepEqual(f.actions[0].body, { action: 'network.set-enabled', params: { adapterId: 'wifi-1', enabled: false } })
  assert.equal(f.button('Wi-Fi 开关').props['aria-checked'], true)
})

test('network: failed tray refresh gives only a short diagnosis prompt, no raw backend details', async t => {
  const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => networkState() })
  f.systemRead = () => { throw new Error('NM_DBUS_ERROR secret dependency detail') }
  await f.click('打开网络菜单')
  assert.match(text(f.byClass('network-quick-menu')), /网络暂不可用，请前往环境诊断/)
  assert.doesNotMatch(text(f.byClass('network-quick-menu')), /NM_DBUS_ERROR|secret dependency/)
  assert.doesNotMatch(f.button('打开网络菜单').props.title, /NM_DBUS_ERROR|secret dependency/)
  assert.equal(f.alerts.length, 0)
})

test('network: tray opens current IP and Wi-Fi menu without jumping directly to settings', async t => {
  const f = await mount(t, SystemControls, f => {
    f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => networkState(); f.store.toggleLauncher = () => {}
  })
  assert.match(f.button('打开网络菜单').props.title, /网络 · 有线 enp1s0 · 192\.0\.2\.7/)
  assert.equal(Boolean(f.byClass('network-quick-menu')), false)
  await f.click('打开网络菜单')
  assert.equal(f.button('打开网络菜单').props['aria-expanded'], true)
  assert.match(text(f.byClass('network-quick-menu')), /有线.*enp1s0.*192\.0\.2\.7/s)
  assert.equal(f.nodes().some(node => node.tag === 'footer'), false)
  assert.equal(Boolean(f.button('关闭菜单')), false)
  assert.equal(text(f.button('网络设置')), '')
  assert.equal(text(f.button('环境诊断')), '')
  assert.equal(f.opened.length, 0)
  await f.click('网络设置')
  assert.deepEqual(f.opened.at(-1), ['settings', { initialTab: 'network' }])
  assert.equal(f.actions.length, 0)
})

for (const props of [{ section: 'network' }, { section: 'wifi', tile: true, size: '2x2' }, { compact: true, pin: 'wifi' }]) {
  test(`network: first automatic read and manual refresh without periodic network reads (${JSON.stringify(props)})`, async t => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
    const wait = deferred()
    const f = await mount(t, SystemControls, f => { f.props = props; f.systemRead = () => networkState() })
    assert.equal(f.systemReads.length, 1)
    t.mock.timers.tick(30000); await turn()
    assert.equal(f.systemReads.length, 1)
    if (props.compact) await f.click('打开网络菜单')
    if (props.tile) {
      // Tile refresh moved to the header menu; the tile body keeps read-only summary only.
      assert.equal(Boolean(f.button('刷新网络信息')), false)
      return
    }
    const before = f.systemReads.length
    f.systemRead = () => wait.promise
    const work = f.button('刷新网络信息').props.onClick(event())
    await turn()
    assert.equal(f.button('刷新网络信息').props.disabled, true)
    await f.click('刷新网络信息')
    assert.equal(f.systemReads.length, before + 1)
    wait.resolve(networkState()); await work; await turn()
    assert.equal(f.button('刷新网络信息').props.disabled, false)
  })
}

test('network: diagnostics periodically samples overview but does not reread network, and includes Wi-Fi service diagnostics without store capability', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const f = await mount(t, TasksDiagnosticsApp, f => {
    f.props = { mode: 'diagnostics' }
    f.systemRead = section => section === 'overview' ? { hostname: 'host' } : networkState()
  })
  t.mock.timers.tick(5000); await turn()
  t.mock.timers.tick(5000); await turn()
  assert.equal(f.systemReads.filter(read => read.section === 'network').length, 1)
  assert.equal(f.systemReads.filter(read => read.section === 'overview').length, 3)
  assert.equal(f.nodes().some(node => node.tag === 'article' && /Wi-Fi 控制.*NM_NOT_RUNNING.*NetworkManager 未运行/s.test(text(node))), true)
})

test('network: mixed system controls keep resource/audio polling without accidentally reading network again', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const f = await mount(t, SystemControls, f => { f.systemRead = () => ({ ...networkState(), devices: [] }) })
  t.mock.timers.tick(5000); await turn()
  assert.equal(f.systemReads.filter(read => read.section === 'network').length, 1)
  for (const section of ['overview', 'audio', 'bluetooth']) assert.equal(f.systemReads.filter(read => read.section === section).length, 2)
})

test('network: Wi-Fi checkpoint incompatibility is independently explained by environment diagnostics', async t => {
  const state = networkState()
  state.capability = { ...state.capability, state: 'unsupported-version', readable: true, writable: false, reasonCode: 'CHECKPOINT_UNAVAILABLE' }
  const f = await mount(t, TasksDiagnosticsApp, f => { f.props = { mode: 'diagnostics' }; f.systemRead = section => section === 'overview' ? { hostname: 'host' } : state })
  assert.equal(f.nodes().some(node => node.tag === 'article' && /Wi-Fi 控制.*CHECKPOINT_UNAVAILABLE.*缺少安全回滚保护/s.test(text(node))), true)
})

test('network: diagnostics explains an unavailable global Wi-Fi switch separately from protected connection support', async t => {
  const state = { ...networkState(), ...wifiState() }
  state.capability = { ...state.capability, id: 'network', state: 'available', observedAt: 10 }
  const f = await mount(t, TasksDiagnosticsApp, f => { f.props = { mode: 'diagnostics' }; f.systemRead = section => section === 'overview' ? { hostname: 'host' } : state })
  assert.equal(f.nodes().some(node => node.tag === 'article' && /Wi-Fi 控制.*Wi-Fi 开关暂不可用.*不代表无线列表或受保护连接不可用/s.test(text(node))), true)
})

test('network: quick Wi-Fi selection prompts for password, validates bytes and keeps checkpoint/risk confirmation', async t => {
  const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => ({ ...wifiState(), inventory: networkState().inventory }) })
  await f.click('打开网络菜单')
  await f.click('选择 Original Wi-Fi')
  let password = f.nodes().find(node => node.props?.type === 'password')
  await f.update(password, 'short')
  await f.nodes().find(node => node.tag === 'form').props.onSubmit(event()); await turn()
  assert.equal(f.actions.length, 0)
  assert.equal(password.props['aria-invalid'], true)
  assert.equal(f.nodes().some(node => node.props?.id === password.props['aria-describedby'] && /8–63/.test(text(node))), true)
  await f.update(password, 'secure-password')
  let confirmations = 0
  f.confirm = () => { confirmations++ }
  await f.nodes().find(node => node.tag === 'form').props.onSubmit(event()); await turn()
  assert.equal(confirmations, 1)
  assert.deepEqual(f.actions[0].body, { action: 'network.connect', params: { adapterId: 'wifi-1', networkId: 'network-1', password: 'secure-password', remember: false } })
  assert.equal(password.value, '')
  await f.update(password, 'must-clear-on-close')
  await f.click('打开网络菜单'); await f.click('打开网络菜单'); await f.click('选择 Original Wi-Fi')
  password = f.nodes().find(node => node.props?.type === 'password')
  assert.equal(password.value, '')
})

test('network: readable Wi-Fi list survives missing write permission/checkpoint and is linked to diagnostics', async t => {
  const state = wifiState()
  state.capability.writable = false; state.capability.reasonCode = 'PERMISSION_DENIED'
  const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => state; f.store.toggleLauncher = () => {} })
  await f.click('打开网络菜单')
  assert.equal(Boolean(f.button('选择 Original Wi-Fi')), true)
  assert.equal(f.nodes().some(node => node.tag === 'form'), false)
  assert.match(text(f.byClass('network-quick-menu')), /Wi-Fi 控制暂不可用，请前往环境诊断/)
  assert.doesNotMatch(text(f.byClass('network-quick-menu')), /PERMISSION_DENIED|checkpoint|NetworkManager|权限/)
  await f.click('环境诊断')
  assert.equal(f.opened.at(-1)[0], 'diagnostics')
  assert.equal(f.actions.length, 0)
})

test('network: explicit asynchronous scan performs only bounded follow-up reads and stops on menu close', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  let scanned = false
  const f = await mount(t, SystemControls, f => {
    f.props = { compact: true, pin: 'wifi' }
    f.systemRead = () => { const state = wifiState(); if (scanned) state.networks[0].ssidDisplay = 'New scan result'; return state }
  })
  await f.click('打开网络菜单')
  assert.equal(f.actions.length, 0)
  await f.click('刷新网络信息')
  assert.equal(f.actions.length, 1)
  const before = f.systemReads.length
  scanned = true
  for (const delay of [1500, 2500, 4000]) { t.mock.timers.tick(delay); await turn() }
  assert.equal(f.systemReads.length, before + 3)
  assert.equal(Boolean(f.button('选择 New scan result')), true)
  t.mock.timers.tick(30000); await turn()
  assert.equal(f.systemReads.length, before + 4) // only the open-menu 30s cached read, not another scan
  assert.equal(f.actions.length, 1)
  await f.click('刷新网络信息'); await f.click('打开网络菜单')
  const closedReads = f.systemReads.length
  t.mock.timers.tick(30000); await turn()
  assert.equal(f.systemReads.length, closedReads)
})

test('network: closing a menu during scan submission prevents even the first asynchronous follow-up', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const wait = deferred()
  const f = await mount(t, SystemControls, f => { f.props = { compact: true, pin: 'wifi' }; f.systemRead = () => wifiState(); f.actionReply = () => wait.promise })
  await f.click('打开网络菜单'); await f.click('刷新网络信息'); await f.click('打开网络菜单')
  const before = f.systemReads.length
  wait.resolve({ operationId: 'scan', state: 'succeeded' }); await turn()
  t.mock.timers.tick(30000); await turn()
  assert.equal(f.systemReads.length, before)
  assert.equal(f.operations.length, 1)
})

test('network: actual network task state changes refresh IP without periodic reads and queue behind an older in-flight read', async t => {
  const wait = deferred()
  const f = await mount(t, SystemControls, f => { f.props = { section: 'network' }; f.systemRead = () => networkState() })
  f.systemRead = () => wait.promise
  const work = f.button('刷新网络信息').props.onClick(event()); await turn()
  const newer = networkState(); newer.inventory.interfaces[0].addresses[0].address = '192.0.2.99'
  f.systemRead = () => newer
  f.store.operations.push({ operationId: 'connect', kind: 'network.connect', state: 'awaiting-user', connectionId: 'c' })
  await turn()
  wait.resolve(networkState()); await work; await turn()
  assert.equal(f.systemReads.length, 3)
  assert.match(panelText(f), /192\.0\.2\.99\/24/)
  f.store.operations[0].updatedAt = 1234; await turn()
  assert.equal(f.systemReads.length, 3)
})

test('network: open Wi-Fi needs no password, unsupported enterprise networks cannot submit', async t => {
  const state = wifiState()
  state.networks[0].security = 'open'
  state.networks.push({ ...state.networks[0], networkId: 'enterprise', ssidDisplay: 'Enterprise', security: 'wpa2-eap' })
  const f = await mount(t, SystemControls, f => { f.props = { section: 'network' }; f.systemRead = () => state })
  await f.click('Wi-Fi 连接')
  assert.equal(f.button('选择 Enterprise').props.disabled, true)
  await f.click('选择 Original Wi-Fi')
  assert.equal(f.nodes().some(node => node.props?.type === 'password'), false)
  await f.nodes().find(node => node.tag === 'form').props.onSubmit(event()); await turn()
  assert.deepEqual(f.actions[0].body.params, { adapterId: 'wifi-1', networkId: 'network-1', remember: false })
})

test('network: each detailed field is a title/content block, and card expansion restores all addresses independently of interface groups', async t => {
  const state = networkState()
  state.inventory.interfaces[0].addresses.push({ ...state.inventory.interfaces[0].addresses[1], address: 'fe80::1234', scope: 'link' })
  state.inventory.interfaces.unshift({ ...state.inventory.interfaces[0], id: '1', name: 'lo', kind: 'loopback', medium: 'other', hardwareClass: 'virtual', addresses: [{ ...state.inventory.interfaces[0].addresses[0], address: '127.0.0.1', scope: 'host' }] })
  const f = await mount(t, NetworkInfoPanel, f => { f.props = { state, refreshing: false }; f.systemRead = () => state })
  assert.equal(f.nodes().some(node => node.tag === 'strong' && text(node) === 'lo'), false)
  assert.match(panelText(f), /本地 DNS stub.*127\.0\.0\.53/s)
  assert.doesNotMatch(panelText(f), /fe80::1234/)
  await chooseInterface(f, 'enp1s0')
  assert.match(text(f.byClass('network-selected')), /fe80::1234\/64/)
  assert.equal(f.byClass('network-group-toggle').props['aria-expanded'], false)
  assert.equal(f.systemReads.length, 0)
  await f.click('更多信息')
  const fields = f.nodes().filter(node => node.props?.class === 'network-field')
  assert.equal(fields.length > 20, true)
  assert.equal(fields.every(node => node.children[0]?.tag === 'dt' && node.children[1]?.tag === 'dd'), true)
  await toggleSystemInterfaces(f); await chooseInterface(f, 'lo')
  assert.match(panelText(f), /127\.0\.0\.1\/24/)
  assert.equal(f.systemReads.length, 1)
})

test('network: partial reads retain available addresses and point to diagnostics instead of installing tools', async t => {
  const state = networkState()
  state.inventory.capabilities[2] = networkCapability('routes', { readable: false, state: 'missing-dependency', reasonCode: 'NETWORK_TOOL_MISSING' })
  state.inventory.capabilities[3] = networkCapability('dns', { reasonCode: 'DNS_UPSTREAM_UNKNOWN', details: { partial: true } })
  state.inventory.routes = []
  const f = await mount(t, SystemControls, f => { f.props = { section: 'network' }; f.systemRead = () => state })
  assert.match(panelText(f), /部分信息未完整取得/)
  await chooseInterface(f, 'enp1s0')
  assert.match(panelText(f), /255\.255\.255\.0/)
  assert.match(panelText(f), /未取得完整默认路由/)
  assert.doesNotMatch(panelText(f), /apt-get|sudo|无网卡/)
  await f.click('查看分项诊断')
  assert.equal(f.opened.at(-1)[0], 'diagnostics')
  assert.equal(f.actions.length, 0)
})

test('network: failed inventory is not an empty device list, and old servers keep their Wi-Fi controls', async t => {
  const state = networkState()
  state.inventory.interfaces = []
  state.inventory.capabilities[0] = networkCapability('interfaces', { readable: false, state: 'service-unavailable', reasonCode: 'NETWORK_READ_TIMEOUT' })
  const f = await mount(t, SystemControls, f => { f.props = { section: 'wifi' }; f.systemRead = () => state })
  assert.match(panelText(f), /不能据此判断没有网卡/)
  assert.doesNotMatch(panelText(f), /当前网络命名空间未发现接口/)
  f.systemRead = () => wifiState()
  await f.click('刷新网络信息')
  assert.match(panelText(f), /尚未取得基础网络快照/)
  await f.click('Wi-Fi 连接')
  assert.equal(Boolean(f.button('请求扫描 Wi-Fi')), true)
  assert.equal(f.nodes().some(node => node.tag === 'form'), true)
})

test('network: more information is lazy, accessible and cached without replacing newer baseline link values', async t => {
  const state = networkState(), detail = networkState()
  detail.inventory.interfaces[0].hardware.driverVersion = 'driver-detail-7'
  detail.inventory.interfaces[0].hardware.permanentMac = '02:aa:bb:cc:dd:01'
  const f = await mount(t, NetworkInfoPanel, f => { f.props = reactive({ state, refreshing: false }); f.systemRead = () => detail })
  assert.equal(f.systemReads.length, 0)
  await chooseInterface(f, 'enp1s0')
  await f.click('更多信息')
  const toggle = f.button('收起更多信息')
  assert.equal(toggle.props['aria-expanded'], true)
  assert.equal(f.byClass('network-more').props.id, toggle.props['aria-controls'])
  assert.match(text(f.byClass('network-more')), /driver-detail-7/)
  assert.match(text(f.byClass('network-more')), /02:aa:bb:cc:dd:01/)
  assert.match(text(f.byClass('network-more')), /18446744073709551615/)
  f.props.state.inventory.interfaces[0].mtu = 9000
  f.props.state.inventory.interfaces[0].hardware.speedMbps = 2500
  f.props.state.inventory.interfaces[0].carrier = false
  await turn()
  assert.match(panelText(f), /9000/)
  assert.match(panelText(f), /2500 Mb\/s/)
  assert.match(panelText(f), /无链路/)
  await f.click('收起更多信息'); await f.click('更多信息')
  assert.equal(f.systemReads.length, 1)
  assert.equal(f.systemReads[0].section, 'network-details')
  await toggleSystemInterfaces(f); await chooseInterface(f, 'veth0'); await f.click('更多信息')
  assert.doesNotMatch(text(f.byClass('network-more')), /driver-detail-7/)
  assert.equal(f.systemReads.length, 1)
})

test('network: explicit refresh invalidates a pending details receipt and allows a clean reload', async t => {
  const wait = deferred()
  const f = await mount(t, NetworkInfoPanel, f => { f.props = { state: networkState(), refreshing: false }; f.systemRead = () => wait.promise })
  await chooseInterface(f, 'enp1s0')
  const work = f.button('更多信息').props.onClick()
  await turn(); await f.click('刷新网络信息')
  const stale = networkState(); stale.inventory.interfaces[0].hardware.driverVersion = 'stale-driver'
  wait.resolve(stale); await work; await turn()
  f.systemRead = () => networkState()
  await f.click('更多信息')
  assert.doesNotMatch(panelText(f), /stale-driver/)
  assert.equal(f.systemReads.length, 2)
  assert.equal(f.alerts.length, 0)
})

for (const fail of [false, true]) {
  test(`network: late details ${fail ? 'error' : 'data'} cannot cross a reused desktop/account identity`, async t => {
    const wait = deferred()
    let replaced = false
    const f = await mount(t, SystemControls, f => {
      f.props = { section: 'wifi' }
      f.systemRead = section => {
        if (section === 'network-details') return wait.promise
        const state = networkState()
        if (replaced) state.inventory.interfaces[0].name = 'replacement-interface'
        return state
      }
    })
    await chooseInterface(f, 'enp1s0')
    const work = f.button('更多信息').props.onClick(); await turn()
    replaced = true; replaceIdentity(f); await turn()
    if (fail) wait.reject(new Error('private-old-detail-error'))
    else { const stale = networkState(); stale.inventory.interfaces[0].hardware.firmwareVersion = 'private-old-firmware'; wait.resolve(stale) }
    await work; await turn()
    assert.match(panelText(f), /replacement-interface/)
    assert.doesNotMatch(panelText(f), /private-old/)
    assert.equal(f.alerts.length, 0)
    assert.equal(f.systemReads.find(read => read.section === 'network-details').context.scope, 'local-web:instance-A:account-A:1')
  })
}

test('network: hot-replaced interface with reused index/name does not inherit earlier details', async t => {
  const wait = deferred()
  const f = await mount(t, NetworkInfoPanel, f => { f.props = reactive({ state: networkState(), refreshing: false }); f.systemRead = () => wait.promise })
  await chooseInterface(f, 'enp1s0')
  const work = f.button('更多信息').props.onClick(); await turn()
  f.props.state.inventory.interfaces[0].mac = '02:00:00:00:00:ff'; await turn()
  const stale = networkState(); stale.inventory.interfaces[0].hardware.driverVersion = 'removed-device-driver'
  wait.resolve(stale); await work; await turn()
  f.systemRead = () => f.props.state
  await f.click('更多信息')
  assert.doesNotMatch(panelText(f), /removed-device-driver/)
  assert.equal(f.systemReads.length, 2)
})

test('network: diagnostics shows baseline failures even when host/helper overview is unavailable', async t => {
  const state = networkState()
  state.inventory.capabilities[1] = networkCapability('addresses', { readable: false, state: 'missing-dependency', reasonCode: 'NETWORK_TOOL_MISSING' })
  state.inventory.capabilities[3] = networkCapability('dns', { reasonCode: 'DNS_UPSTREAM_UNKNOWN', details: { partial: true, message: '仅本地stub' } })
  const f = await mount(t, TasksDiagnosticsApp, f => {
    f.props = { mode: 'diagnostics' }
    f.store.capabilitiesMap.set('network', state.capability)
    f.systemRead = section => section === 'overview' ? Promise.reject(new Error('overview failed')) : state
  })
  const cards = f.nodes().filter(node => node.tag === 'article').map(text).join(' ')
  assert.match(cards, /网络接口/)
  assert.match(cards, /IP 地址.*NETWORK_TOOL_MISSING/s)
  assert.match(cards, /DNS_UPSTREAM_UNKNOWN/)
  assert.match(cards, /本地 DNS stub 不是已确认的上游 DNS/)
  assert.match(cards, /仅影响此诊断项/)
  assert.equal(f.actions.length, 0)
})

test('network: re-detection refreshes basic and previously requested detail diagnostics despite helper failure', async t => {
  const state = networkState()
  const missingDriver = networkCapability('driver', { provider: 'ethtool', state: 'missing-dependency', readable: false, reasonCode: 'NETWORK_TOOL_MISSING', details: { message: '固件详情需要已有ethtool', partial: true } })
  const f = await mount(t, TasksDiagnosticsApp, f => {
    f.props = { mode: 'diagnostics' }; f.store.capabilitiesMap.set('network.driver', missingDriver)
    f.systemRead = section => {
      if (section === 'overview') return { hostname: 'fixture-host', observedAt: 10 }
      const next = networkState()
      if (section === 'network-details') next.inventory.capabilities.push(missingDriver)
      return next
    }
    f.probeReply = () => Promise.reject(new Error('helper unavailable'))
  })
  await f.click('重新检测能力')
  assert.equal(f.systemReads.filter(read => read.section === 'network').length, 1)
  assert.equal(f.systemReads.filter(read => read.section === 'network-details').length, 1)
  assert.equal(f.nodes().some(node => node.tag === 'article' && text(node).includes('固件详情需要已有ethtool')), true)
  assert.equal(f.alerts.some(item => item.message.includes('部分能力未就绪')), true)
  assert.equal(f.actions.length, 0)
})

test('network: diagnostics rejects a late baseline read after manual detail re-detection', async t => {
  const wait = deferred()
  const f = await mount(t, TasksDiagnosticsApp, f => {
    f.props = { mode: 'diagnostics' }
    f.store.capabilitiesMap.set('network.driver', networkCapability('driver'))
    f.probeReply = () => ({ operationId: 'probe', state: 'succeeded' })
    f.systemRead = section => section === 'overview' ? { hostname: 'current-host', observedAt: 10 } : section === 'network' ? wait.promise : networkState()
  })
  await f.click('重新检测能力')
  const stale = networkState(); stale.inventory.capabilities[0].provider = 'stale-private-provider'
  wait.resolve(stale); await turn()
  assert.equal(f.nodes().some(node => node.tag === 'article' && text(node).includes('stale-private-provider')), false)
})

test('system identity: a late poll cannot display original account state when resource IDs are reused', async t => {
  const wait = deferred()
  const f = await mount(t, SystemControls, f => { f.props = { section: 'wifi' }; f.systemRead = () => wait.promise })
  await f.click('Wi-Fi 连接')
  replaceIdentity(f)
  f.store.isConnected = false
  wait.resolve(wifiState())
  await turn()
  assert.equal(f.nodes().some(node => node.tag === 'option' && text(node).includes('Original Wi-Fi')), false)
  assert.equal(f.systemReads[0].context?.scope, 'local-web:instance-A:account-A:1')
})

test('system identity: a Wi-Fi risk confirmation cannot submit a password through the replacement identity', async t => {
  const f = await mount(t, SystemControls, f => { f.props = { section: 'wifi' }; f.systemRead = () => wifiState() })
  await f.click('Wi-Fi 连接')
  await f.click('选择 Original Wi-Fi')
  const password = f.nodes().find(node => node.props?.type === 'password')
  await f.update(password, 'original-password')
  const wait = deferred()
  f.confirm = () => wait.promise
  const form = f.nodes().find(node => node.tag === 'form')
  const work = form.props.onSubmit(event())
  await turn()
  replaceIdentity(f)
  await turn()
  wait.resolve()
  await work
  assert.equal(f.actions.length, 0)
  assert.equal(f.nodes().some(node => node.props?.type === 'password' && node.value === 'original-password'), false)
})

test('system identity: a late system action receipt cannot be upserted into the replacement account', async t => {
  const f = await mount(t, SystemControls, f => { f.props = { section: 'wifi' }; f.systemRead = () => wifiState() })
  await f.click('Wi-Fi 连接')
  const wait = deferred()
  f.actionReply = () => wait.promise
  const work = f.button('请求扫描 Wi-Fi').props.onClick()
  await turn()
  replaceIdentity(f)
  await turn()
  wait.resolve({ operationId: 'original-action', state: 'succeeded' })
  await work
  assert.equal(f.operations.length, 0)
  assert.equal(f.actions[0].context?.scope, 'local-web:instance-A:account-A:1')
})

test('system identity: a late capability probe cannot update or refresh the replacement account', async t => {
  const wait = deferred()
  const f = await mount(t, GuidancePanel, f => { f.props = { section: 'audio', capability: null }; f.probeReply = () => wait.promise })
  const work = f.button('重新检测').props.onClick()
  replaceIdentity(f)
  wait.resolve({ operationId: 'original-probe', state: 'succeeded' })
  await work
  assert.equal(f.operations.length, 0)
  assert.equal(f.probes[0].context?.scope, 'local-web:instance-A:account-A:1')
})

test('system identity: same-identity Wi-Fi confirmation still submits once with the original password and context', async t => {
  const f = await mount(t, SystemControls, f => { f.props = { section: 'wifi' }; f.systemRead = () => wifiState() })
  await f.click('Wi-Fi 连接')
  await f.click('选择 Original Wi-Fi')
  const password = f.nodes().find(node => node.props?.type === 'password')
  await f.update(password, 'original-password')
  await f.nodes().find(node => node.tag === 'form').props.onSubmit(event())
  await turn()
  assert.equal(f.actions.length, 1)
  assert.equal(f.actions[0].context.scope, 'local-web:instance-A:account-A:1')
  assert.deepEqual(f.actions[0].body, { action: 'network.connect', params: { adapterId: 'wifi-1', networkId: 'network-1', password: 'original-password', remember: false } })
  assert.equal(password.value, '')
  assert.equal(f.operations.length, 1)
})

test('system identity: a current capability probe still records its operation and reports completion', async t => {
  const f = await mount(t, GuidancePanel, f => { f.props = { section: 'audio', capability: null }; f.probeReply = () => ({ operationId: 'current-probe', state: 'succeeded' }) })
  await f.click('重新检测')
  assert.equal(f.operations.length, 1)
  assert.equal(f.operations[0].operationId, 'current-probe')
  assert.equal(f.alerts.some(item => item.message.includes('检测完成')), true)
})

for (const label of ['确认保留', '请求回滚', '已独立核对，人工收口']) {
  test(`task identity: a pending ${label} confirmation cannot borrow a replacement account`, async t => {
    const f = await mount(t, TasksDiagnosticsApp, f => {
      f.store.operations = [{ operationId: 'network-operation', kind: 'network.connect', state: 'awaiting-user', updatedAt: 1, result: { requiresManualResolution: true } }]
      for (const name of ['confirmPendingNetworkChange', 'rollbackPendingNetworkChange', 'resolveReviewedNetworkChange']) f.store[name] = async id => { f.actions.push(id) }
    })
    const wait = deferred()
    f.confirm = () => wait.promise
    const work = f.button(label).props.onClick()
    await turn()
    replaceIdentity(f)
    wait.resolve()
    await work
    assert.equal(f.actions.length, 0)
  })
}

test('task identity: diagnostics ignores a late overview after account replacement', async t => {
  const wait = deferred()
  const f = await mount(t, TasksDiagnosticsApp, f => { f.props = { mode: 'diagnostics' }; f.systemRead = () => wait.promise })
  replaceIdentity(f)
  wait.resolve({ hostname: 'original-private-host', observedAt: 1 })
  await turn()
  assert.equal(f.nodes().some(node => node.tag === 'strong' && text(node).includes('original-private-host')), false)
})

test('permissions render complete rwx and special bits without inferring effective access', () => {
  assert.equal(presentation.formatFileMode(0o104754, 'file'), '-rwsr-xr-- (4754)')
  assert.equal(presentation.formatFileMode(0o043000, 'directory'), 'd-----S--T (3000)')
  assert.equal(presentation.formatFileMode(null, 'file'), '权限未知')
  assert.equal(presentation.formatFileMode(0o104754, 'file', { compact: true }), '-rwsr-xr--')
  assert.equal(presentation.formatFileMode(null, 'file', { compact: true }), '权限未知')
  assert.match(presentation.permissionDescription(0o640), /所有者：读、写；所属组：读；其他人：无权限位/)
  assert.match(presentation.permissionDescription(0o640), /不等同于 ACL/)
})
