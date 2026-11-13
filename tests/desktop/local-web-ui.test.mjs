import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import { createRenderer, defineComponent, h, nextTick, reactive, shallowRef } from 'vue'
import { createMemoryHistory, RouterView } from 'vue-router'
import { parse, compileScript } from 'vue/compiler-sfc'
import ts from 'typescript'

const adapter = `data:text/javascript,${encodeURIComponent(`
  import { defineComponent } from '${import.meta.resolve('vue')}';
  export const localWebSession = {
    get login() { return globalThis.__localWebUI.login; }, get info() { return globalThis.__localWebUI.info; }, get notice() { return { value: '' }; },
    check: async () => { const f = globalThis.__localWebUI; if (f.checkError) throw new Error('network'); return Boolean(f.login.value); },
    authenticate: async (username, password, signal) => { const f = globalThis.__localWebUI; f.auth.push({ username, password, signal }); await f.authWait; if (f.authError) throw new Error('用户名或密码错误'); f.login.value = { user: { id: 'A', username } }; },
    broadcast() {}, start: () => () => {}, closeDocument: async () => {},
    logout: async () => { const f = globalThis.__localWebUI; f.logouts++; f.login.value = null; },
    captureAccountRequest() {
      const f = globalThis.__localWebUI, csrf = f.login.value?.csrfToken;
      return async (path, method, body) => {
        if (!csrf || csrf !== f.login.value?.csrfToken) throw new Error('原登录已失效');
        f.accountCalls.push({ path, method, body, csrf });
        return f.accountResult?.(path, method, body) ?? { items: f.accounts };
      };
    },
    invalidate() { globalThis.__localWebUI.login.value = null; }
  };
  export function useDesktopStore() { return globalThis.__localWebUI.store; }
  export function useModeStore() { return { palette: 'cobalt', preference: 'system', setPalette() {}, setPreference() {} }; }
  export const colorPalettes = [{ value: 'cobalt', label: 'EL 荧光黄' }];
  export function useDesktopFileSessions() {}
  export const ElConfigProvider = defineComponent({ props: ['locale', 'zIndex'], setup(_props, { slots }) { return () => slots.default?.(); } });
  export const desktopMessageBox = { confirm: async () => { await globalThis.__localWebUI.confirmWait; } };
  export async function requestLocalWeb(path, options) { const f = globalThis.__localWebUI; f.control.push({ path, ...options }); await f.controlWait; return {}; }
  export default { start() {}, done() {} };
`)}`
const sessionPage = `data:text/javascript,${encodeURIComponent(`import { h } from '${import.meta.resolve('vue')}'; export default { render: () => h('p', 'Shared desktop adapter') };`)}`
const overlay = 'data:text/javascript,export default { render: () => null }'
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (['@/desktop-local/session', '@/stores/desktop', '@/stores/theme', '@/api/localWeb', 'nprogress', 'nprogress/nprogress.css', '@/features/desktop/shell/desktopDialogs', '@/features/desktop/useDesktopFileSessions', 'element-plus', 'element-plus/es/locale/lang/zh-cn'].includes(specifier)) return { url: adapter, shortCircuit: true }
    if (specifier === '@/features/desktop/shell/DesktopOverlayHost.vue') return { url: overlay, shortCircuit: true }
    if (specifier === '@/pages/desktop/index.vue') return { url: sessionPage, shortCircuit: true }
    if (specifier.startsWith('@/')) return next(new URL(`../../src/${specifier.slice(2)}${/\.(vue|ts)$/.test(specifier) ? '' : '.ts'}`, import.meta.url).href, context)
    if (specifier === 'vue' && context.parentURL?.startsWith('data:')) return { url: import.meta.resolve('vue'), shortCircuit: true }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.vue')) return next(url, context)
    const { descriptor } = parse(fs.readFileSync(new URL(url), 'utf8'))
    const script = compileScript(descriptor, { id: 'local-web-test', inlineTemplate: true, templateOptions: { compilerOptions: { hoistStatic: false } } })
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText }
  }
})
const { createLocalDesktopRouter } = await import('../../src/desktop-local/router.ts')
// Preload the actual lazy SFCs while hooks are active; later navigation still
// resolves these same modules rather than replacing their behavior with stubs.
await import('../../src/desktop-local/pages/HomePage.vue')
await import('../../src/desktop-local/pages/LoginPage.vue')
const LocalApp = (await import('../../src/desktop-local/App.vue')).default

const walk = node => [node, ...node.children.flatMap(walk)]
const text = node => [node.text || '', ...node.children.map(text)].join('')
const setParent = (node, parent) => Object.defineProperty(node, 'parent', { value: parent, writable: true, configurable: true, enumerable: false })
const renderer = createRenderer({
  createElement: tag => ({ tag, tagName: tag.toUpperCase(), children: [], props: {}, style: {}, addEventListener() {}, getRootNode: () => globalThis.document,
    focus() { globalThis.document.activeElement = this },
    querySelector(selector) { return walk(this).find(node => selector.startsWith('#') ? node.props.id === selector.slice(1) : node.props['data-login-id'] === selector.match(/"([^"]+)"/)?.[1]) }
  }),
  createText: text => ({ text, children: [], props: {} }), createComment: () => ({ children: [], props: {} }),
  setText: (node, text) => { node.text = text }, setElementText: (node, text) => { node.text = text },
  patchProp: (node, key, _old, value) => { node.props[key] = value },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] || null,
  insert(node, parent, anchor) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, parent); const index = anchor ? parent.children.indexOf(anchor) : -1; if (index < 0) parent.children.push(node); else parent.children.splice(index, 0, node) },
  remove(node) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, null) }
})
const turn = async () => { await nextTick(); await new Promise(resolve => setImmediate(resolve)); await nextTick() }
const fire = async (node, event, value = { preventDefault() {}, target: { value: '' } }) => { for (const handler of [node.props[event]].flat()) await handler?.(value); await turn() }
const input = (node, value) => node.props['onUpdate:modelValue'](value)
const find = (root, predicate) => walk(root).find(predicate)
const button = (root, label) => find(root, node => node.tag === 'button' && text(node) === label)

async function mount(t, { loggedIn = true, initial = '/', framework = false } = {}) {
  const previous = { window: globalThis.window, document: globalThis.document, Document: globalThis.Document, CSS: globalThis.CSS }
  globalThis.window = new EventTarget()
  globalThis.window.location = { hostname: '127.0.0.1' }
  globalThis.Document = class { title = ''; activeElement = null }
  globalThis.document = new globalThis.Document()
  globalThis.CSS = { escape: value => value }
  let app
  t.after(() => { app?.unmount(); Object.assign(globalThis, previous); delete globalThis.__localWebUI })
  const f = { login: shallowRef(loggedIn ? { user: { id: 'A', username: 'operator', isAdmin: true }, csrfToken: 'csrf-A' } : null), info: shallowRef({ bootstrapRequired: false }), auth: [], saved: [], started: [], control: [], accountCalls: [], accounts: [{ id: 'B', username: 'other-user', isAdmin: false, enabled: true }], cancellations: 0, guards: 0, shutdowns: 0, logouts: 0, allowLeave: true }
  f.store = reactive({ profiles: [{ id: 'local_a', label: '主机', host: '192.168.1.9', port: 22, username: 'ubuntu', rememberHostKey: true, source: 'local' }], windows: [], isConnected: false, activeAttempt: null, configurationIdentity: 'local-web:instance:A', initializing: false, browserProfilesPersistent: true, canSaveAccountProfiles: true,
    viewport: { width: 1280, height: 800 }, loadConnectionProfiles: async () => {}, collectCloseGuards: () => [],
    get canEnterDesktopSession() { return Boolean(this.windows.length || this.activeAttempt?.state === 'awaiting-password') },
    ensureConnectionManagerInitialized: async () => {},
    beginConnectionAttempt: async value => { f.started.push(value); f.store.activeAttempt = { state: 'awaiting-host-confirmation', target: value, hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:verified' } }; if (f.beginWait) await f.beginWait },
    cancelPendingConnectionAttempt: async () => { f.cancellations++; if (f.store.activeAttempt) f.store.activeAttempt.state = 'cancelled' },
    submitHostKeyDecision: async () => { f.store.activeAttempt.state = 'awaiting-password' },
    saveConnectionProfile: async value => { f.saved.push(value); if (f.saveError) throw new Error('保存失败'); return { id: 'local_saved' } },
    confirmBeforeDesktopLeave: async () => { f.guards++; await f.guardWait; return f.allowLeave },
    shutdownDesktopInstance: async () => { f.shutdowns++ }, removeProfile: async () => {}
  })
  globalThis.__localWebUI = f
  const router = createLocalDesktopRouter(createMemoryHistory())
  await router.push(initial)
  await router.isReady()
  const root = { children: [], props: {}, getRootNode: () => globalThis.document }
  app = renderer.createApp(framework ? LocalApp : defineComponent({ render: () => h(RouterView) }))
  app.use(router); app.mount(root)
  await turn()
  return { ...f, fixture: f, root, router }
}

test('local web UI: signed-out direct access redirects to the real local login and failed login clears only the password', async t => {
  const { root, router, fixture: f } = await mount(t, { loggedIn: false })
  assert.equal(router.currentRoute.value.name, 'local-login')
  assert.match(text(root), /局域网 HTTP 未加密/)
  input(find(root, node => node.tag === 'input' && node.props.autocomplete === 'username'), 'operator')
  input(find(root, node => node.tag === 'input' && node.props.type === 'password'), 'invalid-password')
  f.authError = true
  await fire(find(root, node => node.tag === 'form'), 'onSubmit')
  assert.equal(f.auth[0].username, 'operator')
  assert.match(text(root), /用户名或密码错误/)
  assert.equal(find(root, node => node.tag === 'input' && node.props.type === 'password').value, '')
  f.authError = false
  input(find(root, node => node.tag === 'input' && node.props.type === 'password'), 'correct-password')
  await fire(find(root, node => node.tag === 'form'), 'onSubmit')
  assert.equal(router.currentRoute.value.name, 'desktop')
  assert.equal(globalThis.document.title, '连接配置 · Chery 本地')
})

test('local web UI: Enter uses the default browser destination, failed account saving preserves input and identity change clears it', async t => {
  const { root, fixture: f } = await mount(t)
  await fire(button(root, '添加连接'), 'onClick')
  let form = find(root, node => node.tag === 'form' && node.props.class === 'profile-form')
  await fire(form, 'onSubmit')
  assert.equal(find(root, node => node.props.id === 'entry-host').props['aria-invalid'], true)
  assert.equal(f.saved.length, 0)
  input(find(root, node => node.props.id === 'entry-host'), '192.168.1.8')
  input(find(root, node => node.props.id === 'entry-user'), 'ubuntu')
  await fire(form, 'onSubmit')
  assert.equal(f.saved[0].destination, 'local')
  assert.equal(f.saved[0].name, '')
  await fire(button(root, '添加连接'), 'onClick')
  input(find(root, node => node.props.id === 'entry-host'), 'host')
  input(find(root, node => node.props.id === 'entry-user'), 'user')
  f.saveError = true
  await fire(button(find(root, node => node.tag === 'form' && node.props.class === 'profile-form'), '本地账号'), 'onClick')
  assert.equal(find(root, node => node.props.id === 'entry-host').value, 'host')
  assert.match(text(root), /保存失败/)
  f.store.configurationIdentity = 'local-web:instance:B'
  await turn()
  assert.equal(Boolean(find(root, node => node.props.id === 'entry-host')), false)
})

test('local web UI: fingerprint confirmation enters only the standalone workspace; explicit domain leave respects the shared guard', async t => {
  const { root, router, fixture: f } = await mount(t)
  await fire(find(root, node => node.props['data-login-id'] === 'local_a'), 'onClick')
  assert.equal(f.started.length, 1)
  assert.equal(router.currentRoute.value.name, 'desktop')
  assert.match(text(root), /SHA256:verified/)
  await fire(button(root, '确认并去登录'), 'onClick')
  assert.equal(router.currentRoute.value.name, 'desktop-session')
  f.allowLeave = false
  await router.push({ name: 'local-login' })
  assert.equal(router.currentRoute.value.name, 'desktop-session')
  assert.equal(f.shutdowns, 0)
  f.allowLeave = true
  await router.push({ name: 'local-login' })
  assert.equal(router.currentRoute.value.name, 'local-login')
  assert.equal(f.shutdowns, 1)
})

test('local web UI: cancel settles a late connection attempt without self-await or navigating to password entry', async t => {
  const { root, router, fixture: f } = await mount(t)
  const wait = Promise.withResolvers()
  f.beginWait = wait.promise
  const login = fire(find(root, node => node.props['data-login-id'] === 'local_a'), 'onClick')
  await turn()
  const cancelling = fire(button(root, '取消连接'), 'onClick')
  await turn()
  wait.resolve()
  await Promise.all([login, cancelling])
  assert.equal(f.cancellations, 2)
  assert.equal(f.store.activeAttempt.state, 'cancelled')
  assert.equal(router.currentRoute.value.name, 'desktop')
})

test('local web UI: LAN initialization and recovery never show a grant form; passive expiry does not navigate away from work', async t => {
  const { root, router, fixture: f } = await mount(t)
  f.store.windows.push({ windowId: 'draft-window' })
  await router.push({ name: 'desktop-session' })
  f.login.value = null
  await turn()
  assert.equal(router.currentRoute.value.name, 'desktop-session')
  globalThis.window.location.hostname = '192.168.1.8'
  await router.push({ name: 'local-initialize' })
  assert.match(text(root), /不能在此初始化或恢复/)
  assert.equal(Boolean(find(root, node => node.tag === 'form')), false)
  await router.push({ name: 'local-recover' })
  assert.equal(Boolean(find(root, node => node.tag === 'form')), false)
  assert.equal(f.control.length, 0)
})

test('local web UI: account confirmation cannot mutate the next login and identity change clears password fields and account list', async t => {
  const { root, fixture: f } = await mount(t)
  await fire(button(root, '本地账号'), 'onClick')
  assert.match(text(root), /other-user/)
  const panel = find(root, node => node.props.id === 'local-account-panel')
  for (const node of walk(panel).filter(node => node.tag === 'input' && node.props.type === 'password')) input(node, 'must-clear-secret')
  const wait = Promise.withResolvers()
  f.confirmWait = wait.promise
  const toggling = fire(button(root, '禁用 other-user'), 'onClick')
  await turn()
  f.login.value = { user: { id: 'C', username: 'next-user', isAdmin: false }, csrfToken: 'csrf-C' }
  await turn()
  wait.resolve()
  await toggling
  assert.equal(f.accountCalls.some(call => call.method !== 'GET'), false)
  assert.doesNotMatch(text(panel), /other-user|原登录已失效/)
  assert.equal(walk(panel).filter(node => node.tag === 'input' && node.props.type === 'password').every(node => node.value === ''), true)
})

test('local web UI: closing account management clears secrets and rejects a pending confirmed mutation', async t => {
  const { root, fixture: f } = await mount(t)
  await fire(button(root, '本地账号'), 'onClick')
  const wait = Promise.withResolvers()
  f.confirmWait = wait.promise
  const toggling = fire(button(root, '禁用 other-user'), 'onClick')
  await turn()
  await fire(button(root, '本地账号'), 'onClick')
  wait.resolve()
  await toggling
  assert.equal(f.accountCalls.some(call => call.method !== 'GET'), false)
})

test('local web UI: switching login purpose aborts old work; its late success cannot navigate or clear the new password', async t => {
  const { root, router, fixture: f } = await mount(t, { loggedIn: false })
  const wait = Promise.withResolvers()
  f.authWait = wait.promise
  input(find(root, node => node.props.autocomplete === 'username'), 'operator')
  input(find(root, node => node.props.type === 'password'), 'old-login-password')
  const login = fire(find(root, node => node.tag === 'form'), 'onSubmit')
  await turn()
  await router.push({ name: 'local-recover' })
  await turn()
  assert.equal(f.auth[0].signal.aborted, true)
  input(find(root, node => node.props.type === 'password'), 'new-recovery-password')
  wait.resolve()
  await login
  assert.equal(router.currentRoute.value.name, 'local-recover')
  assert.equal(find(root, node => node.props.type === 'password').value, 'new-recovery-password')
  assert.equal(Boolean(button(root, '重置密码')), true)
})

test('local web UI: late bootstrap receipt after leaving its page cannot appear in a different auth form', async t => {
  const { root, router, fixture: f } = await mount(t, { loggedIn: false, initial: '/initialize' })
  const wait = Promise.withResolvers()
  f.controlWait = wait.promise
  input(find(root, node => node.props.autocomplete === 'off'), 'one-use-code')
  input(find(root, node => node.props.autocomplete === 'username'), 'operator')
  input(find(root, node => node.props.type === 'password'), 'new-admin-password')
  const creating = fire(find(root, node => node.tag === 'form'), 'onSubmit')
  await turn()
  await router.push({ name: 'local-login' })
  await turn()
  assert.equal(f.control[0].signal.aborted, true)
  wait.resolve()
  await creating
  assert.equal(router.currentRoute.value.name, 'local-login')
  assert.doesNotMatch(text(root), /管理员已创建|密码已重置/)
})

test('local web App: actual cache retains configuration draft and workspace on internal navigation and blocked external leave', async t => {
  const { root, router, fixture: f } = await mount(t, { framework: true })
  await fire(button(root, '添加连接'), 'onClick')
  input(find(root, node => node.props.id === 'entry-host'), 'unsaved-config-host')
  f.store.windows.push({ windowId: 'draft-window' })
  await router.push({ name: 'desktop-session' })
  await turn()
  assert.equal(Boolean(find(root, node => node.props.class === 'local-header local-controls')), false)
  f.login.value = null
  await turn()
  assert.equal(router.currentRoute.value.name, 'desktop-session')
  assert.equal(f.store.windows[0].windowId, 'draft-window')
  f.login.value = { user: { id: 'A', username: 'operator' }, csrfToken: 'csrf-A' }
  await router.push({ name: 'desktop' })
  await turn()
  assert.equal(find(root, node => node.props.id === 'entry-host').value, 'unsaved-config-host')
  const stop = router.beforeResolve(to => to.name === 'local-recover' ? false : true)
  await router.push({ name: 'local-recover' })
  await turn()
  stop()
  assert.equal(router.currentRoute.value.name, 'desktop')
  assert.equal(f.shutdowns, 0)
  assert.equal(find(root, node => node.props.id === 'entry-host').value, 'unsaved-config-host')
})

test('local web App: a logout confirmation for A cannot log out replacement B or discard its workspace', async t => {
  const { root, router, fixture: f } = await mount(t, { framework: true })
  const wait = Promise.withResolvers()
  f.guardWait = wait.promise
  const leaving = fire(button(root, '退出账号'), 'onClick')
  await turn()
  f.login.value = { user: { id: 'B', username: 'next-user' }, csrfToken: 'csrf-B' }
  wait.resolve()
  await leaving
  assert.equal(f.logouts, 0)
  assert.equal(f.shutdowns, 0)
  assert.equal(router.currentRoute.value.name, 'desktop')
  assert.match(text(root), /未退出新账号/)
})

test.after(() => hooks.deregister())
