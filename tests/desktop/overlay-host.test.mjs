import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import { createRenderer, h, markRaw, nextTick, reactive } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { parse, compileScript, compileStyle } from 'vue/compiler-sfc'
import ts from 'typescript'

// Actual parent layout, overlay SFC and shared menu state. Only remote data,
// Element Plus dialogs and unrelated tile/upload content are adapters.
const adapter = `data:text/javascript,${encodeURIComponent(`
  import { defineComponent, h, ref } from '${import.meta.resolve('vue')}';
  export function useDesktopStore() { return globalThis.__overlayFixture.store; }
  export function captureDesktopRequestContext() { return Object.freeze({ scope: globalThis.__overlayFixture.scope }); }
  export function isDesktopRequestContextCurrent(context) { return context.scope === globalThis.__overlayFixture.scope; }
  export function onTokenCleared() { return () => {}; }
  export function clearFileSessions() { globalThis.__overlayFixture.fileClears++; }
  export function fileSessionFor(d, c) { const f = globalThis.__overlayFixture; return {
    prefetch(home) { f.filePrefetches.push([d, c, home]); },
    reconcile: async path => { f.fileReconciles.push([d, c, path]); }, stalePaths: f.fileStale
  }; }
  export const sharedDesktopRuntime = { onEvent(handler) { const f = globalThis.__overlayFixture; f.fileEvent = handler; return () => { f.fileEvent = null; }; } };
  export const desktopModalActive = ref(false);
  export const desktopMessageBox = { confirm: async () => { await globalThis.__overlayFixture.closeConfirmation?.(); }, alert: async () => {} };
  const wrapper = defineComponent({ props: ['tag'], setup(p, { slots, attrs }) { return () => h(p.tag || 'div', attrs, slots.default?.()); } });
  export const ElConfigProvider = wrapper, SlickList = wrapper, SlickItem = wrapper;
  export const ElDialog = defineComponent({ props: ['modelValue'], setup(p, { slots }) { return () => p.modelValue ? h('div', { role: 'dialog' }, [slots.default?.(), slots.footer?.()]) : null; } });
  export default defineComponent({ setup() { return () => null; } });
`)}`
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (['element-plus', 'vue-slicksort', '@/stores/desktop', '@/api/desktop', '@/api/middleware/token', '@/features/desktop/apps/fileSession', '@/features/desktop/runtime/DesktopRuntime'].includes(specifier) || /(?:desktopDialogs|DesktopSystemControls\.vue|DesktopUploadPanel\.vue)$/.test(specifier) || specifier.endsWith('.css')) return { url: adapter, shortCircuit: true }
    if (specifier.startsWith('@/')) return next(new URL(`../../src/${specifier.slice(2)}${/\.(vue|ts)$/.test(specifier) ? '' : '.ts'}`, import.meta.url).href, context)
    if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) return next(`${specifier}.ts`, context)
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.vue')) return next(url, context)
    const { descriptor } = parse(fs.readFileSync(new URL(url), 'utf8'))
    const script = compileScript(descriptor, { id: 'overlay-test', inlineTemplate: true, templateOptions: { compilerOptions: { hoistStatic: false } } })
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText }
  }
})
const { default: Layout } = await import('../../src/pages/desktop/layout.vue')
const { openDesktopContextMenu: openMenu, closeDesktopContextMenu: closeMenu, useDesktopContextMenu } = await import('../../src/features/desktop/shell/contextMenu.ts')
const { desktopModalActive } = await import(adapter)
const { runUnifiedCloseGuard } = await import('../../src/features/desktop/shell/requestClose.ts')
hooks.deregister()

const walk = node => [node, ...node.children.flatMap(walk)]
const text = node => [node.text || '', ...node.children.map(text)].join('')
const hasClass = (node, cls) => String(node.props?.class || '').split(' ').includes(cls)
class ElementNode {
  constructor(tag) { this.tag = tag; this.tagName = tag.toUpperCase(); this.children = []; this.props = {}; this.listeners = new Map(); markRaw(this) }
  addEventListener(name, fn) { this.listeners.set(name, fn) }
  removeEventListener(name) { this.listeners.delete(name) }
  getRootNode() { return globalThis.document }
  get isConnected() { return this.parent ? this.parent.isConnected ?? this.parent.connected === true : this.connected === true }
  focus() { globalThis.document.activeElement = this }
  contains(node) { return walk(this).includes(node) }
  closest(selector) { return selector.includes('aria-controls') && this.props['aria-controls'] ? this : null }
  querySelectorAll(selector) { return walk(this).filter(node => node.tag === 'button' && (!selector.includes(':not') || !node.props.disabled)) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  getBoundingClientRect() { return hasClass(this, 'desktop-context-menu') ? globalThis.__overlayFixture.bounds : { left: 32, bottom: 90 } }
}
const setParent = (node, parent) => Object.defineProperty(node, 'parent', { value: parent, writable: true, configurable: true, enumerable: false })
const renderer = createRenderer({
  createElement: tag => new ElementNode(tag),
  createText: text => ({ text, children: [] }), createComment: () => ({ children: [] }),
  setText: (node, text) => { node.text = text }, setElementText: (node, text) => { node.text = text },
  patchProp: (node, key, _old, value) => { node.props[key] = value; if (key === 'value') node.value = value },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] || null,
  insert(node, parent, anchor) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, parent); const i = anchor ? parent.children.indexOf(anchor) : -1; if (i < 0) parent.children.push(node); else parent.children.splice(i, 0, node) },
  remove(node) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, null) }
})
const turn = async () => { await nextTick(); await new Promise(resolve => setImmediate(resolve)); await nextTick() }
const event = (target, extra = {}) => ({ target, currentTarget: target, preventDefault() {}, stopPropagation() {}, ...extra })
async function mount(t) {
  const original = Object.fromEntries(['window', 'document', 'Document', 'HTMLElement', 'Element', 'ResizeObserver'].map(key => [key, globalThis[key]]))
  const listeners = new Map(), observers = []
  globalThis.HTMLElement = globalThis.Element = ElementNode
  globalThis.Document = class { activeElement = null; addEventListener(name, fn) { listeners.set(name, fn) } removeEventListener(name) { listeners.delete(name) } }
  globalThis.document = new globalThis.Document()
  globalThis.window = new EventTarget()
  globalThis.window.visualViewport = Object.assign(new EventTarget(), { width: 900, height: 700, offsetLeft: 0, offsetTop: 0 })
  globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; observers.push(this) } observe(node) { this.node = node } disconnect() { this.node = null } }
  const f = { scope: 'account-A:1', answers: [], listeners, observers, fileClears: 0, filePrefetches: [], fileReconciles: [], fileStale: new Set(), bounds: { width: 274, height: 360 }, store: reactive({
    viewport: { width: 900, height: 700, topReserved: 0, bottomReserved: 72 },
    launcherVisible: false, activeChallenge: null, pairingDisplay: null, isConnected: false, authMode: 'guest', activeConnection: null,
    tileLayout: [{ id: 'wifi', size: '2x2' }, { id: 'files', size: '1x1' }, { id: 'settings', size: '1x1' }], canEnterDesktopSession: true,
    toggleLauncher(value) { this.launcherVisible = value ?? !this.launcherVisible },
    getCapability() { return null }, resizeTile() {}, moveTile() {}, setTileLayoutOrder(next) { this.tileLayout = next }, openAppWindow() {},
    collectCloseGuards: () => [], shutdownDesktopInstance: async () => {}, cancelPendingConnectionAttempt: async () => {}, confirmBeforeDesktopLeave: async () => true,
    respondToActiveChallenge: async (decision, value) => { f.answers.push({ decision, value, operationId: f.store.activeChallenge?.operationId }); return f.answerReply?.() }
  }) }
  globalThis.__overlayFixture = f
  const Session = { render: () => h('main', { class: 'workspace' }, [h('button', { 'aria-label': 'trigger', 'aria-controls': 'desktop-control-center' }, 'Start')]) }
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/desktop', component: Layout, children: [{ path: '', name: 'desktop', component: Session }] },
    { path: '/', name: 'entrance', component: Session }
  ] })
  await router.push('/desktop')
  const root = { children: [], connected: true, getRootNode: () => globalThis.document }
  const app = renderer.createApp({ render: () => h(RouterView) })
  app.use(router); app.mount(root)
  let mounted = true
  f.unmount = () => { if (mounted) { app.unmount(); mounted = false } }
  t.after(() => { f.unmount(); closeMenu(); desktopModalActive.value = false; Object.assign(globalThis, original); delete globalThis.__overlayFixture })
  f.nodes = () => walk(root)
  f.byClass = cls => f.nodes().find(node => hasClass(node, cls))
  f.button = label => f.nodes().find(node => node.tag === 'button' && node.props['aria-label'] === label)
  f.open = async (options = {}) => { openMenu({ x: 899, y: 699, title: 'Files', items: [{ id: 'disabled', label: 'Unavailable', disabled: true, action() {} }, { id: 'first', label: 'First', action() {} }, { id: 'last', label: 'Last', action() {} }], returnFocusEl: f.button('trigger'), ...options }); await turn() }
  await turn()
  return f
}

test('actual overlay and workspace share the parent-owned theme scope and measured taskbar boundary', async t => {
  const f = await mount(t)
  f.store.launcherVisible = true; await turn()
  const domain = f.byClass('desktop-domain'), center = f.byClass('control-center')
  assert.equal(center.parent === domain, true)
  assert.equal(f.byClass('workspace').parent === domain, true)
  assert.equal(domain.props.style['--desktop-bottom'], '72px')
  f.store.viewport.bottomReserved = 88; await turn()
  assert.equal(domain.props.style['--desktop-bottom'], '88px')
  assert.equal(center.props['aria-label'], '开始菜单')
  assert.equal(f.store.tileLayout[0].size, '2x2')
  await f.open()
  assert.equal(f.byClass('desktop-context-menu').parent === domain, true)
})

test('actual parent wires connection prefetch, identity cleanup and write-only reconciliation', async t => {
  const f = await mount(t)
  f.store.configurationIdentity = 'guest:1'
  f.store.desktopId = 'd'
  f.store.activeConnection = { connectionId: 'c', homePath: '/home/u' }
  f.store.isConnected = true; await turn()
  assert.deepEqual(f.filePrefetches.at(-1), ['d', 'c', '/home/u'])
  const clears = f.fileClears
  f.store.activeConnection.state = 'offline'; f.store.isConnected = false; await turn()
  assert.equal(f.fileClears, clears)
  for (const [kind, state, connectionId, desktopId] of [['file.save', 'succeeded', 'c', 'd'], ['file.upload', 'unknown', 'c', 'd'], ['file.download', 'succeeded', 'c', 'd'], ['file.create', 'succeeded', 'old', 'd'], ['file.save', 'succeeded', 'c', 'other']]) {
    f.fileEvent({ type: 'operation.changed', connectionId, desktopId, payload: { kind, state, result: { path: '/home/u/file' } } })
  }
  assert.deepEqual(f.fileReconciles, [['d', 'c', '/home/u/file']])
  assert.equal(f.fileStale.has('/home/u'), true)
  f.store.activeConnection = null; await turn()
  assert.equal(f.fileClears > clears, true)
  const disconnectedClears = f.fileClears
  f.store.configurationIdentity = 'account:other:2'; await turn()
  assert.equal(f.fileClears > disconnectedClears, true)
})

test('menu uses measured dimensions, repositions replacements, and observes viewport and content resizing', async t => {
  const f = await mount(t)
  await f.open()
  assert.equal(f.byClass('desktop-context-menu').props.style.left, '618px')
  assert.equal(f.byClass('desktop-context-menu').props.style.top, '332px')
  assert.equal(text(globalThis.document.activeElement), 'First')
  f.bounds = { width: 220, height: 160 }
  await f.open({ title: 'Replacement', x: -1, y: -1, items: [{ id: 'new', label: 'New action', action() {} }] })
  assert.equal(f.byClass('desktop-context-menu').props.style.left, '8px')
  assert.equal(text(globalThis.document.activeElement), 'New action')
  Object.assign(globalThis.window.visualViewport, { width: 320, height: 240, offsetLeft: 20, offsetTop: 40 })
  globalThis.window.visualViewport.dispatchEvent(new Event('resize')); await turn()
  assert.equal(f.byClass('desktop-context-menu').props.style.maxHeight, '224px')
  assert.equal(f.byClass('desktop-context-menu').props.style.top, '48px')
  f.bounds = { width: 260, height: 224 }
  await f.open({ x: 500, y: 600 })
  assert.equal(f.byClass('desktop-context-menu').props.style.left, '72px')
  assert.equal(f.byClass('desktop-context-menu').props.style.top, '48px')
  f.bounds = { width: 200, height: 120 }
  f.observers.find(observer => observer.node)?.callback(); await turn()
  assert.equal(f.byClass('desktop-context-menu').props.style.left, '132px')
  assert.equal(f.byClass('desktop-context-menu').props.style.top, '152px')
})

test('menu arrows skip disabled items, Escape restores the trigger, outside clicks do not steal focus', async t => {
  const f = await mount(t)
  await f.open()
  const menu = f.byClass('desktop-context-menu')
  menu.props.onKeydown(event(menu, { key: 'ArrowUp' }))
  assert.equal(text(globalThis.document.activeElement), 'Last')
  menu.props.onKeydown(event(menu, { key: 'ArrowDown' }))
  assert.equal(text(globalThis.document.activeElement), 'First')
  menu.props.onKeydown(event(menu, { key: 'Escape' })); await turn()
  assert.equal(Boolean(f.byClass('desktop-context-menu')), false)
  assert.equal(globalThis.document.activeElement.props['aria-label'], 'trigger')
  await f.open()
  f.button('trigger').focus()
  f.listeners.get('pointerdown')(event(f.button('trigger'))); await turn()
  assert.equal(Boolean(f.byClass('desktop-context-menu')), false)
  assert.equal(globalThis.document.activeElement.props['aria-label'], 'trigger')
})

test('quick actions are a named icon-only row with horizontal navigation and the existing action lifecycle', async t => {
  const f = await mount(t)
  const calls = []
  const action = (id, label, extra = {}) => ({ id, icon: id, label, action() { calls.push(id); assert.equal(useDesktopContextMenu().value.visible, false) }, ...extra })
  const paste = action('paste', '粘贴', { disabled: true, disabledReason: '文件剪贴板为空' })
  const quickActions = [action('copy', '复制'), paste, action('cut', '剪切'), action('trash', '删除', { danger: true }), action('rename', '重命名')]
  await f.open({ quickActions, items: [{ id: 'properties', label: '属性', action() {} }] })
  const menu = f.byClass('desktop-context-menu')
  const row = f.byClass('context-menu-quick-actions')
  assert.equal(row.props.role, 'group')
  assert.deepEqual(walk(row).filter(node => node.tag === 'button').map(node => [node.props['aria-label'], text(node)]), quickActions.map(item => [item.label, '']))
  assert.equal(f.button('粘贴').props.title, '粘贴：文件剪贴板为空')
  assert.equal(f.button('粘贴').props['aria-description'], '文件剪贴板为空')
  assert.equal(f.button('复制').props.title, '复制')
  await f.button('粘贴').props.onClick()
  assert.deepEqual(calls, [])
  const focus = () => globalThis.document.activeElement.props['aria-label'] || text(globalThis.document.activeElement)
  const key = key => menu.props.onKeydown(event(menu, { key }))
  assert.equal(focus(), '复制')
  key('ArrowRight'); assert.equal(focus(), '剪切')
  key('ArrowLeft'); assert.equal(focus(), '复制')
  key('ArrowLeft'); assert.equal(focus(), '重命名')
  key('ArrowDown'); assert.equal(focus(), '属性')
  key('ArrowUp'); assert.equal(focus(), '复制')
  await f.button('删除').props.onClick(); await turn()
  assert.deepEqual(calls, ['trash'])
  assert.equal(Boolean(f.byClass('desktop-context-menu')), false)
  await f.open({ quickActions: [paste], items: [] })
  assert.equal(Boolean(f.byClass('context-menu-quick-actions')), true)
  await f.open()
  assert.equal(Boolean(f.byClass('context-menu-quick-actions')), false)
})

test('menu actions run once after dismissal and empty item sets close the current surface', async t => {
  const f = await mount(t)
  let actions = 0
  await f.open({ items: [{ id: 'run', label: 'Run', action() { actions++; assert.equal(useDesktopContextMenu().value.visible, false) } }] })
  await f.byClass('desktop-context-menu').querySelector('button').props.onClick(); await turn()
  assert.equal(actions, 1)
  assert.equal(Boolean(f.byClass('desktop-context-menu')), false)
  let subActions = 0
  await f.open({
    x: 240,
    y: 420,
    items: [
      { id: 'home', label: '显示桌面', action() {} },
      {
        id: 'add-taskbar',
        label: '添加到任务栏',
        children: [{ id: 'sub-terminal', label: '终端', action() { subActions++ } }]
      }
    ]
  })
  assert.equal(f.byClass('desktop-context-menu').props.style.left, '240px')
  assert.equal(f.byClass('desktop-context-menu').props.style.top, '332px')
  const parentItem = f.nodes().find(node => node.tag === 'button' && text(node).includes('添加到任务栏'))
  assert.equal(Boolean(f.byClass('desktop-context-submenu')), false)
  await parentItem.props.onClick(); await turn()
  assert.equal(Boolean(f.byClass('desktop-context-submenu')), true)
  const subButton = f.byClass('desktop-context-submenu').querySelector('button')
  assert.equal(text(subButton), '终端')
  await subButton.props.onClick(); await turn()
  assert.equal(subActions, 1)
  assert.equal(Boolean(f.byClass('desktop-context-menu')), false)
  await f.open()
  await f.open({ items: [] })
  assert.equal(Boolean(f.byClass('desktop-context-menu')), false)
})

test('modal and pairing challenges dismiss menus and block reopening behind the dialog', async t => {
  const f = await mount(t)
  f.store.launcherVisible = true; await turn()
  await f.open()
  desktopModalActive.value = true; await turn()
  assert.equal(Boolean(f.byClass('desktop-context-menu')), false)
  assert.equal(f.byClass('control-center').props.inert, true)
  await f.open()
  assert.equal(Boolean(f.byClass('desktop-context-menu')), false)
  desktopModalActive.value = false
  f.store.activeChallenge = { challengeId: 'pairing', kind: 'confirm-passkey' }; await turn()
  await f.open()
  assert.equal(Boolean(f.byClass('desktop-context-menu')), false)
})

async function pairing(t) {
  const f = await mount(t)
  f.store.configurationIdentity = 'account-A:1'
  f.store.desktopId = 'd'
  f.store.activeConnection = { connectionId: 'c' }
  f.store.isConnected = true
  f.store.activeChallenge = { challengeId: 'reused-id', operationId: 'original-pairing', deviceId: 'original-device', kind: 'request-passkey' }
  await turn()
  f.dialogButton = label => f.nodes().find(node => node.tag === 'button' && text(node).trim() === label)
  f.input = () => f.nodes().find(node => node.tag === 'input' && node.props.autocomplete === 'off')
  f.type = async value => { const input = f.input(); input.value = value; input.listeners.get('input')({ target: input }); await turn() }
  f.replace = () => {
    f.scope = 'account-B:2'
    f.store.configurationIdentity = 'account-B:2'
    f.store.activeChallenge = { ...f.store.activeChallenge, operationId: 'replacement-pairing', deviceId: 'replacement-device' }
  }
  return f
}

test('pairing identity: replacement with the same challenge ID clears the original secret before acceptance', async t => {
  const f = await pairing(t)
  await f.type('123456')
  assert.equal(f.dialogButton('确认').props.disabled, false)
  f.replace()
  await turn()
  assert.equal(f.input().value, '')
  assert.equal(f.dialogButton('确认').props.disabled, true)
  await f.dialogButton('确认').props.onClick()
  assert.equal(f.answers.length, 0)
})

test('pairing identity: a late original rejection cannot display an error in a replacement challenge', async t => {
  const f = await pairing(t)
  const response = Promise.withResolvers()
  f.answerReply = () => response.promise
  await f.type('123456')
  const work = f.dialogButton('确认').props.onClick()
  f.replace()
  response.reject(new Error('original private pairing error'))
  await work
  await turn()
  assert.equal(f.nodes().some(node => node.props?.role === 'alert' && text(node).includes('original private pairing error')), false)
  assert.equal(f.answers[0].operationId, 'original-pairing')
})

test('pairing identity: an old settlement cannot unlock a pending answer to a new challenge', async t => {
  const f = await pairing(t)
  const original = Promise.withResolvers(), replacement = Promise.withResolvers()
  f.answerReply = () => f.answers.length === 1 ? original.promise : replacement.promise
  await f.type('123456')
  const first = f.dialogButton('确认').props.onClick()
  f.replace()
  await turn()
  assert.equal(f.dialogButton('拒绝').props.disabled, false)
  const second = f.dialogButton('拒绝').props.onClick()
  await turn()
  assert.equal(f.answers.length, 2)
  original.resolve()
  await first
  await turn()
  assert.equal(f.dialogButton('拒绝').props.disabled, true)
  replacement.resolve()
  await second
  await turn()
  assert.equal(f.dialogButton('拒绝').props.disabled, false)
})

test('pairing identity: same-owner answers still submit once and current errors remain visible', async t => {
  const f = await pairing(t)
  const response = Promise.withResolvers()
  f.answerReply = () => response.promise
  await f.type('123456')
  const work = f.dialogButton('确认').props.onClick()
  await f.dialogButton('确认').props.onClick()
  assert.equal(f.answers.length, 1)
  assert.equal(f.answers[0].value, '123456')
  assert.equal(f.input().value, '')
  response.reject(new Error('current pairing failure'))
  await work
  await turn()
  assert.equal(f.nodes().some(node => node.props?.role === 'alert' && text(node).includes('current pairing failure')), true)
})

const dirtyGuard = (id, save) => ({ id, kind: 'dirty-editor', title: id, detail: 'unsaved draft', onSaveAndContinue: save })

test('close overlay identity: a late save confirmation cannot invoke original document callbacks under a replacement account', async t => {
  const f = await mount(t)
  const confirmation = Promise.withResolvers()
  f.closeConfirmation = () => confirmation.promise
  let saves = 0
  const work = runUnifiedCloseGuard('window-close', [dirtyGuard('draft', async () => { saves++; return true })])
  f.scope = 'replacement-account:2'
  confirmation.resolve()
  assert.equal((await work).allowed, false)
  assert.equal(saves, 0)
})

test('close overlay identity: a late save receipt stops before invoking the next document callback', async t => {
  const f = await mount(t)
  const saving = Promise.withResolvers(), entered = Promise.withResolvers()
  let secondSaves = 0
  const work = runUnifiedCloseGuard('window-close', [
    dirtyGuard('first', () => { entered.resolve(); return saving.promise }),
    dirtyGuard('second', async () => { secondSaves++; return true })
  ])
  await entered.promise
  f.scope = 'replacement-account:2'
  saving.resolve(true)
  assert.equal((await work).allowed, false)
  assert.equal(secondSaves, 0)
})

test('close overlay identity: late discard confirmation cannot approve leaving the replacement account', async t => {
  const f = await mount(t)
  const confirmation = Promise.withResolvers()
  f.closeConfirmation = () => confirmation.promise
  const work = runUnifiedCloseGuard('window-close', [dirtyGuard('draft', async () => true)])
  f.scope = 'replacement-account:2'
  confirmation.reject('cancel')
  assert.equal((await work).allowed, false)
})

test('close overlay identity: an unmounted confirmation cannot invoke a retained save callback', async t => {
  const f = await mount(t)
  const confirmation = Promise.withResolvers()
  f.closeConfirmation = () => confirmation.promise
  let saves = 0
  const work = runUnifiedCloseGuard('window-close', [dirtyGuard('draft', async () => { saves++; return true })])
  f.unmount()
  confirmation.resolve()
  assert.equal((await work).allowed, false)
  assert.equal(saves, 0)
})

test('close overlay identity: a current explicit discard still approves leaving without saving', async t => {
  const f = await mount(t)
  f.closeConfirmation = async () => { throw 'cancel' }
  let saves = 0
  const result = await runUnifiedCloseGuard('window-close', [dirtyGuard('draft', async () => { saves++; return true })])
  assert.deepEqual(result, { allowed: true, action: 'proceed' })
  assert.equal(saves, 0)
})

for (const saved of [false, true]) {
  test(`close overlay identity: current save ${saved ? 'success approves leaving after every document' : 'failure retains drafts without saving later documents'}`, async t => {
    await mount(t)
    const saves = []
    const result = await runUnifiedCloseGuard('window-close', [
      dirtyGuard('first', async () => { saves.push('first'); return saved }),
      dirtyGuard('second', async () => { saves.push('second'); return true })
    ])
    assert.equal(result.allowed, saved)
    assert.deepEqual(saves, saved ? ['first', 'second'] : ['first'])
    assert.equal(result.action, saved ? 'saved-and-proceed' : 'cancelled')
  })
}

test('start menu has separate outside/Escape boundaries and anchors visible tile menus to buttons', async t => {
  const f = await mount(t)
  f.button('trigger').focus()
  f.store.launcherVisible = true; await turn()
  const center = f.byClass('control-center')
  assert.equal(center.contains(globalThis.document.activeElement), true)
  const more = f.button('网络更多选项')
  more.props.onClick(event(more, { type: 'click', clientX: 0, clientY: 0 })); await turn()
  assert.equal(f.byClass('desktop-context-menu').props.style.left, '32px')
  assert.equal(f.byClass('desktop-context-menu').props.style.top, '90px')
  assert.equal(useDesktopContextMenu().value.items.some(item => item.id === 'resize-2x2'), true)
  const appTile = f.nodes().find(node => hasClass(node, 'is-app-tile'))
  appTile.props.onContextmenu(event(appTile, { clientX: 120, clientY: 160 })); await turn()
  assert.equal(useDesktopContextMenu().value.items.some(item => item.id.startsWith('resize-')), false)
  f.listeners.get('pointerdown')(event(f.byClass('desktop-context-menu'))); await turn()
  assert.equal(f.store.launcherVisible, true)
  closeMenu(); center.querySelector('button').focus()
  center.props.onKeydown(event(center, { key: 'Escape' })); await turn()
  assert.equal(f.store.launcherVisible, false)
  assert.equal(globalThis.document.activeElement.props['aria-label'], 'trigger')
  f.store.launcherVisible = true; await turn()
  f.listeners.get('pointerdown')(event(f.byClass('workspace'))); await turn()
  assert.equal(f.store.launcherVisible, false)
})

test('network tile ignores missing NM/helper and keeps the network settings route available', async t => {
  const f = await mount(t)
  const capabilities = reactive(new Map([
    ['network', { state: 'missing-dependency', readable: false, reasonCode: 'NM_NOT_RUNNING' }],
    ['system.helper', { state: 'missing-dependency', readable: false, reasonCode: 'HELPER_NOT_INSTALLED' }]
  ]))
  const opened = []
  f.store.getCapability = id => capabilities.get(id) || null
  f.store.openAppWindow = (...args) => opened.push(args)
  f.store.isConnected = true; f.store.launcherVisible = true; await turn()
  assert.equal(hasClass(f.byClass('tile'), 'is-unavailable'), false)
  capabilities.set('network.interfaces', { state: 'available', readable: true }); await turn()
  assert.equal(hasClass(f.byClass('tile'), 'is-unavailable'), false)
  const more = f.button('网络更多选项')
  more.props.onClick(event(more, { type: 'click' })); await turn()
  const settings = useDesktopContextMenu().value.items.find(item => item.id === 'open-tile')
  assert.equal(settings.disabled, false)
  await settings.action(); await turn()
  assert.deepEqual(opened, [['settings', { initialTab: 'network' }]])
})

test('network tile explains a failed baseline read without claiming that no interfaces exist', async t => {
  const f = await mount(t)
  f.store.getCapability = id => id === 'network.interfaces' ? { state: 'service-unavailable', readable: false, reasonCode: 'NETWORK_READ_TIMEOUT' } : null
  f.store.isConnected = true; f.store.launcherVisible = true; await turn()
  const tile = f.byClass('tile')
  assert.equal(hasClass(tile, 'is-unavailable'), true)
  const status = walk(tile).find(node => hasClass(node, 'tile-status-dot'))
  assert.match(status.props['aria-label'], /网络状态：基础网络信息读取受限/)
  status.props.onClick(event(status)); await turn()
  assert.match(text(f.byClass('tile-reason-pop')), /不表示没有网卡/)
  assert.equal(Boolean(f.button('网络更多选项')), true)
})

function compiledStyle(path) {
  const { descriptor } = parse(fs.readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8'))
  const result = compileStyle({ source: descriptor.styles[0].content, filename: path, id: 'data-v-regression', scoped: true })
  assert.equal(result.errors.length, 0)
  return result.code
}
test('compiled styles retain shared opaque surfaces, scrolling, compact file states and 4/2/1 tile columns', () => {
  const layout = compiledStyle('pages/desktop/layout.vue')
  const overlay = compiledStyle('features/desktop/shell/DesktopOverlayHost.vue')
  const files = compiledStyle('features/desktop/apps/FilesApp.vue')
  const propsCss = compiledStyle('features/desktop/apps/PropertiesApp.vue')
  const viewerCss = compiledStyle('features/desktop/apps/ViewerApp.vue')
  const uploadCss = compiledStyle('features/desktop/shell/DesktopUploadPanel.vue')
  assert.match(propsCss, /h3\[data-v-regression\][\s\S]*font-size:\s*14px[\s\S]*color:\s*var\(--color-heading\)/)
  assert.match(propsCss, /h3\[data-v-regression\]::before[\s\S]*background:\s*var\(--color-accent\)/)
  assert.match(propsCss, /dt\[data-v-regression\][\s\S]*font-size:\s*12px[\s\S]*color:\s*var\(--color-text-muted\)/)
  assert.match(viewerCss, /\.image-area\[data-v-regression\][^}]*overflow:\s*hidden/)
  assert.match(viewerCss, /\.image-area\[data-v-regression\][^}]*align-items:\s*center/)
  assert.match(viewerCss, /\.image-area\[data-v-regression\][^}]*justify-content:\s*center/)
  assert.match(uploadCss, /\.upload-fill\[data-v-regression\][\s\S]*width:\s*var\(--upload-progress,\s*0%\)/)
  assert.match(layout, /\.desktop-domain\[data-v-regression\][^{]*\{[^}]*--desktop-surface: var\(--color-surface\)/)
  for (const cls of ['control-center', 'desktop-context-menu']) {
    const rule = overlay.match(new RegExp(`\\.${cls}\\[data-v-regression\\] \\{([^}]+)\\}`))[1]
    assert.match(rule, /position: fixed/)
    assert.match(rule, /background: var\(--desktop-surface, var\(--color-surface\)\)/)
    assert.match(rule, /border: 1px solid var\(--desktop-border, var\(--color-border\)\)/)
    assert.match(rule, /overflow(?:-y)?: auto/)
    assert.match(rule, /max-height:/)
  }
  assert.match(overlay, /bottom: calc\(var\(--desktop-bottom, 56px\) \+ 8px\)/)
  assert.match(overlay, /\.desktop-tile-sort-helper[\s\S]*z-index:\s*10020\s*!important/)
  assert.match(overlay, /\.tile\[data-v-regression\][\s\S]*user-select:\s*none/)
  assert.match(overlay, /\.desktop-context-submenu\[data-v-regression\][\s\S]*bottom:\s*-6px/)
  assert.match(overlay, /repeat\(4, minmax\(0, 1fr\)\)/)
  assert.match(overlay, /repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(overlay, /max-width: 360px[\s\S]*grid-column: span 1/)
  assert.match(files, /button\[data-v-regression\]:hover:not\(:disabled\):not\(\.sort-button\):not\(\.is-active\)/)
  assert.match(files, /\.status-text[^}]+white-space: nowrap/)
  assert.match(files, /\.status-text[^}]+text-overflow: ellipsis/)
  assert.match(files, /\.file-statusbar[^}]+flex-wrap: nowrap/)
  assert.match(files, /\.status-actions[^}]+flex: none/)
  assert.match(files, /\.sort-button[^}]+border: 0; background: transparent/)
  assert.match(files, /\.filter-form \.filter-submit[^}]+position: absolute/)
  assert.match(files, /\.file-list-pane[^}]+padding: 0/)
  assert.match(files, /\.file-table th[^}]+background: transparent/)
  assert.match(files, /\.shortcut-item\.is-active\[data-v-regression\]:hover/)
  assert.doesNotMatch(files, /\.selection-mark|\.root-group|flex-wrap: wrap[^}]*status-details/)
  for (const path of ['DesktopWindowFrame.vue', 'DesktopTaskbar.vue']) {
    const css = compiledStyle(`features/desktop/shell/${path}`)
    assert.match(css, /(?:window-menu|desktop-task-popover)[^}]+max-height:/)
    assert.match(css, /:focus-visible/)
  }
})

test('all six themes provide opaque paired colors for menu/default/selected/hover text at 7:1', () => {
  const source = fs.readFileSync(new URL('../../src/assets/base.css', import.meta.url), 'utf8')
  const themes = [...source.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(([, selector, body]) => selector.includes(':root') && body.includes('--color-surface:'))
  assert.equal(themes.length, 6)
  const luminance = hex => {
    const rgb = hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
  }
  for (const [, selector, body] of themes) {
    const colors = Object.fromEntries([...body.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6});/gi)].map(([, key, value]) => [key, value]))
    for (const [fg, bg] of [['text', 'surface'], ['text-muted', 'surface'], ['text', 'accent-soft'], ['text-secondary', 'accent-soft'], ['on-accent', 'accent']]) {
      assert.equal(typeof colors[fg], 'string', `${selector}: ${fg}`)
      const levels = [luminance(colors[fg]), luminance(colors[bg])].sort((a, b) => b - a)
      assert.equal((levels[0] + 0.05) / (levels[1] + 0.05) >= 7, true, `${selector}: ${fg}/${bg}`)
    }
  }
})
