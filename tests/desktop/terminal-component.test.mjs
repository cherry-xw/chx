import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import { createRenderer, h as vnode, nextTick, reactive, ref } from 'vue'
import { parse, compileScript } from 'vue/compiler-sfc'
import ts from 'typescript'

// Run the real SFC lifecycle with a non-DOM renderer. xterm, layout and HTTP
// are explicit adapters; this is not a browser/IME acceptance test.
const adapter = `data:text/javascript,${encodeURIComponent(`
  const f = () => globalThis.__terminalFixture;
  export function captureDesktopRequestContext() { return Object.freeze({ scope: f().scope }); }
  export function isDesktopRequestContextCurrent(context) { return context.scope === f().scope; }
  export const Sidebar = { props: ['cwd', 'readError', 'reading', 'visible'], emits: ['readDirectory', 'close'], setup(props, { emit }) {
    f().sidebar = props; f().readDirectory = () => emit('readDirectory'); f().closeSidebar = () => emit('close'); return () => null;
  } };
  export const DESKTOP_APP_REGISTRY = { terminal: { minWidth: 420, minHeight: 280 } };
  export default function interact() { return { draggable() { return this; }, resizable() { return this; }, unset() {} }; }
  export class Terminal {
    cols = 80; rows = 24;
    constructor(options) { this.options = options; f().term = this; }
    parser = { registerOscHandler: (code, callback) => { f().osc = { code, callback }; } };
    loadAddon() {} open(node) { f().host = node; }
    onData(fn) { this.input = fn; } dispose() { this.disposed = true; }
    write(bytes, done) { f().written.push(...bytes); if (f().delayWrite) f().finishWrite = done; else done(); }
    writeln() {} clear() {}
  }
  export class FitAddon { fit() { f().term.cols = 101; f().term.rows = 31; } }
  export function useDesktopStore() { return f().store; }
  export function getConnectionCapabilities(...args) { f().capabilities.push(args); return f().capabilityReply ? f().capabilityReply() : Promise.resolve({ limits: { terminalInputQueueBytes: 65536, maxWsMessageBytes: 131072, scrollbackLines: 5000 } }); }
  export function createTerminalSession(...args) { f().created.push(args); return new Promise(resolve => { f().resolve = resolve; }); }
  export async function closeTerminalSession(...args) { f().closed.push(args); }
  export const desktopModalActive = globalThis.__terminalModal;
  export const desktopMessageBox = { confirm: async () => { await f().confirm?.(); }, alert: async (message, title) => { f().alerts.push({ message, title }); } };
  export const sharedDesktopRuntime = {
    setTerminalLimits(...args) { f().limits.push(args); }, resetTerminalSeq(id) { f().resets.push(id); },
    onEvent(fn) { f().receive = fn; return () => { f().receive = () => {}; }; },
    sendTerminalInput(...args) { f().inputs.push(args); },
    sendTerminalResize(...args) { f().sizes.push(args); },
    sendTerminalAck(...args) { f().acks.push(args); }
  };
`)}`
globalThis.__terminalModal = ref(false)
const componentUrl = new URL('../../src/features/desktop/apps/TerminalApp.vue', import.meta.url)
const frameUrl = new URL('../../src/features/desktop/shell/DesktopWindowFrame.vue', import.meta.url)
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,', shortCircuit: true }
    if (['@xterm/xterm', '@xterm/addon-fit', '@/api/desktop', '@/stores/desktop', '@/features/desktop/runtime/DesktopRuntime', '../shell/desktopDialogs', 'interactjs', '@/features/desktop/shell/AppRegistry'].includes(specifier)) return { url: adapter, shortCircuit: true }
    if (specifier === '@/features/desktop/runtime/TerminalOutputTracker') return next(new URL('../../src/features/desktop/runtime/TerminalOutputTracker.ts', import.meta.url).href, context)
    if (specifier === '../shell/contextMenu' || specifier === './contextMenu') return next(new URL('../../src/features/desktop/shell/contextMenu.ts', import.meta.url).href, context)
    if (specifier === './terminalDirectory') return next(new URL('../../src/features/desktop/apps/terminalDirectory.ts', import.meta.url).href, context)
    if (specifier === './TerminalSidebar.vue') return { url: `data:text/javascript,export%20%7BSidebar%20as%20default%7D%20from%20${encodeURIComponent(JSON.stringify(adapter))}`, shortCircuit: true }
    if (specifier.endsWith('/DesktopIcon.vue')) return { url: 'data:text/javascript,export%20default%20%7Brender()%7Breturn%20null%7D%7D', shortCircuit: true }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url !== componentUrl.href && url !== frameUrl.href) return next(url, context)
    const { descriptor } = parse(fs.readFileSync(new URL(url), 'utf8'))
    const script = compileScript(descriptor, { id: 'terminal-test', inlineTemplate: true })
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText }
  }
})
const { default: TerminalApp } = await import(componentUrl.href)
const { default: WindowFrame } = await import(frameUrl.href)
const { useDesktopContextMenu, closeDesktopContextMenu } = await import('../../src/features/desktop/shell/contextMenu.ts')
hooks.deregister()

const setParent = (node, parent) => Object.defineProperty(node, 'parent', { value: parent, writable: true, configurable: true, enumerable: false })
const renderer = createRenderer({
  createElement: (tag) => ({ tag, style: { display: '' }, children: [], addEventListener() {}, focus() { globalThis.__terminalFixture.focus = this.props?.['aria-label'] }, get clientWidth() { return globalThis.__terminalFixture.width }, get clientHeight() { return globalThis.__terminalFixture.height } }),
  createText: (text) => ({ text }), createComment: (text) => ({ text }),
  setText: (node, text) => { node.text = text }, setElementText: (node, text) => { node.text = text },
  patchProp: (node, key, _old, value) => { node.props ??= {}; node.props[key] = value }, parentNode: (node) => node.parent, nextSibling: () => null,
  insert: (node, parent) => { setParent(node, parent); parent.children.push(node) },
  remove: (node) => { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, null) }
})
const turn = async () => { await new Promise(resolve => setImmediate(resolve)); await nextTick() }
async function mount(t, width = 800, configure = () => {}) {
  const old = { ResizeObserver: globalThis.ResizeObserver, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame }
  let frame = 0
  const frames = new Map()
  globalThis.requestAnimationFrame = (fn) => { frames.set(++frame, fn); return frame }
  globalThis.cancelAnimationFrame = (id) => frames.delete(id)
  globalThis.ResizeObserver = class { constructor(fn) { fixture.resize = () => { fn(); for (const [id, callback] of frames) { frames.delete(id); callback() } } } observe() {} disconnect() {} }
  const fixture = { scope: 'account-A:1', width, height: 500, created: [], closed: [], written: [], inputs: [], sizes: [], acks: [], limits: [], resets: [], registered: [], alerts: [],
    capabilities: [], store: reactive({ configurationIdentity: 'account-A:1', desktopId: 'd', activeConnection: { connectionId: 'c' }, isConnected: true, closePending: false,
      setWindowTerminal(_window, id) { fixture.windowTerminal = id }, registerTerminal(term) { fixture.registered.push(term.terminalId) } }) }
  globalThis.__terminalFixture = fixture
  configure(fixture)
  globalThis.__terminalModal.value = false
  const props = { windowId: 'w', ...fixture.props }
  const app = fixture.withFrame ? renderer.createApp({ render: () => vnode(WindowFrame, {
    windowItem: { windowId: 'w', appId: 'terminal', title: '终端', state: 'normal', rect: { x: 0, y: 0, width, height: 500 } },
    focused: false, topOffset: 0, bottomOffset: 0
  }, { default: ({ terminalSidebarOpen, setTerminalSidebarOpen }) => vnode(TerminalApp, {
    ...props, sidebarOpen: terminalSidebarOpen, 'onUpdate:sidebarOpen': setTerminalSidebarOpen
  }) }) }) : renderer.createApp(TerminalApp, props)
  const root = { children: [] }
  app.mount(root)
  let mounted = true
  fixture.unmount = () => { if (mounted) { app.unmount(); mounted = false } }
  fixture.root = root
  fixture.replace = () => { fixture.scope = 'account-B:2'; fixture.store.configurationIdentity = 'account-B:2' }
  t.after(() => { fixture.unmount(); Object.assign(globalThis, old); delete globalThis.__terminalFixture })
  await turn()
  return fixture
}
const event = (type, payload = {}) => ({ v: 1, type, connectionId: 'c', terminalId: 't', payload })
const find = (node, match) => match(node) ? node : node.children?.map(child => find(child, match)).find(Boolean)

test('touch keys send one sequence to the owning terminal only', async t => {
  const h = await mount(t, 360)
  const key = label => find(h.root, node => node.tag === 'button' && node.text === label)
  assert.equal(key('Tab').props.disabled, true)
  h.resolve({ terminalId: 't', state: 'ready' }); await turn()
  for (const label of ['Tab', '↑', 'Ctrl+C']) await key(label).props.onClick()
  assert.deepEqual(h.inputs, [['c', 't', '\t'], ['c', 't', '\x1b[A'], ['c', 't', '\x03']])
  h.replace()
  await key('回车').props.onClick()
  assert.equal(h.inputs.length, 3)
})

test('terminal path read is explicit, correlates a single reply and does not send from edited input', async (t) => {
  const h = await mount(t, 800, fixture => {
    fixture.withFrame = true
    fixture.store.viewport = { width: 1000 }
  })
  h.resolve({ terminalId: 't', state: 'ready' }); await turn()
  const main = find(h.root, node => node.props?.class === 'terminal-main')
  assert.equal(Boolean(find(main, node => node.props?.class === 'open-sidebar')), false)
  const menu = find(h.root, node => node.props?.['aria-label'] === '窗口菜单')
  menu.props.onClick({ stopPropagation() {} }); await turn()
  find(h.root, node => node.tag === 'button' && node.text === '目录').props.onClick(); await turn()
  assert.equal(menu.props['aria-expanded'], false)
  assert.equal(h.sidebar.visible, true)
  assert.equal(h.inputs.length, 0)
  h.term.input('unfinished'); h.readDirectory(); await turn()
  assert.equal(h.inputs.length, 1)
  assert.match(h.sidebar.readError, /空白命令提示符/)
  h.term.input('\x03'); h.readDirectory(); await turn()
  assert.equal(h.inputs.length, 3)
  const [, , command] = h.inputs.at(-1)
  const nonce = command.match(/;([0-9a-f]{32});/)[1]
  h.osc.callback(`wrong;${Buffer.from('/wrong\n').toString('hex')}`)
  await turn()
  assert.equal(h.sidebar.cwd, '')
  h.osc.callback(`${nonce};${Buffer.from('/work/中文目录\n').toString('hex')}`); await turn()
  assert.equal(h.sidebar.cwd, '/work/中文目录')
  assert.equal(h.sidebar.reading, false)
  h.osc.callback(`${nonce};${Buffer.from('/other\n').toString('hex')}`); await turn()
  assert.equal(h.sidebar.cwd, '/work/中文目录')
  h.closeSidebar(); await turn()
  assert.equal(h.sidebar.visible, false)
  assert.equal(h.focus, '窗口菜单')
  main.props.onContextmenu({ preventDefault() {}, stopPropagation() {}, clientX: 5, clientY: 5 })
  const entry = useDesktopContextMenu().value.items.find(item => item.id === 'term-sidebar')
  assert.equal(entry.label, '目录')
  entry.action(); closeDesktopContextMenu(); await turn()
  assert.equal(h.sidebar.visible, true)
  assert.equal(h.inputs.length, 3)
})

test('terminal waits for visible layout and creates exactly one PTY with measured dimensions', async (t) => {
  const h = await mount(t, 0)
  assert.equal(h.created.length, 0)
  h.width = 800; h.resize(); h.resize()
  assert.equal(h.created.length, 1)
  assert.deepEqual(h.created[0][2], { cols: 101, rows: 31 })
  h.receive(event('terminal.output', { dataBase64: '5Lit', outputSeq: 1 }))
  h.receive(event('terminal.ready'))
  h.resolve({ terminalId: 't', state: 'creating' }); await turn()
  assert.equal(h.term.options.disableStdin, false)
  assert.equal(Buffer.from(h.written).toString(), '中')
  assert.deepEqual(h.acks[0], ['c', 't', 1, 3])
  h.store.closePending = true; assert.equal(h.term.options.disableStdin, true)
  h.store.closePending = false; assert.equal(h.term.options.disableStdin, false)
  globalThis.__terminalModal.value = true; assert.equal(h.term.options.disableStdin, true)
  globalThis.__terminalModal.value = false
  h.receive(event('terminal.error', { code: 'TERMINAL_IO_ERROR', message: 'lost' }))
  h.receive(event('terminal.ready'))
  assert.equal(h.term.options.disableStdin, true)
  h.term.input('never sent'); assert.equal(h.inputs.length, 0)
})

test('terminal creation buffer is bounded and overflow closes the late PTY', async (t) => {
  const h = await mount(t)
  for (let i = 0; i < 513; i++) h.receive(event('terminal.output', { dataBase64: 'eA==', outputSeq: i + 1 }))
  h.resolve({ terminalId: 't', state: 'ready' }); await turn()
  assert.deepEqual(h.closed.map(args => args.slice(0, 3)), [['d', 'c', 't']])
  assert.equal(h.written.length, 0)
  assert.equal(h.term.options.disableStdin, true)
})

test('terminal closes a PTY created after unmount without registering it', async (t) => {
  const h = await mount(t)
  h.unmount()
  h.resolve({ terminalId: 't', state: 'ready' }); await turn()
  assert.deepEqual(h.closed.map(args => args.slice(0, 3)), [['d', 'c', 't']])
  assert.equal(h.term.disposed, true)
})

test('terminal identity: late capability limits cannot configure or create under a replacement account with matching IDs', async t => {
  const response = Promise.withResolvers()
  const h = await mount(t, 800, h => { h.capabilityReply = () => response.promise })
  h.replace()
  response.resolve({ limits: { terminalInputQueueBytes: 65536, maxWsMessageBytes: 131072, scrollbackLines: 5000 } })
  await turn()
  assert.equal(h.limits.length, 0)
  assert.equal(h.created.length, 0)
  assert.equal(h.capabilities[0][2]?.scope, 'account-A:1')
})

test('terminal identity: a late PTY is closed on its original context without registering in the replacement account', async t => {
  const h = await mount(t)
  h.replace()
  h.resolve({ terminalId: 't', state: 'ready' })
  await turn()
  assert.equal(h.registered.length, 0)
  assert.equal(h.windowTerminal, undefined)
  assert.equal(h.closed.length, 1)
  assert.equal(h.created[0][3]?.scope, 'account-A:1')
  assert.equal(h.closed[0][3]?.scope, 'account-A:1')
})

test('terminal identity: a retained terminal cannot send input, resize or receive new-account bytes with matching IDs', async t => {
  const h = await mount(t)
  h.resolve({ terminalId: 't', state: 'ready' })
  await turn()
  const sizes = h.sizes.length
  h.replace()
  h.term.input('old input')
  h.resize()
  h.receive(event('terminal.output', { dataBase64: 'bmV3IHNlY3JldA==', outputSeq: 1 }))
  assert.equal(h.inputs.length, 0)
  assert.equal(h.sizes.length, sizes)
  assert.equal(h.written.length, 0)
  assert.equal(h.term.options.disableStdin, true)
})

test('terminal identity: a pending multiline paste cannot replay the original text into a replacement session', async t => {
  const h = await mount(t)
  h.resolve({ terminalId: 't', state: 'ready' })
  await turn()
  const confirmation = Promise.withResolvers()
  h.confirm = () => confirmation.promise
  h.term.input('old secret\ncommand')
  await turn()
  h.replace()
  confirmation.resolve()
  await turn()
  assert.equal(h.inputs.length, 0)
})

test('terminal identity: a delayed output callback cannot ACK or clear sequence state in the replacement session', async t => {
  const h = await mount(t)
  h.resolve({ terminalId: 't', state: 'ready' })
  await turn()
  h.delayWrite = true
  h.receive(event('terminal.output', { dataBase64: 'eA==', outputSeq: 1 }))
  h.replace()
  h.finishWrite()
  h.unmount()
  assert.equal(h.acks.length, 0)
  assert.equal(h.resets.length, 0)
})

test('terminal identity: current multiline input still submits once after explicit confirmation', async t => {
  const h = await mount(t)
  h.resolve({ terminalId: 't', state: 'ready' })
  await turn()
  const confirmation = Promise.withResolvers()
  h.confirm = () => confirmation.promise
  h.term.input('first\nsecond')
  h.term.input('do not submit while confirmation is pending')
  confirmation.resolve()
  await turn()
  assert.deepEqual(h.inputs, [['c', 't', 'first\nsecond']])
})

for (const replace of [false, true]) {
  test(`terminal identity: delayed clipboard reading ${replace ? 'cannot paste into a replacement account' : 'still pastes once for its current owner'}`, async t => {
    const h = await mount(t)
    h.resolve({ terminalId: 't', state: 'ready' })
    await turn()
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    const reading = Promise.withResolvers()
    let reads = 0
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { readText: () => { reads++; return reading.promise } } } })
    t.after(() => {
      closeDesktopContextMenu()
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
      else delete globalThis.navigator
    })
    const menuHost = h.root.children.find(node => node.props?.class === 'terminal-app')?.children
      .find(node => typeof node.props?.onContextmenu === 'function')
    assert.equal(Boolean(menuHost), true)
    menuHost.props.onContextmenu({ preventDefault() {}, stopPropagation() {}, clientX: 1, clientY: 1 })
    const paste = useDesktopContextMenu().value.items.find(item => item.id === 'term-paste')
    assert.equal(paste?.disabled, false)
    const work = paste.action()
    assert.equal(reads, 1)
    if (replace) h.replace()
    reading.resolve('original clipboard secret')
    await work
    assert.deepEqual(h.inputs, replace ? [] : [['c', 't', 'original clipboard secret']])
  })
}

test('terminal sends initial cd once when opened with a target directory path', async t => {
  const h = await mount(t, 800, h => { h.props = { path: "/home/u/dir'with'quote" } })
  h.resolve({ terminalId: 't', state: 'ready' })
  await turn()
  assert.deepEqual(h.inputs, [['c', 't', "cd -- '/home/u/dir'\\''with'\\''quote'\r"]])
  h.receive(event('terminal.ready'))
  assert.equal(h.inputs.length, 1)
})
