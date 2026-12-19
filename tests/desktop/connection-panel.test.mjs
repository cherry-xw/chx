import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import { createRenderer, defineComponent, h, nextTick, onBeforeUnmount, reactive } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { parse, compileScript, compileStyle } from 'vue/compiler-sfc'
import ts from 'typescript'

// Actual configuration, password and shared-layout SFCs + memory router.
// Only the remote store and unrelated overlay controls are adapters, not guards.
const adapter = `data:text/javascript,${encodeURIComponent(`
  import { defineComponent, h } from '${import.meta.resolve('vue')}';
  export function useDesktopStore() { return globalThis.__connectionFixture.store; }
  export function clearFileSessions() {}
  export function fileSessionFor() { return { prefetch() {}, reconcile: async () => {}, stalePaths: new Set() }; }
  export const sharedDesktopRuntime = { onEvent() { return () => {}; } };
  export function onTokenCleared(listener) { const fixture = globalThis.__connectionFixture; fixture.tokenCleared.push(listener); return () => { fixture.tokenCleared = fixture.tokenCleared.filter(item => item !== listener); }; }
  export const desktopMessageBox = {
    confirm: async (message, title, options) => {
      const fixture = globalThis.__connectionFixture;
      fixture.confirmations.push({ message, title, options });
      if (fixture.onConfirm) return fixture.onConfirm({ message, title, options });
      if (fixture.rejectConfirmation) throw 'cancel';
    }
  };
  export const ElConfigProvider = defineComponent({ setup(_props, { slots }) { return () => h('div', {}, slots.default?.()); } });
  export const ElIcon = ElConfigProvider;
  export const ElDialog = defineComponent({ props: ['modelValue'], setup(props, { slots }) { return () => props.modelValue ? h('div', {}, slots.default?.()) : null; } });
  export const ElSelect = ElConfigProvider, ElOptionGroup = ElConfigProvider, ElOption = ElConfigProvider;
  export const SlickList = ElConfigProvider, SlickItem = ElConfigProvider;
  export function useNavStore() { return globalThis.__connectionFixture.nav; }
  export function useUserInfoStore() { return globalThis.__connectionFixture.user; }
  export function useLinkOpeningStore() { return { description: '新页打开', openURL() {} }; }
  export function encode(value) { return value; }
  export default defineComponent({ setup() { return () => h('div', { 'data-overlay-adapter': true }); } });
`)}`
const confirmationAdapter = `data:text/javascript,${encodeURIComponent(`
  import { defineComponent } from '${import.meta.resolve('vue')}';
  export default defineComponent({ props: ['disabled'], emits: ['done'], setup(_props, { slots, emit }) { return () => slots.default?.({ next: () => emit('done') }); } });
`)}`
const progressAdapter = 'data:text/javascript,export default function() {}'
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('SecondConfirmation.vue')) return { url: confirmationAdapter, shortCircuit: true }
    if (specifier === './progress') return { url: progressAdapter, shortCircuit: true }
    if (['element-plus', 'vue-slicksort', '@/utils/common', '@/stores/desktop', '@/stores/nav', '@/stores/counter', '@/stores/link-opening', '@/api/middleware/token', '@/features/desktop/apps/fileSession', '@/features/desktop/runtime/DesktopRuntime'].includes(specifier) || specifier.endsWith('desktopDialogs') || specifier.endsWith('DesktopOverlayHost.vue') || specifier.endsWith('CrtOverlay.vue') || specifier.endsWith('.css')) return { url: adapter, shortCircuit: true }
    if (specifier === 'vue' && context.parentURL?.startsWith('data:')) return { url: import.meta.resolve('vue'), shortCircuit: true }
    if (specifier.startsWith('@/')) return next(new URL(`../../src/${specifier.slice(2)}${/\.(vue|ts)$/.test(specifier) ? '' : '.ts'}`, import.meta.url).href, context)
    if (specifier.startsWith('.') && context.parentURL?.includes('/src/') && !context.parentURL?.includes('node_modules') && !/\.[a-z]+$/i.test(specifier)) return next(`${specifier}.ts`, context)
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.vue')) return next(url, context)
    const { descriptor } = parse(fs.readFileSync(new URL(url), 'utf8'))
    const script = compileScript(descriptor, { id: 'connection-test', inlineTemplate: true, templateOptions: { compilerOptions: { hoistStatic: false } } })
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText }
  }
})
const { default: Connections } = await import('../../src/pages/desktop/connections.vue')
const { default: Login } = await import('../../src/features/desktop/shell/DesktopConnectionPanel.vue')
const { default: Layout } = await import('../../src/pages/desktop/layout.vue')
const { default: Framework } = await import('../../src/components/layer/container.vue')
const { default: Tabs } = await import('../../src/components/layer/TabManage.vue')
const { default: CachedPages } = await import('../../src/components/layer/keepAliveRouteView.vue')
const { default: mainRoutes } = await import('../../src/router/main/index.ts')
const { default: Search } = await import('../../src/pages/main/entrance/search.vue')
hooks.deregister()

const setParent = (node, parent) => Object.defineProperty(node, 'parent', { value: parent, writable: true, configurable: true, enumerable: false })
const renderer = createRenderer({
  createElement: tag => ({ tag, tagName: tag.toUpperCase(), children: [], props: {}, style: {}, addEventListener() {}, getRootNode: () => globalThis.document,
    focus() { globalThis.document.activeElement = this }, select() {}, reportValidity: () => true,
    closest(selector) { return selector === '[inert]' && this.props.inert === true ? this : this.parent?.closest?.(selector) ?? null },
    querySelectorAll() { return walk(this).filter(node => node.props?.['data-login-id']) },
    get dataset() { return { loginId: this.props['data-login-id'] } }
  }),
  createText: text => ({ text, children: [], getRootNode: () => globalThis.document }), createComment: () => ({ children: [], getRootNode: () => globalThis.document }),
  setText: (node, text) => { node.text = text }, setElementText: (node, text) => { node.text = text },
  patchProp: (node, key, _old, value) => { node.props[key] = value },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] || null,
  insert(node, parent, anchor) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, parent); const i = anchor ? parent.children.indexOf(anchor) : -1; if (i < 0) parent.children.push(node); else parent.children.splice(i, 0, node) },
  remove(node) { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); setParent(node, null) }
})
const turn = async () => { await nextTick(); await new Promise(resolve => setImmediate(resolve)); await nextTick() }
const walk = node => [node, ...node.children.flatMap(walk)]
const text = node => [node.text || '', ...node.children.map(text)].join('')
const target = { host: '192.168.68.164', port: 2222, username: 'ubuntu' }
const localProfile = { id: 'local_one', label: '家里的 Ubuntu', ...target, rememberHostKey: false, source: 'local' }
const cloudProfile = { id: 'cloud_one', label: '远程主机', host: '10.2.3.6', port: 2200, username: 'remote', rememberHostKey: true, source: 'account' }
async function mount(t, { authMode = 'guest', websiteLoggedIn = authMode === 'account', initial = '/desktop', attempt = null, framework = false } = {}) {
  const original = { window: globalThis.window, document: globalThis.document, Document: globalThis.Document }
  globalThis.window = new EventTarget()
  const media = Object.assign(new EventTarget(), { matches: false })
  globalThis.window.matchMedia = query => query === '(max-width: 1024px), (pointer: coarse) and (hover: none)' ? media : { matches: false }
  globalThis.Document = class { activeElement = null; querySelector() { return null } }
  globalThis.document = new globalThis.Document()
  const fixture = { tokenCleared: [], confirmations: [], saved: [], started: [], submitted: [], decisions: [], removed: [], forgotten: [], aborted: 0, shutdowns: 0, guards: 0, sessionMounts: 0, sessionUnmounts: 0, store: reactive({
    authMode, desktopId: 'desktop', profiles: [localProfile, cloudProfile], hostKeys: [], windows: [], isConnected: false,
    initializing: false, identityError: '', activeAttempt: attempt, activeConnection: null,
    configurationIdentity: 'initial', profilesLoading: false, profilesError: '',
    get canSaveCloudProfiles() { return fixture.user.isLoggedIn },
    loginDraft: null,
    get canEnterDesktopSession() { return !!this.loginDraft || this.isConnected || this.windows.length > 0 || ['awaiting-host-confirmation', 'awaiting-password', 'authenticating'].includes(this.activeAttempt?.state) },
    selectLoginProfile(profile) { this.loginDraft = { profileId: profile.id, label: profile.label, host: profile.host, port: profile.port, username: profile.username, rememberHostKey: profile.rememberHostKey ?? true } },
    clearLoginDraft() { this.loginDraft = null },
    async startLoginAttempt(value) { await this.ensureConnectionManagerInitialized(); return this.beginConnectionAttempt(value) },
    ensureConnectionManagerInitialized: async () => {},
    loadConnectionProfiles: async () => {},
    refreshProfilesAndHostKeys: async () => {},
    beginConnectionAttempt: async value => { fixture.started.push(value); fixture.store.activeAttempt = { attemptId: 'attempt', target: value, state: 'awaiting-host-confirmation', hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:example' } }; return fixture.store.activeAttempt },
    saveConnectionProfile: async value => { fixture.saved.push(value); const source = value.destination || 'local'; const existing = fixture.store.profiles.find(p => p.id === value.profileId); const profile = { ...value, label: value.name.trim() || `${value.username}@${value.host}`, id: existing?.source === source ? existing.id : `${source === 'local' ? 'local' : 'cloud'}_added_${fixture.saved.length}`, source }; fixture.store.profiles = [...fixture.store.profiles.filter(p => p.id !== profile.id), profile]; return profile },
    removeProfile: async id => { fixture.removed.push(id); fixture.store.profiles = fixture.store.profiles.filter(p => p.id !== id) },
    removeTrustedHostKey: async id => { fixture.forgotten.push(id) },
    resetHostTrust: async (records, target) => { fixture.forgotten.push(...records.map(row => row.id)); fixture.resetTarget = target; return true },
    submitAttemptPassword: async value => { fixture.submitted.push(value); fixture.store.activeAttempt.state = 'authenticating' },
    submitHostKeyDecision: async value => { fixture.decisions.push(value); if (!value) { await fixture.store.cancelPendingConnectionAttempt(); return null } fixture.store.activeAttempt.state = 'awaiting-password'; return fixture.store.activeAttempt },
    cancelPendingConnectionAttempt: async () => { if (fixture.store.activeAttempt && !['failed', 'expired', 'cancelled', 'connected'].includes(fixture.store.activeAttempt.state)) { fixture.aborted++; fixture.store.activeAttempt.state = 'cancelled' } },
    collectCloseGuards: () => [],
    confirmBeforeDesktopLeave: async () => { fixture.guards++; return fixture.allowLeave !== false },
    shutdownDesktopInstance: async () => { fixture.shutdowns++ },
    connectionMethod: 'cloud',
    directAddressPreference: 'http://127.0.0.1:17865',
    directAccess: { state: 'unchecked', origin: '', message: '填写映射服务地址与访问密钥后连接；尚未连接 SSH' },
    localAccess: { state: 'unchecked', message: '使用本机直连前，请确认扩展和本地程序已准备好' },
    switchConnectionMethod: async method => { fixture.store.connectionMethod = method; return true },
    connectDirectService: async (origin, key, isCurrent) => {
      fixture.directConnects = (fixture.directConnects || 0) + 1
      fixture.lastDirectConnect = { origin, key, current: isCurrent?.() }
      fixture.store.directAccess = { state: 'ready', origin, message: '映射已准入，尚未连接 SSH；请选择匹配的入口去登录', summary: { sessionId: 's1', ownerScope: 'local-direct:m1', expiresAt: 2, absoluteExpiresAt: 3, instanceId: 'i1', bootId: 'b1', mapping: { id: 'm1', generation: 1, keyVersion: 1, name: '家里映射', target: { protocol: 'ssh', host: '192.168.1.20', port: 22 }, browserProtocol: 'http-ws' } } }
      return true
    },
    cancelDirectAdmission: async () => { fixture.store.directAccess = { state: 'unchecked', origin: fixture.store.directAccess.origin, message: '已取消本地准入，重新连接时请填写访问密钥' } },
    disconnectDirectService: async () => { fixture.store.directAccess = { state: 'unchecked', origin: fixture.store.directAccess.origin, message: '本地映射已断开；重新连接需要访问密钥' }; return true }
  }) }
  fixture.user = reactive({ isLoggedIn: websiteLoggedIn })
  fixture.nav = { nav: reactive([]), name2Nav: Object.fromEntries([['entrance', '首页'], ['services', '个人服务'], ['desktop', 'SSH 桌面']].map(([name, label]) => [name, { name, label, secondConfirmation: false }])) }
  globalThis.__connectionFixture = fixture
  fixture.compact = async matches => { media.matches = matches; media.dispatchEvent(new Event('change')); await turn() }
  const Header = defineComponent({
    props: ['compact', 'tabCount'], emits: ['openTabs'],
    setup(props, { emit }) { return () => h('header', [h(Search), props.compact ? h('button', { onClick: () => emit('openTabs') }, `站内页签 ${props.tabCount}`) : null]) }
  })
  const Session = defineComponent({ setup() { fixture.sessionMounts++; onBeforeUnmount(() => fixture.sessionUnmounts++); return () => h(Login) } })
  const desktopRoute = { ...mainRoutes.children.find(route => route.name === 'desktop-root'), component: Layout, children: [
    { path: '', name: 'desktop', component: Connections },
    { path: 'session', name: 'desktop-session', meta: { desktopMode: true }, component: Session }
  ] }
  const router = createRouter({ history: createMemoryHistory(), routes: framework ? [
    { path: '/layer', name: 'site-layer', meta: { siteFramework: true }, component: Framework, children: [
      { path: 'blank', name: 'site-tabs', components: { default: Tabs, nav: { render: () => h('nav', 'Site navigation') }, header: Header }, children: [
        { ...mainRoutes, component: CachedPages, children: [desktopRoute,
          { path: 'entrance', name: 'entrance', component: { render: () => h('p', 'Home') } },
          { path: 'services/chat', name: 'chat', component: { render: () => h('p', 'Chat') } },
          { path: 'services', name: 'services', component: { render: () => h('p', 'Services') } }
        ] }
      ] }
    ] },
    { path: '/login', name: 'login', component: { render: () => h('p', 'Site login') } }
  ] : [
    { path: '/desktop', component: Layout, children: [{ path: '', name: 'desktop', component: Connections }, { path: 'session', name: 'desktop-session', component: Session }] },
    { path: '/', name: 'entrance', component: { render: () => h('p', 'Home') } },
    { path: '/login', name: 'login', component: { render: () => h('p', 'Site login') } }
  ] })
  await router.push(initial)
  const root = { children: [], getRootNode: () => globalThis.document }
  const app = renderer.createApp({ render: () => h(RouterView) })
  app.use(router); app.mount(root)
  t.after(() => { app.unmount(); delete globalThis.__connectionFixture; Object.assign(globalThis, original) })
  fixture.router = router
  fixture.root = root
  fixture.nodes = () => walk(root)
  fixture.button = label => fixture.nodes().find(node => node.tag === 'button' && (text(node) === label || node.props['aria-label'] === label))
  fixture.close = () => fixture.button('关闭SSH 桌面').props.onClick({ stopPropagation() {} })
  fixture.input = autocomplete => fixture.nodes().find(node => node.tag === 'input' && node.props.autocomplete === autocomplete)
  fixture.name = () => fixture.nodes().find(node => node.tag === 'input' && node.props.maxlength === '80')
  fixture.checkbox = () => fixture.nodes().find(node => node.tag === 'input' && node.props.type === 'checkbox' && node.props.id !== 'desktop-direct-toggle')
  fixture.card = () => fixture.nodes().filter(node => node.tag === 'li' && node.props.class === 'connection-card')
  fixture.update = async (input, value) => { input.props['onUpdate:modelValue'](value); await turn() }
  fixture.submit = async () => { await fixture.nodes().find(node => node.tag === 'form' && node.props.role !== 'search').props.onSubmit({ preventDefault() {} }); await turn() }
  fixture.save = async destination => { await fixture.button(destination).props.onClick({ preventDefault() {} }); await turn() }
  await turn()
  return fixture
}

test('configuration is a page with connection cards, accurate privacy disclosure and no password or tabs', async t => {
  const h = await mount(t)
  assert.equal(Boolean(h.button('去登录 家里的 Ubuntu')), true)
  assert.equal(Boolean(h.button('去登录 远程主机')), true)
  assert.equal(Boolean(h.input('current-password')), false)
  assert.equal(h.nodes().some(node => ['dialog', 'nav'].includes(node.tag)), false)
  const security = h.nodes().find(node => node.props?.class === 'connection-summary')
  assert.equal(walk(security).some(node => node.tag === 'h2' && text(node) === '安全说明' && walk(node).some(item => item.tag === 'svg')), true)
  const summary = walk(security).find(node => node.props?.class === 'security-summary')
  assert.equal(text(summary), '本站不存密码、不留存任何连接数据，连接由本站服务中转，服务只中转不保存；连接配置仅在你选择保存时留存。')
  assert.equal(summary.parent.tag, 'section')
  const details = walk(security).find(node => node.tag === 'details')
  assert.equal(Boolean(details.props.open), false)
  assert.equal(walk(details).some(node => node.tag === 'summary' && text(node) === '更多安全细节'), true)
  assert.match(text(details), /两段分别加密/)
  assert.match(text(details), /账号记到云端/)
  assert.match(text(details), /必要的状态和清理元数据/)
  assert.doesNotMatch(text(security), /不会存任何信息|技术上不可读/)
  assert.equal(h.nodes().some(node => text(node).includes('服务端运行时可接触认证及会话数据')), true)
  assert.equal(h.started.length, 0)
  assert.equal(h.nodes().some(node => node.tag === 'h1'), false)
  assert.equal(h.nodes().some(node => node.tag === 'a' && text(node).includes('返回首页')), false)
  assert.equal(h.nodes().some(node => text(node).includes('先配置连接')), false)
  const page = h.nodes().find(node => node.props?.class === 'connections-content')
  assert.equal(page.children.find(node => node.tag)?.props.class, 'connection-summary')
})

test('shortcut navigates without runtime requests; edited target authenticates only after fingerprint confirmation modal', async t => {
  const h = await mount(t)
  let initialized = 0
  let confirmModal
  h.onConfirm = () => new Promise(resolve => { confirmModal = resolve })
  h.store.ensureConnectionManagerInitialized = async () => { initialized++ }
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  assert.equal(initialized, 0)
  assert.equal(h.started.length, 0)
  await h.update(h.input('hostname'), 'new.example.invalid')
  await h.update(h.input('username'), 'newuser')
  await h.update(h.input('current-password'), 'secret')
  const auth = h.submit(); await turn()
  assert.equal(initialized, 1)
  assert.deepEqual(h.started, [{ host: 'new.example.invalid', port: 2222, username: 'newuser', rememberHostKey: false }])
  assert.equal(h.submitted.length, 0)
  assert.equal(h.confirmations.length, 1)
  assert.equal(h.confirmations[0].title, '确认服务器身份')
  assert.match(h.confirmations[0].message, /ssh-ed25519/)
  assert.match(h.confirmations[0].message, /SHA256:example/)
  confirmModal(); await auth; await turn()
  assert.deepEqual(h.decisions, [true])
  assert.deepEqual(h.submitted, ['secret'])
  assert.equal(h.saved.length, 0)
})

for (const mode of ['guest', 'account']) test(`${mode} explicitly saves a non-secret entry without connecting`, async t => {
  const h = await mount(t, { authMode: mode })
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.name(), '新连接')
  await h.update(h.input('hostname'), '192.168.1.20')
  await h.update(h.input('username'), 'ubuntu')
  assert.equal(Boolean(h.button(mode === 'guest' ? '本地' : '云端')), true)
  assert.equal(h.checkbox().checked, true)
  await h.update(h.checkbox(), false)
  await h.save(mode === 'guest' ? '本地' : '云端')
  assert.equal(h.saved.length, 1)
  assert.equal(h.saved[0].host, '192.168.1.20')
  assert.equal(h.saved[0].rememberHostKey, false)
  assert.equal(Object.hasOwn(h.saved[0], 'password'), false)
  assert.equal(h.started.length, 0)
  assert.equal(h.store.profiles.length, 3)
})

test('editing preserves profile identity, search filters name/host/user, deletion requires confirmation', async t => {
  const h = await mount(t)
  const search = h.nodes().find(node => node.props?.type === 'search')
  for (const query of ['Ubuntu', '192.168.68', ' UBUNTU ']) { await h.update(search, query); assert.equal(Boolean(h.button('去登录 远程主机')), false); assert.equal(Boolean(h.button('去登录 家里的 Ubuntu')), true) }
  await h.button('编辑 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.input('hostname').value, target.host)
  assert.equal(h.input('username').value, target.username)
  await h.save('本地')
  assert.equal(h.saved[0].profileId, localProfile.id)
  h.rejectConfirmation = true
  await h.button('删除 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.removed.length, 0)
  h.rejectConfirmation = false
  await h.button('删除 家里的 Ubuntu').props.onClick(); await turn()
  assert.deepEqual(h.removed, [localProfile.id])
  assert.equal(h.started.length, 0)
})

test('failed entry save keeps the form and target available for retry', async t => {
  const h = await mount(t)
  await h.button('编辑 家里的 Ubuntu').props.onClick(); await turn()
  h.store.saveConnectionProfile = async () => { throw new Error('storage unavailable') }
  await h.save('本地')
  assert.equal(h.input('hostname').value, target.host)
  assert.equal(h.nodes().some(node => node.props?.role === 'alert' && text(node).includes('storage unavailable')), true)
  assert.equal(Boolean(h.button('本地')), true)
})

for (const mode of ['guest', 'account']) test(`${mode} adds with cancel/local/cloud and defaults Enter to local save before login`, async t => {
  const h = await mount(t, { authMode: mode })
  h.store.profiles = []; await turn()
  await h.button('添加连接').props.onClick(); await turn()
  const form = h.nodes().find(node => node.tag === 'form')
  const buttons = walk(form).filter(node => node.tag === 'button')
  assert.deepEqual(buttons.map(text), ['取消', '本地', '云端'])
  assert.deepEqual(buttons.map(node => node.props.type), ['button', 'submit', 'button'])
  for (const button of buttons.slice(1)) assert.equal(walk(button).some(node => node.tag === 'svg' && node.props['aria-hidden'] === 'true'), true)
  assert.match(h.button('本地').props.class, /primary/)
  assert.equal(Boolean(h.button('仅本次登录')), false)
  assert.equal(Object.hasOwn(h.name().props, 'required'), false)
  assert.equal(Object.hasOwn(form.props, 'novalidate'), true)
  assert.equal(globalThis.document.activeElement.props.maxlength, '80')
  assert.deepEqual(walk(form).filter(node => node.tag === 'input').map(node => node.props.autocomplete || node.props.type || node.props.maxlength), ['80', 'hostname', 'number', 'username', 'checkbox'])
  await h.update(h.input('hostname'), 'once.example.invalid')
  await h.update(h.input('username'), 'once')
  await h.update(h.checkbox(), false)
  assert.equal(Boolean(h.button('本地').props.disabled), false)
  assert.equal(h.started.length, 0)
  await h.update(h.name(), '本地示例')
  assert.equal(Boolean(h.button('本地').props.disabled), false)
  await h.submit()
  assert.equal(h.saved.length, 1)
  assert.equal(h.saved[0].destination, 'local')
  assert.equal(h.saved[0].rememberHostKey, false)
  assert.equal(h.started.length, 0)
  assert.equal(h.store.profiles[0].source, 'local')
  assert.equal(Boolean(h.name()), false)
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(Boolean(h.input('current-password')), false)
  await h.button('去登录 本地示例').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  assert.equal(h.started.length, 0)
  assert.equal(Boolean(h.input('current-password')), true)
  await h.update(h.input('current-password'), 'secret')
  await h.submit()
  assert.deepEqual(h.started, [{ profileId: h.store.profiles[0].id, host: 'once.example.invalid', port: 22, username: 'once', rememberHostKey: false }])
  assert.equal(h.store.activeAttempt.attemptId, 'attempt')
  assert.deepEqual(h.decisions, [true])
  assert.deepEqual(h.submitted, ['secret'])
  await h.button('返回配置').props.onClick(); await turn()
  assert.equal(Boolean(h.button('去登录 本地示例')), true)
  assert.equal(h.saved.length, 1)
  assert.equal(h.store.profiles.length, 1)
})

test('guest cloud save is visibly unavailable, explains why and never saves or connects', async t => {
  const h = await mount(t)
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.name(), '访客示例')
  await h.update(h.input('hostname'), 'guest.example.invalid')
  await h.update(h.input('username'), 'once')
  assert.equal(h.button('云端').props.disabled, true)
  assert.equal(h.button('云端').props['aria-describedby'], 'cloud-save-help')
  assert.match(text(h.nodes().find(node => node.props?.id === 'cloud-save-help')), /登录网站账号后/)
  await h.save('云端')
  assert.equal(h.saved.length, 0)
  assert.equal(h.started.length, 0)
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  await h.button('取消').props.onClick(); await turn()
  assert.equal(Boolean(h.name()), false)
  assert.equal(text(globalThis.document.activeElement), '添加连接')
})

test('save buttons do not pre-disable for empty fields; clicking highlights each missing required field with focus and linked errors', async t => {
  const h = await mount(t, { authMode: 'account' })
  await h.button('添加连接').props.onClick(); await turn()
  assert.equal(Boolean(h.button('本地').props.disabled), false)
  assert.equal(Boolean(h.button('云端').props.disabled), false)
  assert.equal(h.input('hostname').props['aria-invalid'], undefined)
  await h.save('本地')
  assert.equal(h.saved.length, 0)
  assert.equal(h.input('hostname').props['aria-invalid'], true)
  assert.equal(h.input('username').props['aria-invalid'], true)
  assert.equal(h.input('hostname').props['aria-describedby'], 'host-error')
  assert.equal(h.input('username').props['aria-describedby'], 'username-error')
  assert.equal(globalThis.document.activeElement.props.autocomplete, 'hostname')
  assert.equal(h.nodes().some(node => node.props?.id === 'host-error' && text(node).includes('请填写主机地址')), true)
  await h.update(h.input('hostname'), 'example.invalid')
  assert.equal(h.input('hostname').props['aria-invalid'], undefined)
  await h.save('云端')
  assert.equal(globalThis.document.activeElement.props.autocomplete, 'username')
  assert.equal(h.saved.length, 0)
  await h.update(h.input('username'), 'demo')
  assert.equal(h.input('username').props['aria-invalid'], undefined)
  await h.save('本地')
  assert.equal(h.saved.length, 1)
  assert.equal(Boolean(h.button('去登录 demo@example.invalid')), true)
  assert.equal(h.started.length, 0)
})

for (const authMode of ['guest', 'account']) test(`${authMode} local button remains usable with missing desktop, runtime error and loading state`, async t => {
  const h = await mount(t, { authMode })
  h.store.desktopId = null; h.store.initializing = true; h.store.identityError = 'runtime unavailable'
  h.store.profilesLoading = true; h.store.profilesError = 'cloud unavailable'
  h.store.ensureConnectionManagerInitialized = async () => { throw new Error('must only run at login') }
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'not a valid/ssh host')
  await h.update(h.input('username'), 'demo')
  await h.update(h.nodes().find(node => node.props?.type === 'number'), '')
  assert.equal(Boolean(h.button('本地').props.disabled), false)
  assert.equal(h.nodes().some(node => node.tag === 'fieldset' && Boolean(node.props.disabled)), false)
  await h.save('本地')
  assert.equal(h.saved.length, 1)
  assert.equal(h.saved[0].port, '')
  assert.equal(Boolean(h.button('去登录 demo@not a valid/ssh host')), true)
  assert.equal(h.started.length, 0)
})

test('website account can click cloud even when the old desktop is guest and has no desktop ID', async t => {
  const h = await mount(t, { authMode: 'guest', websiteLoggedIn: true })
  h.store.desktopId = null; h.store.identityError = 'expired guest'
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'cloud.invalid')
  await h.update(h.input('username'), 'demo')
  assert.equal(h.button('云端').props.disabled, false)
  await h.save('云端')
  assert.equal(h.saved[0].destination, 'account')
  assert.equal(Boolean(h.button('去登录 demo@cloud.invalid')), true)
  assert.equal(h.started.length, 0)
})

test('local save is usable while cloud save is pending; its success is not replaced by the late cloud form result', async t => {
  const h = await mount(t, { authMode: 'account' })
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'example.invalid')
  await h.update(h.input('username'), 'demo')
  let finish
  const save = h.store.saveConnectionProfile
  h.store.saveConnectionProfile = value => value.destination === 'account' ? new Promise(resolve => { finish = async () => resolve(await save(value)) }) : save(value)
  const cloud = h.save('云端'); await turn()
  assert.equal(Boolean(h.button('本地').props.disabled), false)
  await h.save('本地')
  assert.match(text(h.root), /连接入口已保存到本地/)
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.name(), '新的草稿')
  await finish(); await cloud
  assert.equal(h.name().value, '新的草稿')
  assert.equal(h.started.length, 0)
})

test('invalid saved target is checked on login submit, before runtime initialization', async t => {
  const h = await mount(t)
  let initialized = 0
  h.store.ensureConnectionManagerInitialized = async () => { initialized++ }
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'https://not-an-ssh-host/path')
  await h.update(h.input('username'), 'demo')
  await h.save('本地')
  assert.equal(h.saved.length, 1)
  assert.equal(initialized, 0)
  await h.button('去登录 demo@https://not-an-ssh-host/path').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  assert.equal(initialized, 0)
  await h.update(h.input('current-password'), 'secret')
  await h.submit()
  assert.equal(initialized, 0)
  assert.equal(h.started.length, 0)
  assert.match(text(h.root), /连接参数无效/)
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
})

test('website auth loss leaves the configuration public and local save usable, rather than forcing website login', async t => {
  const h = await mount(t, { authMode: 'account' })
  h.store.desktopId = null; h.store.authMode = null
  h.user.isLoggedIn = false; h.store.configurationIdentity = 'guest'
  for (const notify of h.tokenCleared) notify()
  await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  await h.button('添加连接').props.onClick(); await turn()
  assert.equal(Boolean(h.button('本地').props.disabled), false)
  assert.equal(h.button('云端').props.disabled, true)
  await h.update(h.input('hostname'), 'local.invalid')
  await h.update(h.input('username'), 'demo')
  await h.save('本地')
  assert.equal(h.saved.length, 1)
})

test('website auth loss returns an account password page to public configuration', async t => {
  const h = await mount(t, { authMode: 'account', initial: '/desktop/session', attempt: { attemptId: 'pending', state: 'awaiting-password', target } })
  for (const notify of h.tokenCleared) notify()
  await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(Boolean(h.input('current-password')), false)
})

test('saved raw local target is normalized only for login and still resolves the configured display name', async t => {
  const h = await mount(t)
  h.store.profiles = [{ ...localProfile, host: 'EXAMPLE.invalid', port: '22', username: ' demo ', label: '自定义连接' }]
  await turn()
  await h.button('去登录 自定义连接').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  assert.equal(h.nodes().some(node => node.tag === 'h1' && text(node) === '自定义连接'), true)
  await h.update(h.input('current-password'), 'secret')
  await h.submit()
  assert.equal(h.started[0].host, 'example.invalid')
  assert.equal(h.started[0].username, 'demo')
  assert.equal(h.started[0].port, 22)
})

test('identity replacement resets the old editor and an old cloud response cannot close the new identity draft', async t => {
  const h = await mount(t, { authMode: 'account' })
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'old.invalid')
  await h.update(h.input('username'), 'old')
  let finish
  h.store.saveConnectionProfile = () => new Promise(resolve => { finish = () => resolve({ id: 'old-cloud' }) })
  const saving = h.save('云端'); await turn()
  h.store.configurationIdentity = 'another-account'
  await turn()
  assert.equal(Boolean(h.name()), false)
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.name(), '新账号草稿')
  assert.equal(h.button('云端').props.disabled, false)
  finish(); await saving
  assert.equal(h.name().value, '新账号草稿')
  assert.equal(h.input('hostname').value, '')
})

test('account explicitly chooses cloud; cloud editing defaults to updating the same cloud entrance', async t => {
  const h = await mount(t, { authMode: 'account' })
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.name(), '云端示例')
  await h.update(h.input('hostname'), 'cloud.example.invalid')
  await h.update(h.input('username'), 'once')
  assert.equal(h.button('云端').props.disabled, false)
  await h.save('云端')
  assert.equal(h.saved.length, 1)
  assert.equal(h.saved[0].destination, 'account')
  assert.equal(h.saved[0].rememberHostKey, true)
  const saved = h.store.profiles.find(p => p.label === '云端示例')
  await h.button('编辑 云端示例').props.onClick(); await turn()
  assert.equal(h.button('云端').props.type, 'submit')
  assert.equal(h.button('本地').props.type, 'button')
  assert.match(h.button('云端').props.class, /primary/)
  await h.update(h.name(), '云端更新')
  await h.submit()
  assert.equal(h.saved[1].profileId, saved.id)
  assert.equal(h.saved[1].destination, 'account')
  assert.equal(h.store.profiles.length, 3)
  assert.equal(h.started.length, 0)
})

for (const [label, destination, source] of [['远程主机', '本地', 'local'], ['家里的 Ubuntu', '云端', 'account']]) test(`editing ${label} can save a separate ${destination} copy without overwriting its original`, async t => {
  const h = await mount(t, { authMode: 'account' })
  const original = { ...h.store.profiles.find(p => p.label === label) }
  await h.button(`编辑 ${label}`).props.onClick(); await turn()
  await h.update(h.input('hostname'), 'edited.example.invalid')
  await h.update(h.input('username'), 'other')
  await h.update(h.name(), '另存示例')
  await h.update(h.checkbox(), false)
  await h.save(destination)
  assert.deepEqual({ ...h.store.profiles.find(p => p.id === original.id) }, original)
  const saved = h.store.profiles.find(p => p.label === '另存示例')
  assert.equal(saved.source, source)
  assert.notEqual(saved.id, original.id)
  assert.equal(saved.rememberHostKey, false)
  assert.equal(globalThis.document.activeElement.dataset.loginId, saved.id)
  assert.equal(h.started.length, 0)
})

test('cloud save failure retains the complete draft and never falls back to a local save or SSH', async t => {
  const h = await mount(t, { authMode: 'account' })
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.name(), '失败重试')
  await h.update(h.input('hostname'), 'retry.example.invalid')
  await h.update(h.input('username'), 'once')
  await h.update(h.checkbox(), false)
  const save = h.store.saveConnectionProfile
  h.store.saveConnectionProfile = async payload => { assert.equal(payload.destination, 'account'); throw new Error('cloud unavailable') }
  await h.save('云端')
  assert.equal(h.nodes().some(node => node.props?.role === 'alert' && text(node).includes('cloud unavailable')), true)
  assert.equal(h.name().value, '失败重试')
  assert.equal(h.input('hostname').value, 'retry.example.invalid')
  assert.equal(h.checkbox().checked, false)
  assert.equal(h.saved.length, 0)
  h.store.saveConnectionProfile = save
  await h.save('云端')
  assert.equal(h.saved.length, 1)
  assert.equal(h.saved[0].destination, 'account')
  assert.equal(h.started.length, 0)
})

test('save snapshots the clicked destination and inputs before waiting; save result is not hidden by search', async t => {
  const h = await mount(t, { authMode: 'account' })
  await h.update(h.nodes().find(node => node.props?.type === 'search'), 'unmatched')
  await h.button('添加连接').props.onClick(); await turn()
  await h.update(h.name(), '快照示例')
  await h.update(h.input('hostname'), 'snapshot.example.invalid')
  await h.update(h.input('username'), 'once')
  await h.update(h.checkbox(), false)
  let finish
  const save = h.store.saveConnectionProfile
  h.store.saveConnectionProfile = payload => new Promise(resolve => { finish = async () => resolve(await save(payload)) })
  const saving = h.save('云端'); await turn()
  await h.update(h.input('hostname'), 'later.example.invalid')
  await h.update(h.checkbox(), true)
  await finish(); await saving
  assert.equal(h.saved[0].host, 'snapshot.example.invalid')
  assert.equal(h.saved[0].rememberHostKey, false)
  assert.equal(h.saved[0].destination, 'account')
  assert.equal(Boolean(h.button('去登录 快照示例')), true)
  assert.equal(h.started.length, 0)
})

test('first server verification opens confirmation modal on login page and continues authentication upon trust', async t => {
  const h = await mount(t)
  let confirmModal
  h.onConfirm = () => new Promise(resolve => { confirmModal = resolve })
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  assert.equal(Boolean(h.input('current-password')), true)
  assert.equal(Boolean(h.input('hostname')), true)
  assert.equal(h.nodes().some(node => node.tag === 'summary'), false)
  await h.update(h.input('current-password'), 'one-use-secret')
  const auth = h.submit(); await turn()
  assert.equal(h.started.length, 1)
  assert.equal(h.store.activeAttempt.attemptId, 'attempt')
  assert.equal(h.confirmations.length, 1)
  assert.equal(h.confirmations[0].title, '确认服务器身份')
  assert.match(h.confirmations[0].message, /ubuntu@192\.168\.68\.164:2222/)
  assert.match(h.confirmations[0].message, /ssh-ed25519/)
  assert.match(h.confirmations[0].message, /SHA256:example/)
  assert.equal(h.confirmations[0].options.confirmButtonText, '信任并继续登录')
  assert.equal(h.submitted.length, 0)
  confirmModal(); await auth; await turn()
  assert.deepEqual(h.decisions, [true])
  assert.deepEqual(h.submitted, ['one-use-secret'])
  assert.equal(h.aborted, 0)
  assert.equal(h.shutdowns, 0)
  assert.equal(h.input('current-password').value, '')
  assert.equal(h.saved.length, 0)
})

test('known server authenticates directly; returning cancels pending authentication and keeps workspace cached', async t => {
  const h = await mount(t)
  let finishAuth
  h.store.beginConnectionAttempt = async value => { h.started.push(value); h.store.activeAttempt = { attemptId: 'known', target: value, state: 'awaiting-password' }; return h.store.activeAttempt }
  h.store.submitAttemptPassword = value => { h.submitted.push(value); h.store.activeAttempt.state = 'authenticating'; return new Promise(resolve => { finishAuth = resolve }) }
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  await h.update(h.input('current-password'), 'must-clear-on-leave')
  const auth = h.submit(); await turn()
  await h.button('取消并返回配置').props.onClick(); await turn()
  finishAuth?.(); await auth
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(h.aborted, 1)
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.sessionMounts, 1)
  assert.equal(h.sessionUnmounts, 0)
  assert.equal(h.input('current-password').value, '')
  assert.equal(h.shutdowns, 0)
})

test('direct or refreshed session address without a valid target returns to configuration', async t => {
  const h = await mount(t, { initial: '/desktop/session' })
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(h.started.length, 0)
  assert.equal(Boolean(h.input('current-password')), false)
})

test('rejected server identity in confirmation modal cancels attempt and clears password without authenticating', async t => {
  const h = await mount(t)
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  await h.update(h.input('current-password'), 'secret-not-sent')
  h.rejectConfirmation = true
  await h.submit()
  assert.equal(h.confirmations.length, 1)
  assert.deepEqual(h.decisions, [false])
  assert.equal(h.aborted, 1)
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  assert.equal(h.submitted.length, 0)
  assert.equal(h.input('current-password').value, '')
})

test('route exit waits for in-flight creation, cancels the attempt, then destroys the shared desktop', async t => {
  const h = await mount(t)
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  await h.update(h.input('current-password'), 'secret')
  let finish
  let pending
  h.store.beginConnectionAttempt = () => {
    pending = new Promise(resolve => { finish = () => { h.store.activeAttempt = { attemptId: 'late', state: 'awaiting-password', target }; resolve(h.store.activeAttempt) } })
    return pending
  }
  const origCancel = h.store.cancelPendingConnectionAttempt
  h.store.cancelPendingConnectionAttempt = async () => { await pending; await origCancel() }
  const starting = h.submit(); await turn()
  const leaving = h.router.push('/')
  await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  finish(); await starting; await leaving; await turn()
  assert.equal(h.router.currentRoute.value.name, 'entrance')
  assert.equal(h.aborted, 1)
  assert.equal(h.shutdowns, 1)
})

test('cancelling during initialization never starts a late SSH attempt', async t => {
  const h = await mount(t)
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  await h.update(h.input('current-password'), 'secret')
  let finish
  let cancelled = false
  h.store.ensureConnectionManagerInitialized = () => new Promise(resolve => { finish = resolve })
  h.store.startLoginAttempt = async value => {
    await h.store.ensureConnectionManagerInitialized()
    if (cancelled) return null
    return h.store.beginConnectionAttempt(value)
  }
  const origCancel = h.store.cancelPendingConnectionAttempt
  h.store.cancelPendingConnectionAttempt = async () => { cancelled = true; await origCancel() }
  const starting = h.submit(); await turn()
  const leaving = h.router.push('/')
  await turn()
  finish(); await starting; await leaving; await turn()
  assert.equal(h.started.length, 0)
  assert.equal(h.router.currentRoute.value.name, 'entrance')
})

test('cancel records intent before waiting for a ready response and returns to the configuration page', async t => {
  const h = await mount(t)
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  await h.update(h.input('current-password'), 'secret')
  let finish
  let pending
  h.store.beginConnectionAttempt = value => {
    h.store.activeAttempt = { attemptId: 'late', state: 'connecting', target: value }
    pending = new Promise(resolve => { finish = () => { h.store.activeAttempt.state = 'connected'; resolve(h.store.activeAttempt) } })
    return pending
  }
  let cancellationStarted = false
  h.store.cancelPendingConnectionAttempt = async () => {
    if (h.store.activeAttempt?.state === 'cancelled') return
    cancellationStarted = true
    await pending
    h.aborted++; h.store.activeAttempt.state = 'cancelled'
  }
  const starting = h.submit(); await turn()
  const cancelling = h.button('取消并返回配置').props.onClick(); await turn()
  assert.equal(cancellationStarted, true)
  finish(); await starting; await cancelling; await turn()
  assert.equal(h.aborted, 1)
  assert.equal(h.router.currentRoute.value.name, 'desktop')
})

test('blocked session navigation shows error and allows retry without starting an attempt prematurely', async t => {
  const h = await mount(t)
  let blocked = true
  h.router.beforeEach(to => to.name === 'desktop-session' && blocked ? false : true)
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(h.nodes().some(node => node.props?.role === 'alert' && text(node).includes('未能进入桌面')), true)
  assert.equal(h.started.length, 0)
  blocked = false
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  assert.equal(h.started.length, 0)
})

test('failed cancellation blocks navigation, keeps errors visible and allows retry', async t => {
  const h = await mount(t, { initial: '/desktop/session', attempt: { attemptId: 'a', state: 'awaiting-password', target } })
  h.store.cancelPendingConnectionAttempt = async () => { throw new Error('network unavailable') }
  await h.button('返回配置').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  assert.equal(h.nodes().some(node => node.props?.role === 'alert' && text(node).includes('network unavailable')), true)
  h.store.cancelPendingConnectionAttempt = async () => { h.aborted++; h.store.activeAttempt.state = 'cancelled' }
  await h.button('返回配置').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(h.aborted, 1)
})

test('authentication failure/expiry clears password and login page retains identity reset details', async t => {
  const h = await mount(t)
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  h.store.beginConnectionAttempt = async value => { h.started.push(value); h.store.activeAttempt = { attemptId: 'a', target: value, state: 'awaiting-password' }; return h.store.activeAttempt }
  let finishAuth
  h.store.submitAttemptPassword = value => { h.submitted.push(value); h.store.activeAttempt.state = 'authenticating'; return new Promise(resolve => { finishAuth = resolve }) }
  await h.update(h.input('current-password'), 'must-not-retain')
  const auth = h.submit(); await turn()
  h.store.activeAttempt = { ...h.store.activeAttempt, state: 'failed', error: { message: '认证失败' } }
  finishAuth(); await auth; await turn()
  assert.equal(h.input('current-password').value, '')
  assert.equal(h.nodes().some(node => node.props?.role === 'alert' && text(node).includes('认证失败')), true)
  h.store.activeAttempt = { ...h.store.activeAttempt, state: 'awaiting-password', error: null }; await turn()
  assert.equal(h.input('current-password').value, '')
  h.store.activeAttempt.state = 'expired'; await turn()
  assert.equal(h.input('current-password').value, '')
  h.store.hostKeys = [{ id: 'trust-one', ...target, algorithm: 'ssh-ed25519', fingerprint: 'SHA256:old' }]; await turn()
  assert.equal(Boolean(h.button('清除旧记录并重新核验')), false)
  h.store.activeAttempt = { ...h.store.activeAttempt, state: 'failed', error: { code: 'HOST_KEY_CHANGED', message: '身份变化' }, hostKey: { fingerprint: 'SHA256:new', knownFingerprint: 'SHA256:old' } }; await turn()
  h.rejectConfirmation = true
  await h.button('清除旧记录并重新核验').props.onClick(); await turn()
  assert.equal(h.forgotten.length, 0)
  h.rejectConfirmation = false
  await h.button('清除旧记录并重新核验').props.onClick(); await turn()
  assert.deepEqual(h.forgotten, ['trust-one'])
  assert.equal(h.started.length, 1)
  assert.equal(h.resetTarget.host, target.host)
})

test('established session survives internal configuration navigation but external leave respects dirty guards', async t => {
  const h = await mount(t)
  h.store.isConnected = true
  await h.router.push({ name: 'desktop-session' }); await turn()
  await h.router.push({ name: 'desktop' }); await turn()
  assert.equal(h.store.isConnected, true)
  assert.equal(h.aborted, 0)
  assert.equal(h.shutdowns, 0)
  h.allowLeave = false
  await h.router.push('/'); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(h.shutdowns, 0)
  h.allowLeave = true
  await h.router.push('/'); await turn()
  assert.equal(h.shutdowns, 1)
})

test('cached configuration keeps an unsaved non-secret edit across workspace navigation and blocked exit', async t => {
  const h = await mount(t)
  await h.button('编辑 家里的 Ubuntu').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'draft.example.invalid')
  h.store.isConnected = true
  await h.router.push({ name: 'desktop-session' }); await turn()
  await h.router.push({ name: 'desktop' }); await turn()
  assert.equal(h.input('hostname').value, 'draft.example.invalid')
  h.allowLeave = false
  await h.router.push('/'); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(h.input('hostname').value, 'draft.example.invalid')
  assert.equal(h.saved.length, 0)
})

test('cards add within the list, edit in place, keep false/drafts visible through search and restore on cancel', async t => {
  const h = await mount(t)
  assert.equal(h.card().length, 2)
  assert.equal(h.card().some(card => walk(card).some(node => node.tag === 'details')), false)
  await h.button('添加连接').props.onClick(); await turn()
  assert.equal(h.card().length, 3)
  assert.equal(walk(h.card()[0]).some(node => node.tag === 'form'), true)
  assert.equal(Boolean(h.button('本地').props.disabled), false)
  await h.button('取消').props.onClick(); await turn()
  await h.button('编辑 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.card().length, 2)
  assert.equal(walk(h.card()[0]).some(node => node.tag === 'form'), true)
  assert.equal(h.checkbox().checked, false)
  await h.update(h.input('hostname'), 'draft.invalid')
  await h.update(h.nodes().find(node => node.props?.type === 'search'), 'no-match')
  assert.equal(h.card().length, 1)
  assert.equal(h.input('hostname').value, 'draft.invalid')
  await h.button('取消').props.onClick(); await turn()
  await h.update(h.nodes().find(node => node.props?.type === 'search'), '')
  assert.equal(h.nodes().some(node => node.tag === 'dd' && text(node) === `${target.host}:${target.port}`), true)
  assert.equal(h.saved.length, 0)
})

test('chat fits the visual viewport without overriding zoom or other tabs', async t => {
  const h = await mount(t, { framework: true, initial: '/main/entrance' })
  h.nav.name2Nav.chat = { name: 'chat', label: '聊天', secondConfirmation: false }
  const viewport = Object.assign(new EventTarget(), { height: 660, pageTop: 0, scale: 1 })
  window.visualViewport = viewport
  await h.compact(true)
  await h.router.push({ name: 'chat' }); await turn()
  const layer = () => h.nodes().find(node => node.props?.id === 'layer').props.style
  assert.equal(layer().height, '660px')
  viewport.height = 340
  viewport.dispatchEvent(new Event('resize')); await turn()
  assert.equal(layer().height, '340px')
  viewport.pageTop = 30
  viewport.dispatchEvent(new Event('scroll')); await turn()
  assert.equal(layer().top, '30px')
  viewport.scale = 2
  viewport.dispatchEvent(new Event('resize')); await turn()
  assert.equal(layer()?.height, undefined)
  viewport.scale = 1
  viewport.dispatchEvent(new Event('resize')); await turn()
  assert.equal(layer().height, '340px')
  await h.router.push({ name: 'entrance' }); await turn()
  viewport.dispatchEvent(new Event('resize')); await turn()
  assert.equal(layer()?.height, undefined)
})

test('home and services restore independent scroll positions until the internal tab closes', async t => {
  const h = await mount(t, { framework: true, initial: '/main/entrance' })
  await h.compact(true)
  const content = () => h.nodes().find(node => node.props?.class === 'fill-content')
  content().scrollTop = 512
  await h.router.push({ name: 'services' }); await turn()
  assert.equal(content().scrollTop, 0)
  content().scrollTop = 128
  await h.router.push({ name: 'entrance' }); await turn()
  assert.equal(content().scrollTop, 512)
  await h.compact(false)
  await h.router.push({ name: 'services' }); await turn()
  assert.equal(content().scrollTop, 128)
  h.button('关闭个人服务').props.onClick({ stopPropagation() {} }); await turn()
  assert.equal(h.router.currentRoute.value.name, 'entrance')
  assert.equal(content().scrollTop, 512)
  await h.router.push({ name: 'services' }); await turn()
  assert.equal(content().scrollTop, 0)
})

test('compact internal tabs share order, close guards and cached drafts across breakpoints', async t => {
  const h = await mount(t, { framework: true })
  await h.button('编辑 家里的 Ubuntu').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'draft.invalid')
  await h.router.push({ name: 'services' }); await turn()
  await h.compact(true)
  h.button('站内页签 3').props.onClick(); await turn()
  assert.equal(Boolean(h.button('关闭首页')), false)
  h.button('调整顺序').props.onClick(); await turn()
  h.button('上移个人服务').props.onClick(); await turn()
  assert.equal(h.button('上移个人服务').props.disabled, true)
  assert.equal(h.router.currentRoute.value.name, 'services')
  h.button('完成排序').props.onClick(); await turn()
  h.button('切换到SSH 桌面').props.onClick(); await turn()
  assert.equal(h.input('hostname').value, 'draft.invalid')
  h.button('站内页签 3').props.onClick(); await turn()
  h.allowLeave = false
  h.close(); await turn()
  assert.equal(h.shutdowns, 0)
  await h.compact(false)
  assert.deepEqual(h.nodes().filter(node => node.props?.class === 'tab-select-btn').map(text), ['个人服务', 'SSH 桌面'])
  assert.equal(h.input('hostname').value, 'draft.invalid')
})

test('actual framework keeps a single desktop tab/cache across site tabs, login mode and return, with hidden search inert', async t => {
  const h = await mount(t, { framework: true })
  assert.equal(Boolean(h.button('关闭SSH 桌面')), true)
  const header = () => h.nodes().find(node => node.props?.class === 'site-header')
  assert.notEqual(header().style.display, 'none')
  await h.button('编辑 家里的 Ubuntu').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'cached-draft.invalid')
  await h.router.push({ name: 'services' }); await turn()
  await h.router.push({ name: 'desktop' }); await turn()
  assert.equal(h.input('hostname').value, 'cached-draft.invalid')
  assert.equal(h.shutdowns, 0)
  await h.button('取消').props.onClick(); await turn()
  await h.router.push({ name: 'desktop' }); await turn()
  assert.equal(h.nodes().filter(node => node.props?.['aria-label'] === '关闭SSH 桌面').length, 1)
  h.store.beginConnectionAttempt = async value => { h.started.push(value); h.store.activeAttempt = { attemptId: 'same', state: 'awaiting-password', target: value }; return h.store.activeAttempt }
  await h.button('去登录 家里的 Ubuntu').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop-session')
  assert.equal(header().style.display, 'none')
  assert.equal(header().props.inert, true)
  assert.equal(h.nodes().find(node => node.props?.id === 'main-navigation').style.display, 'none')
  assert.equal(h.nodes().find(node => node.props?.class === 'tab-button-list-wrapper').style.display, 'none')
  const password = h.input('current-password')
  password.focus()
  const shortcut = new Event('keydown', { cancelable: true })
  Object.assign(shortcut, { ctrlKey: true, key: 'k' })
  window.dispatchEvent(shortcut)
  assert.equal(shortcut.defaultPrevented, false)
  assert.equal(document.activeElement === password, true)
  await h.button('返回配置').props.onClick(); await turn()
  assert.notEqual(header().style.display, 'none')
  assert.equal(header().props.inert, false)
  assert.equal(Boolean(h.button('关闭个人服务')), true)
  assert.equal(h.sessionMounts, 1)
  assert.equal(h.sessionUnmounts, 0)
})

for (const background of [false, true]) test(`actual ${background ? 'background' : 'active'} desktop tab retains cache on cancelled/failed close and evicts only after successful release`, async t => {
  const h = await mount(t, { framework: true })
  await h.button('编辑 家里的 Ubuntu').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'retained.invalid')
  if (background) { await h.router.push({ name: 'entrance' }); await turn() }
  h.allowLeave = false
  h.close(); await turn()
  assert.equal(Boolean(h.button('关闭SSH 桌面')), true)
  assert.equal(h.shutdowns, 0)
  h.allowLeave = true
  h.store.shutdownDesktopInstance = async () => { throw new Error('release unavailable') }
  h.close(); await turn()
  assert.equal(Boolean(h.button('关闭SSH 桌面')), true)
  assert.equal(h.nodes().some(node => node.props?.role === 'alert' && text(node).includes('release unavailable')), true)
  await h.router.push({ name: 'desktop' }); await turn()
  assert.equal(h.input('hostname').value, 'retained.invalid')
  h.store.shutdownDesktopInstance = async () => { h.shutdowns++ }
  h.close(); await turn()
  assert.equal(Boolean(h.button('关闭SSH 桌面')), false)
  assert.equal(h.shutdowns, 1)
  await h.router.push({ name: 'desktop' }); await turn()
  assert.equal(Boolean(h.input('hostname')), false)
})

test('tab close waits for cancellation, blocks reentry and preserves content after a failed destination navigation', async t => {
  const h = await mount(t, { framework: true })
  let finish
  h.store.cancelPendingConnectionAttempt = () => new Promise(resolve => { finish = resolve })
  let blockDestination = true
  h.router.beforeEach(to => to.name === 'entrance' && blockDestination ? false : undefined)
  h.close(); await turn()
  assert.equal(Boolean(h.button('关闭SSH 桌面')), true)
  assert.equal(h.button('关闭SSH 桌面').props.disabled, true)
  assert.equal(h.shutdowns, 0)
  h.store.cancelPendingConnectionAttempt = async () => {}
  finish(); await turn()
  assert.equal(Boolean(h.button('关闭SSH 桌面')), true)
  assert.equal(h.shutdowns, 0)
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  h.store.cancelPendingConnectionAttempt = async () => {}
  blockDestination = false
  h.close(); await turn()
  assert.equal(Boolean(h.button('关闭SSH 桌面')), false)
})

test('background tab cannot be reentered while its release is pending', async t => {
  const h = await mount(t, { framework: true })
  await h.router.push({ name: 'entrance' }); await turn()
  let finish
  h.store.shutdownDesktopInstance = () => new Promise(resolve => { finish = () => { h.shutdowns++; resolve() } })
  h.close(); await turn()
  await h.router.push({ name: 'desktop' }); await turn()
  assert.equal(h.router.currentRoute.value.name, 'entrance')
  assert.equal(Boolean(h.button('关闭SSH 桌面')), true)
  finish(); await turn()
  assert.equal(Boolean(h.button('关闭SSH 桌面')), false)
  assert.equal(h.shutdowns, 1)
})

for (const background of [false, true]) test(`external navigation retains the ${background ? 'cached' : 'active'} desktop when a later resolve guard rejects it`, async t => {
  const h = await mount(t, { framework: true })
  await h.button('编辑 家里的 Ubuntu').props.onClick(); await turn()
  await h.update(h.input('hostname'), 'external-draft.invalid')
  if (background) { await h.router.push({ name: 'entrance' }); await turn() }
  const reject = h.router.beforeResolve(to => to.name === 'login' ? false : undefined)
  await h.router.push({ name: 'login' }); await turn()
  assert.equal(h.router.currentRoute.value.name, background ? 'entrance' : 'desktop')
  assert.equal(h.shutdowns, 0)
  assert.equal(Boolean(h.button('关闭SSH 桌面')), true)
  await h.router.push({ name: 'desktop' }); await turn()
  assert.equal(h.input('hostname').value, 'external-draft.invalid')
  reject()
  await h.router.push({ name: 'login' }); await turn()
  assert.equal(h.shutdowns, 1)
})

test('direct session address uses the site framework and personal-services tab stays open on logout', async t => {
  const h = await mount(t, { framework: true, initial: '/desktop/session', websiteLoggedIn: true })
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(Boolean(h.button('关闭SSH 桌面')), true)
  await h.router.push({ name: 'services' }); await turn()
  await h.router.push({ name: 'desktop' }); await turn()
  h.user.isLoggedIn = false; await turn()
  assert.equal(Boolean(h.button('关闭个人服务')), true)
  h.allowLeave = false
  await h.router.push('/login'); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop')
})

test('new connection surfaces compile with shared themes, responsive controls and no connection dialog/tabs', () => {
  for (const file of ['pages/desktop/connections.vue', 'pages/desktop/layout.vue', 'features/desktop/shell/DesktopConnectionPanel.vue']) {
    const { descriptor } = parse(fs.readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8'))
    for (const style of descriptor.styles) {
      assert.deepEqual(compileStyle({ source: style.content, filename: file, id: 'data-v-test', scoped: true }).errors, [])
      assert.doesNotMatch(style.content, /#[\da-f]{3,8}\b|rgba?\(/i)
    }
    assert.doesNotMatch(descriptor.template.content, /ElDialog|ElTabs|ElTabPane|connection-steps|ssh-connection-modal/)
  }
  const router = fs.readFileSync(new URL('../../src/router/main/index.ts', import.meta.url), 'utf8')
  assert.match(router, /name: 'desktop'.*connections\.vue/)
  assert.match(router, /name: 'desktop-session'.*desktop\/index\.vue/)
  const styles = fs.readFileSync(new URL('../../src/assets/base.css', import.meta.url), 'utf8')
  for (const selector of [':root', ':root.dark']) {
    const body = styles.slice(styles.indexOf(`${selector} {`)).split('}')[0]
    assert.match(body, /--color-state-danger-fg:\s*#[\da-f]{6}/)
    assert.match(body, /--color-state-danger-bg:\s*#[\da-f]{6}/)
  }
})

test('local-direct UI toggle, address draft, key clearing, LAN confirmation and target mismatch error stay on configuration page', async t => {
  const h = await mount(t)
  const toggle = h.nodes().find(node => node.tag === 'input' && node.props.id === 'desktop-direct-toggle')
  assert.equal(Boolean(toggle), true)
  assert.equal(toggle.props.checked, false)

  // Toggle local-direct on
  toggle.props.onChange({ target: { checked: true } })
  await turn()
  assert.equal(h.store.connectionMethod, 'local-direct')

  const addrInput = () => h.nodes().find(node => node.tag === 'input' && node.props.id === 'direct-service-address')
  const keyInput = () => h.nodes().find(node => node.tag === 'input' && node.props.id === 'direct-access-key')
  const directForm = () => h.nodes().find(node => node.tag === 'form' && node.props.class === 'direct-admission-form')

  // Empty key validation on submit
  await directForm().props.onSubmit({ preventDefault() {} }); await turn()
  assert.equal(h.directConnects || 0, 0)
  assert.equal(h.nodes().some(node => text(node).includes('请填写本机生成的映射访问密钥')), true)

  // Valid loopback admission clears keyInput immediately and shows summary
  await h.update(addrInput(), 'http://127.0.0.1:17865')
  await h.update(keyInput(), 'loopback-secret-key')
  await directForm().props.onSubmit({ preventDefault() {} }); await turn()
  assert.equal(h.directConnects, 1)
  assert.equal(h.lastDirectConnect.origin, 'http://127.0.0.1:17865')
  assert.equal(h.lastDirectConnect.key, 'loopback-secret-key')
  assert.equal(keyInput().value, '')
  assert.equal(h.nodes().some(node => text(node).includes('已准入映射：家里映射')), true)

  // Modifying draft address without submitting shows unapplied hint while keeping active origin
  await h.update(addrInput(), 'http://192.168.1.50:17865')
  assert.equal(h.nodes().some(node => text(node).includes('地址已修改，尚未应用')), true)
  assert.equal(h.nodes().some(node => text(node).includes('局域网 HTTP 未加密')), true)

  // LAN address requires confirmation; if address mutates during confirmation modal, connection is aborted
  let resolveModal
  h.onConfirm = () => new Promise(resolve => { resolveModal = resolve })
  await h.update(keyInput(), 'lan-key-1')
  const submittingLan = directForm().props.onSubmit({ preventDefault() {} })
  await turn()
  assert.equal(keyInput().value, '')
  await h.update(addrInput(), 'http://192.168.1.51:17865')
  resolveModal()
  await submittingLan; await turn()
  assert.equal(h.directConnects, 1)
  assert.equal(h.nodes().some(node => text(node).includes('确认期间服务地址或身份已变化')), true)

  // Target mismatch on card login shows error and does not navigate to /desktop/session
  h.store.selectLoginProfile = () => { throw new Error('入口与映射固定目标 192.168.1.20:22 不匹配') }
  await h.button('去登录 远程主机').props.onClick(); await turn()
  assert.equal(h.router.currentRoute.value.name, 'desktop')
  assert.equal(h.nodes().some(node => text(node).includes('不匹配')), true)
})
