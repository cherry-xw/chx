import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import { createRenderer, h, nextTick, reactive } from 'vue'
import { parse, compileScript, compileStyle } from 'vue/compiler-sfc'
import ts from 'typescript'

// Real page + taskbar + icon SFCs; router, remote apps and browser layout are
// explicit adapters. These assertions cannot certify visual or focus quality.
const pageUrl = new URL('../../src/pages/desktop/index.vue', import.meta.url)
const adapter = `data:text/javascript,${encodeURIComponent(`
  import { defineComponent, h } from '${import.meta.resolve('vue')}';
  const f = () => globalThis.__shellFixture;
  export function getDesktopCacheScope() { return 'cloud:account:shell-fixture'; }
  export function useDesktopStore() { return f().store; }
  export function useRouter() { return { push: route => f().routes.push(route), replace: route => f().routes.push(route) }; }
  export function onBeforeRouteLeave(fn) { f().leave = fn; }
  export function onTokenCleared() { return () => {}; }
  export async function getFileShortcuts() {
    return f().shortcuts || { homePath: '/home/ubuntu', homeSource: 'sftp-realpath', desktopPath: null, directories: [], observedAt: Date.now() };
  }
  export async function listDirectoryEntries() {
    return f().desktopListing || { path: '/home/ubuntu/Desktop', snapshotId: 's', totalCount: 0, entries: [], nextCursor: null, expiresAt: Date.now() + 60000 };
  }
  export async function statRemotePath(_d, _c, p) {
    return { name: p.split('/').pop(), path: p, kind: 'file', readable: true, writable: true, size: '10', mtime: 0, mode: 420, uid: 1000, gid: 1000, linkTarget: null, version: 'v1', versionStrength: 'stat' };
  }
  export async function readRemoteTextFile() { return { text: 'text' }; }
  const wrapper = defineComponent({ props: ['tag'], setup(props, { slots, attrs }) { return () => h(props.tag || 'div', attrs, slots.default?.()); } });
  export const ElConfigProvider = wrapper, ElDropdown = wrapper, ElDropdownMenu = wrapper, ElDropdownItem = wrapper, SlickList = wrapper, SlickItem = wrapper;
  export const ElPopover = defineComponent({ setup(_props, { slots }) { return () => h('div', {}, [slots.reference?.(), slots.default?.()]); } });
  export default defineComponent({ setup() { return () => h('div', { 'data-placeholder': true }); } });
`)}`
const setParent = (node, parent) => Object.defineProperty(node, 'parent', { value: parent, writable: true, configurable: true, enumerable: false })
const dialogsStub = 'data:text/javascript,export const desktopMessageBox = { confirm: async () => { throw new Error("cancel") }, alert: async () => {}, prompt: async () => ({ value: "" }) };'
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/features/desktop/shell/desktopDialogs') return { url: dialogsStub, shortCircuit: true }
    if (['element-plus', 'vue-router', 'vue-slicksort', '@/stores/desktop', '@/api/middleware/token', '@/api/desktop'].includes(specifier) || /Desktop(?:WindowFrame|ConnectionPanel|OverlayHost|SystemControls)\.vue$/.test(specifier) || /\/apps\/(?:Terminal|Files|Editor|Viewer|Settings|TasksDiagnostics)App\.vue$/.test(specifier) || specifier.endsWith('.css')) return { url: adapter, shortCircuit: true }
    if (specifier === 'vue' && context.parentURL?.startsWith('data:')) return { url: import.meta.resolve('vue'), shortCircuit: true }
    if (specifier.startsWith('@/')) return next(new URL(`../../src/${specifier.slice(2)}${/\.(?:vue|ts)$/.test(specifier) ? '' : '.ts'}`, import.meta.url).href, context)
    if (specifier === './AppRegistry') return next(new URL('../../src/features/desktop/shell/AppRegistry.ts', import.meta.url).href, context)
    if (specifier === './desktopPreferences') return next(new URL('../../src/features/desktop/shell/desktopPreferences.ts', import.meta.url).href, context)
    if (specifier === './contextMenu') return next(new URL('../../src/features/desktop/shell/contextMenu.ts', import.meta.url).href, context)
    if (specifier === './DesktopIcon.vue') return next(new URL('../../src/features/desktop/shell/DesktopIcon.vue', import.meta.url).href, context)
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.vue')) return next(url, context)
    const { descriptor } = parse(fs.readFileSync(new URL(url), 'utf8'))
    const script = compileScript(descriptor, { id: 'shell-test', inlineTemplate: true, templateOptions: { compilerOptions: { hoistStatic: false } } })
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText }
  }
})
const { default: DesktopPage } = await import(pageUrl.href)
const { clearFileSessions } = await import('../../src/features/desktop/apps/fileSession.ts')
const { useDesktopContextMenu, closeDesktopContextMenu } = await import('../../src/features/desktop/shell/contextMenu.ts')
hooks.deregister()

const renderer = createRenderer({
  createElement(tag) { return new globalThis.HTMLElement(tag) },
  createText: text => ({ text, children: [] }), createComment: () => ({ children: [] }),
  setText: (node, text) => { node.text = text }, setElementText: (node, text) => { node.text = text },
  patchProp: (node, key, _old, value) => { node.props[key] = value },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] || null,
  insert(node, parent, anchor) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, parent); const i = anchor ? parent.children.indexOf(anchor) : -1; if (i < 0) parent.children.push(node); else parent.children.splice(i, 0, node) },
  remove(node) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, null) }
})
const turn = async () => { await nextTick(); await new Promise(resolve => setImmediate(resolve)); await nextTick() }
const walk = node => [node, ...node.children.flatMap(walk)]
const text = node => [node.text || '', ...node.children.map(text)].join('')
async function mount(t) {
  clearFileSessions()
  const original = { window: globalThis.window, HTMLElement: globalThis.HTMLElement, ResizeObserver: globalThis.ResizeObserver }
  globalThis.HTMLElement = class {
    constructor(tag) { this.tag = tag; this.children = []; this.props = {}; this.style = {} }
    get offsetHeight() { return this.tag === 'header' ? 44 : 80 }
    closest(selector) {
      const attrs = selector.split(',').map(s => s.trim().replace(/^\[|\]$/g, ''))
      if (attrs.some(attr => this.props?.[attr] !== undefined)) return this
      let cur = this.parent
      while (cur) {
        if (attrs.some(attr => cur.props?.[attr] !== undefined)) return cur
        cur = cur.parent
      }
      return null
    }
  }
  globalThis.window = Object.assign(new EventTarget(), { innerWidth: 1280, innerHeight: 800, visualViewport: Object.assign(new EventTarget(), { width: 1280, height: 800 }) })
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  const fixture = { routes: [], opened: [], focused: [], initialized: 0, store: reactive({
    authMode: 'guest', activeConnection: null, activeAttempt: null, isConnected: false, windows: [], homeVisible: true, focusedWindowId: null, closePending: false, launcherVisible: false,
    trayPins: [], desktopShortcuts: ['terminal', 'files', 'settings', 'tasks', 'diagnostics', 'profiles'], taskbarPins: [],
    viewport: { topReserved: 0, bottomReserved: 56 },
    ensureDesktopInitialized: async () => { fixture.initialized++ },
    updateViewportBounds: value => { Object.assign(fixture.store.viewport, value) }, collectCloseGuards: () => [],
    openAppWindow: (...args) => fixture.opened.push(args), focusWindow: id => fixture.focused.push(id),
    setDesktopShortcutVisible: (id, enabled) => { fixture.store.desktopShortcuts = enabled ? [...fixture.store.desktopShortcuts, id] : fixture.store.desktopShortcuts.filter(i => i !== id) },
    setDesktopShortcutsOrder: next => { fixture.store.desktopShortcuts = [...next] },
    setTaskbarPin: (id, enabled) => { fixture.store.taskbarPins = enabled ? [...fixture.store.taskbarPins, id] : fixture.store.taskbarPins.filter(i => i !== id) },
    setTaskbarPinsOrder: next => { fixture.store.taskbarPins = [...next] },
    setTrayPin: (id, enabled) => { fixture.store.trayPins = enabled ? [...fixture.store.trayPins, id] : fixture.store.trayPins.filter(i => i !== id); return true },
    setTrayPinsOrder: next => { fixture.store.trayPins = [...next] },
    toggleLauncher: value => { fixture.store.launcherVisible = value ?? !fixture.store.launcherVisible }, showHome: () => { fixture.store.homeVisible = true },
    confirmBeforeDesktopLeave: async () => true, shutdownDesktopInstance: async () => {}
  }) }
  globalThis.__shellFixture = fixture
  const root = { children: [] }
  const app = renderer.createApp(DesktopPage)
  app.component('RouterLink', { props: ['to'], setup(props, { slots }) { return () => h('a', { 'data-route': props.to }, slots.default?.()) } })
  app.mount(root)
  t.after(() => { app.unmount(); closeDesktopContextMenu(); Object.assign(globalThis, original); delete globalThis.__shellFixture })
  fixture.nodes = () => walk(root)
  fixture.button = label => fixture.nodes().find(node => node.tag === 'button' && (node.props['aria-label'] === label || text(node) === label))
  await turn()
  return fixture
}

test('desktop login is inline without creating another desktop or opening a modal', async t => {
  const h = await mount(t)
  assert.equal(h.initialized, 0)
  assert.equal(h.nodes().some(node => node.props?.['data-placeholder']), true)
  assert.equal(Boolean(h.button('连接服务器')), false)
  assert.deepEqual(h.routes, [])
  assert.equal(h.store.viewport.bottomReserved, 80)
})

test('connected desktop uses icon launchers and instance groups, keeps explicit new and never routes on task switching', async t => {
  const h = await mount(t)
  h.shortcuts = { homePath: '/home/ubuntu', homeSource: 'sftp-realpath', desktopPath: '/home/ubuntu/Desktop', directories: [], observedAt: Date.now() }
  h.desktopListing = {
    path: '/home/ubuntu/Desktop',
    snapshotId: 's',
    totalCount: 1,
    entries: [{ name: 'notes.txt', path: '/home/ubuntu/Desktop/notes.txt', kind: 'file', readable: true, writable: true, size: '12', mtime: 1710000000, mode: 420, uid: 1000, gid: 1000, linkTarget: null, version: 'v1', versionStrength: 'stat' }],
    nextCursor: null,
    expiresAt: Date.now() + 60000
  }
  h.store.desktopId = 'd1'
  h.store.isConnected = true; h.store.activeConnection = { connectionId: 'c1', target: { host: '192.168.1.10', username: 'ubuntu', port: 22 }, state: 'connected' }
  h.store.windows = [{ windowId: 'one', appId: 'terminal', title: '终端 1', icon: 'terminal', zIndex: 1, payload: {} }, { windowId: 'two', appId: 'terminal', title: '终端 2', icon: 'terminal', zIndex: 2, dirty: true, payload: {} }]
  h.store.homeVisible = false; h.store.focusedWindowId = 'two'
  await turn()
  assert.equal(Boolean(h.button('连接服务器')), false)
  assert.equal(Boolean(h.button('终端，2 个窗口，选择窗口')), true)
  // Desktop shortcuts and mapped remote desktop items remain mounted even when windows are focused
  assert.equal(Boolean(h.button('文件管理器')), true)
  assert.equal(Boolean(h.button('notes.txt')), true)
  h.button('文件管理器').props.onClick(); await turn()
  assert.deepEqual(h.opened[0], ['files'])
  // Clicking mapped desktop shortcut highlights it, and double-clicking to open clears the sticky selection highlight
  const notesBtn = h.button('notes.txt')
  notesBtn.props.onClick(); await turn()
  assert.equal(String(notesBtn.props.class || '').includes('is-selected'), true)
  await notesBtn.props.onDblclick(); await turn()
  assert.equal(String(notesBtn.props.class || '').includes('is-selected'), false)
  assert.equal(h.opened[1][0], 'editor')
  assert.equal(h.opened[1][1].path, '/home/ubuntu/Desktop/notes.txt')
  const instance = h.nodes().find(node => node.tag === 'button' && text(node).startsWith('终端 2'))
  instance.props.onClick(); await turn()
  assert.deepEqual(h.focused, ['two'])
  assert.deepEqual(h.routes, [])
  assert.equal(Boolean(h.nodes().find(node => node.props?.class?.includes('connection-status-pill'))), false)
  h.store.isConnected = false; await turn()
  assert.equal(Boolean(h.button('连接服务器')), false)
  const banner = h.nodes().find(node => node.props?.role === 'alert')
  assert.equal(text(banner), 'SSH 连接已断开重新连接')
  h.store.reconnecting = true; await turn()
  assert.equal(Boolean(h.button('正在重连…')?.props.disabled), true)
  h.store.reconnecting = false; await turn()
  h.button('重新连接').props.onClick(); await turn()
  assert.equal(h.routes[0].name, 'desktop')
})

test('desktop shortcuts and taskbar pins support hiding and pinning while running windows remain on taskbar', async t => {
  const h = await mount(t)
  h.store.desktopId = 'd1'
  h.store.isConnected = true
  h.store.activeConnection = { connectionId: 'c1', target: { host: '192.168.1.10', username: 'ubuntu', port: 22 }, state: 'connected' }
  await turn()
  // Taskbar middle section is empty by default when no apps are pinned and no windows are open
  const taskbarApps = () => h.nodes().filter(node => node.props?.['data-taskbar-app'] !== undefined)
  assert.equal(taskbarApps().length, 0)
  // Pin files app to taskbar
  h.store.setTaskbarPin('files', true)
  await turn()
  assert.equal(taskbarApps().length, 1)
  // Open terminal window without pinning it
  h.store.windows = [{ windowId: 'w1', appId: 'terminal', title: '终端', icon: 'terminal', zIndex: 1, payload: {} }]
  await turn()
  assert.equal(taskbarApps().length, 2)
  // Unpin files app: files disappears from taskbar, running terminal stays
  h.store.setTaskbarPin('files', false)
  await turn()
  assert.equal(taskbarApps().length, 1)
  // Hide diagnostics shortcut from desktop
  assert.equal(Boolean(h.button('环境诊断')), true)
  h.store.setDesktopShortcutVisible('diagnostics', false)
  await turn()
  assert.equal(Boolean(h.button('环境诊断')), false)

  // Left taskbar blank context menu has '显示桌面' + '添加到任务栏' submenu with concise labels
  const taskbarEl = h.nodes().find(node => node.tag === 'footer' && node.props?.['aria-label'] === '桌面任务栏')
  taskbarEl.props.onContextmenu({ target: taskbarEl, currentTarget: taskbarEl, clientX: 180, clientY: 760, preventDefault() {}, stopPropagation() {} })
  const menuState = useDesktopContextMenu()
  assert.equal(menuState.value.x, 180)
  assert.equal(menuState.value.y, 760)
  assert.deepEqual(menuState.value.items.map(i => i.label), ['显示桌面', '添加到任务栏'])
  assert.deepEqual(menuState.value.items[1].children.map(i => i.label), ['终端', '文件管理器', '文本编辑器', '系统设置', '任务中心', '环境诊断'])

  // Specific pinned taskbar icon context menu adds '隐藏该图标'
  h.store.setTaskbarPin('files', true)
  await turn()
  const filesSlot = h.nodes().find(node => node.props?.['data-taskbar-app'] !== undefined)
  const filesBtn = filesSlot.children.find(node => node.tag === 'button')
  filesBtn.props.onContextmenu({ target: filesBtn, currentTarget: filesBtn, clientX: 210, clientY: 755, preventDefault() {}, stopPropagation() {} })
  assert.equal(menuState.value.x, 210)
  assert.equal(menuState.value.items.some(i => i.label === '添加到任务栏'), true)
  const hideTaskbarItem = menuState.value.items.find(i => i.label === '隐藏该图标')
  assert.equal(Boolean(hideTaskbarItem), true)
  hideTaskbarItem.action()
  await turn()
  assert.equal(h.store.taskbarPins.includes('files'), false)

  // Right tray region blank context menu has '显示桌面' + '显示到任务栏' submenu
  h.store.setTrayPin('audio', true)
  await turn()
  const trayRegion = h.nodes().find(node => node.props?.['data-tray-region'] !== undefined)
  trayRegion.props.onContextmenu({ target: trayRegion, currentTarget: trayRegion, clientX: 1120, clientY: 760, preventDefault() {}, stopPropagation() {} })
  assert.equal(menuState.value.x, 1120)
  assert.deepEqual(menuState.value.items.map(i => i.label), ['显示桌面', '显示到任务栏'])
  assert.deepEqual(menuState.value.items[1].children.map(i => i.label), ['任务中心', '静音开关', '网络'])

  // Specific tray icon context menu adds '隐藏该图标'
  const traySlot = h.nodes().find(node => node.props?.['data-tray-pin'] !== undefined)
  traySlot.props.onContextmenu({ target: traySlot, currentTarget: traySlot, clientX: 1140, clientY: 758, preventDefault() {}, stopPropagation() {} })
  assert.equal(menuState.value.x, 1140)
  assert.deepEqual(menuState.value.items.map(i => i.label), ['显示桌面', '显示到任务栏', '隐藏该图标'])
  menuState.value.items[2].action()
  await turn()
  assert.equal(h.store.trayPins.includes('audio'), false)
})

test('desktop chrome compiles with shared theme tokens and no emoji, raw colours or accordion task groups', () => {
  for (const file of ['DesktopIcon.vue', 'DesktopTaskbar.vue', 'DesktopWindowFrame.vue', 'DesktopOverlayHost.vue', 'DesktopSystemControls.vue']) {
    const { descriptor } = parse(fs.readFileSync(new URL(`../../src/features/desktop/shell/${file}`, import.meta.url), 'utf8'))
    for (const style of descriptor.styles) {
      assert.deepEqual(compileStyle({ source: style.content, filename: file, id: 'data-v-shell', scoped: true }).errors, [])
      assert.doesNotMatch(style.content, /#[\da-f]{3,8}\b|rgba?\(/i)
    }
    assert.doesNotMatch(descriptor.template.content, /<details|📁|⚙️|☷|📝/)
  }
})
