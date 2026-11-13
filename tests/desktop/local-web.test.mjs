import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'
import { setImmediate as turn } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'

const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === '@/features/desktop/entry') return nextResolve(new URL('../../src/desktop-local/entry.ts', import.meta.url).href, context)
  if (specifier.startsWith('@/')) return nextResolve(new URL(`../../src/${specifier.slice(2)}.ts`, import.meta.url).href, context)
  return nextResolve(specifier, context)
} })
const { createLocalWebSession, localWebSession } = await import('../../src/desktop-local/session.ts')
const { localWebHttp, requestLocalWeb } = await import('../../src/api/localWeb.ts')
const api = await import('../../src/api/desktop.ts')
const { useDesktopStore } = await import('../../src/stores/desktop.ts')
const { sharedDesktopRuntime } = await import('../../src/features/desktop/runtime/DesktopRuntime.ts')
const profiles = await import('../../src/features/desktop/shell/localProfiles.ts')
hooks.deregister()

const deferred = () => Promise.withResolvers()
const json = (data, status = 200) => Response.json({ status: true, msg: 'ok', data }, { status })
const denied = (status = 401) => Response.json({ status: false, msg: '会话已失效', data: { code: 'LOCAL_WEB_SESSION_EXPIRED' } }, { status })
function fixture(t, { singleton = false } = {}) {
  const previousFetch = globalThis.fetch
  const calls = []
  const session = singleton ? localWebSession : createLocalWebSession()
  let account = 'A'
  let bootId = 'boot-1'
  let csrf = 'a'.repeat(43)
  let intercept = () => undefined
  const login = () => ({ user: { id: account, username: `user-${account}`, isAdmin: true, enabled: true }, csrfToken: csrf, expiresAt: Date.now() + 3600000 })
  const page = (id = account) => ({ sessionId: `page-${id}`, token: id.toLowerCase().repeat(43), ownerScope: `local-web:${id}`, expiresAt: Date.now() + 600000 })
  globalThis.fetch = async (url, options) => {
    const call = { url: String(url), ...options, headers: new Headers(options.headers), body: typeof options.body === 'string' ? JSON.parse(options.body) : options.body }
    calls.push(call)
    const override = intercept(call)
    if (override !== undefined) return override
    if (call.url.endsWith('/info')) return json({ state: 'ready', mode: 'web', instanceId: 'instance', bootId, desktopProtocolVersion: 1, localWebProtocolVersion: 1, bootstrapRequired: false, insecureHttp: true })
    if (call.url.endsWith('/session') || call.url.endsWith('/login')) return json(login())
    if (call.url.endsWith('/sessions')) return json(page(), 201)
    if (call.url.endsWith('/renew')) return json({ sessionId: `page-${account}`, expiresAt: Date.now() + 600000 })
    return json({ items: [] })
  }
  t.after(async () => {
    sharedDesktopRuntime.dispose()
    session.invalidate('test cleanup')
    api.clearDesktopIdentity()
    globalThis.fetch = previousFetch
  })
  return { session, calls, page, login,
    setIntercept: handler => { intercept = handler },
    switchAccount: id => { account = id; csrf = id.toLowerCase().repeat(43) },
    setBoot: value => { bootId = value }
  }
}

test('local web HTTP: control requests use CSRF, no website credentials, merging, cache or redirects', async t => {
  const { calls } = fixture(t)
  await requestLocalWeb('/accounts', { method: 'POST', csrf: 'csrf-only', body: { username: 'user' } })
  const call = calls[0]
  assert.equal(call.url, '/api/local-web/v1/accounts')
  assert.equal(call.headers.get('x-chery-web-csrf'), 'csrf-only')
  assert.equal(call.headers.has('authorization'), false)
  assert.equal(call.credentials, 'same-origin')
  assert.equal(call.redirect, 'error')
  assert.equal(call.cache, 'no-store')
  await Promise.all([requestLocalWeb('/info'), requestLocalWeb('/info')])
  assert.equal(calls.filter(call => call.url.endsWith('/info')).length, 2)
})

test('local web HTTP: preserves errors and binary data; rejects foreign and normalized traversal paths before fetch', async t => {
  const f = fixture(t)
  f.setIntercept(call => call.url.endsWith('/accounts') ? denied(403) : undefined)
  await assert.rejects(requestLocalWeb('/accounts'), { status: 403, code: 'LOCAL_WEB_SESSION_EXPIRED' })
  const options = { method: 'GET', headers: {}, responseKind: 'json' }
  const before = f.calls.length
  for (const path of ['https://foreign.invalid/desktop/x', '/users', '/desktop/../users', '/desktop/%2e%2e/users', '/desktop/%2f..%2fusers', '/desktop/..\\users']) {
    await assert.rejects(localWebHttp(path, options), /无效/)
  }
  assert.equal(f.calls.length, before)
  f.setIntercept(() => new Response(new Uint8Array([0, 255, 7]), { headers: { etag: 'test' } }))
  const result = await localWebHttp('/desktop/files/preview?path=%2Fhome%2Fu', { ...options, responseKind: 'binary' })
  assert.deepEqual([...new Uint8Array(await result.body.arrayBuffer())], [0, 255, 7])
  assert.equal(result.headers.get('etag'), 'test')
})

test('local web session: profile and desktop share one single-flight page; desktop release never spends another slot', async t => {
  const f = fixture(t)
  await f.session.check()
  const response = deferred()
  f.setIntercept(call => call.url.endsWith('/sessions') ? response.promise : undefined)
  const transport = f.session.transport()
  const requests = [transport.prepare(), transport.request('/profiles', { method: 'GET', headers: { Authorization: 'do-not-borrow' }, responseKind: 'json' }), transport.prepare()]
  await turn()
  assert.equal(f.calls.filter(call => call.url.endsWith('/sessions')).length, 1)
  response.resolve(json(f.page(), 201))
  await Promise.all(requests)
  await transport.release()
  await transport.prepare()
  assert.equal(f.calls.filter(call => call.url.endsWith('/sessions')).length, 1)
  assert.equal(f.calls.find(call => call.url.endsWith('/profiles')).headers.get('authorization'), `LocalWeb ${'a'.repeat(43)}`)
  assert.equal(f.calls.some(call => call.method === 'DELETE'), false)
})

test('local web session: page creation retries the same requestId after a lost reply, without recreating an expired page', async t => {
  const f = fixture(t)
  await f.session.check()
  let count = 0
  f.setIntercept(call => call.url.endsWith('/sessions') && ++count === 1 ? Promise.reject(new Error('network')) : undefined)
  const transport = f.session.transport()
  await assert.rejects(transport.prepare(), /network/)
  await transport.prepare()
  const creates = f.calls.filter(call => call.url.endsWith('/sessions'))
  assert.equal(creates.length, 2)
  assert.deepEqual(creates[0].body, creates[1].body)
  assert.equal(creates[0].headers.get('x-chery-web-csrf'), 'a'.repeat(43))
  f.setIntercept(call => call.url.endsWith('/renew') ? denied(410) : undefined)
  await assert.rejects(transport.renewSession(), { status: 410 })
  await assert.rejects(transport.prepare(), { status: 401 })
  assert.equal(f.session.login.value, null)
  assert.equal(f.calls.filter(call => call.url.endsWith('/sessions')).length, 2)
})

test('local web session: renew is single-flight and does not renew or expose an old parent after account switch', async t => {
  const f = fixture(t)
  await f.session.check()
  const old = f.session.transport()
  await old.prepare()
  const renew = deferred()
  f.setIntercept(call => call.url.endsWith('/renew') ? renew.promise : undefined)
  const a = old.renewSession(), b = old.renewSession()
  const settled = Promise.allSettled([a, b])
  await turn()
  assert.equal(f.calls.filter(call => call.url.endsWith('/renew')).length, 1)
  f.switchAccount('B')
  await f.session.check()
  renew.resolve(json({ sessionId: 'page-A', expiresAt: Date.now() + 600000 }))
  assert.deepEqual((await settled).map(value => value.status), ['rejected', 'rejected'])
  await assert.rejects(old.prepare(), { status: 401 })
  await f.session.transport().prepare()
  assert.equal(f.session.login.value.user.id, 'B')
})

test('local web session: a late page response is closed with its original CSRF and never assigned to the next account', async t => {
  const f = fixture(t)
  await f.session.check()
  const response = deferred()
  f.setIntercept(call => call.url.endsWith('/sessions') ? response.promise : undefined)
  const old = f.session.transport()
  const pending = old.prepare()
  const rejected = assert.rejects(pending, { status: 401 })
  await turn()
  f.switchAccount('B')
  await f.session.check()
  response.resolve(json(f.page('A')))
  await rejected
  const close = f.calls.find(call => call.method === 'DELETE')
  assert.equal(close.url, '/api/local-web/v1/sessions/page-A')
  assert.equal(close.headers.get('x-chery-web-csrf'), 'a'.repeat(43))
  assert.equal(f.session.login.value.user.id, 'B')
})

test('local web session: boot change and passive 401 invalidate old transports; stale core replies cannot escape', async t => {
  const f = fixture(t)
  await f.session.check()
  const old = f.session.transport()
  await old.prepare()
  const response = deferred()
  let signal
  f.setIntercept(call => { if (call.url.endsWith('/profiles')) { signal = call.signal; return response.promise } })
  const pending = old.request('/profiles', { method: 'GET', headers: {}, responseKind: 'json' })
  const rejected = assert.rejects(pending, { status: 401 })
  await turn()
  f.setBoot('boot-2')
  assert.equal(await f.session.check(), false)
  assert.equal(signal.aborted, true)
  response.resolve(json({ items: [{ id: 'must-not-escape' }] }))
  await rejected
  await f.session.check()
  await f.session.transport().prepare()
  f.setIntercept(call => call.url.endsWith('/profiles') ? denied() : undefined)
  await assert.rejects(f.session.transport().request('/profiles', { method: 'GET', headers: {}, responseKind: 'json' }), { status: 401 })
  assert.equal(f.session.login.value, null)
})

test('local web session: closeDocument sends only the original page ID and CSRF via keepalive and immediately rejects old actions', async t => {
  const f = fixture(t)
  await f.session.check()
  const transport = f.session.transport()
  await transport.prepare()
  await f.session.closeDocument()
  const close = f.calls.find(call => call.method === 'DELETE')
  assert.equal(close.keepalive, true)
  assert.equal(close.headers.get('x-chery-web-csrf'), 'a'.repeat(43))
  assert.equal(close.headers.has('authorization'), false)
  assert.doesNotMatch(close.url, new RegExp('a'.repeat(43)))
  await assert.rejects(transport.prepare(), { status: 401 })
})

test('local web store: passive identity expiry keeps editor drafts while clearing old writable access', async t => {
  const f = fixture(t, { singleton: true })
  await f.session.check()
  setActivePinia(createPinia())
  const store = useDesktopStore()
  store.desktopId = 'old-desktop'
  store.authMode = 'local'
  store.activeConnection = { connectionId: 'old-connection', desktopId: 'old-desktop', state: 'connected' }
  const window = store.openAppWindow('editor', { newInstance: true })
  const document = window.documents[0]
  store.setEditorDocumentDirty(window.windowId, document.id, { dirty: true, saveHandler: async () => true })
  api.setDesktopIdentity('local', undefined, f.session.transport())
  api.setDesktopRequestContext('old-desktop', 'local-web:A')
  const original = api.captureDesktopRequestContext()
  f.session.invalidate('被动撤销')
  assert.equal(store.windows.length, 1)
  assert.equal(store.windows[0].documents[0].dirty, true)
  assert.equal(store.isConnected, false)
  assert.equal(Boolean(store.identityError), true)
  assert.equal(api.isDesktopRequestContextCurrent(original), false)
  assert.equal(store.activeAttempt, null)
})

function browserSocket(t) {
  const previous = { window: globalThis.window, WebSocket: globalThis.WebSocket }
  const sockets = []
  globalThis.window = { location: { protocol: 'http:', host: '192.168.1.8:17864' } }
  globalThis.WebSocket = class extends EventTarget {
    readyState = 0
    bufferedAmount = 0
    sent = []
    constructor(url) { super(); this.url = url; sockets.push(this) }
    send(value) { this.sent.push(JSON.parse(value)) }
    open() { this.readyState = 1; this.dispatchEvent(new Event('open')) }
    frame(value) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })) }
    close(code, reason) { this.readyState = 3; const event = new Event('close'); Object.assign(event, { code, reason }); this.dispatchEvent(event) }
  }
  t.after(() => Object.assign(globalThis, previous))
  return sockets
}

function downloadDocument(t) {
  const previous = globalThis.document
  const nodes = [], submitted = []
  globalThis.document = {
    body: { appendChild(node) { nodes.push(node) } },
    getElementById: id => nodes.find(node => node.id === id) || null,
    createElement(tag) {
      return { tag, style: {}, children: [], removed: false,
        appendChild(node) { this.children.push(node) }, remove() { this.removed = true },
        submit() { submitted.push({ method: this.method, action: this.action, target: this.target,
          fields: this.children.map(node => ({ name: node.name, value: node.value, type: node.type })) }) }
      }
    }
  }
  t.after(() => { globalThis.document = previous })
  return { nodes, submitted }
}

test('local web download: uses a native same-origin POST with only the one-use ticket, never a content fetch or Blob', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t)
  const browser = downloadDocument(t)
  await f.session.check()
  const transport = f.session.transport()
  await transport.prepare()
  const before = f.calls.length
  await transport.startDownload({ desktopId: 'd-A', operationId: 'op-A', ticket: 'one-use-content-ticket', expiresAt: Date.now() + 30000 })
  assert.equal(f.calls.length, before)
  assert.deepEqual(browser.submitted, [{ method: 'POST', action: '/api/desktop/downloads/op-A/content', target: 'chery-desktop-dl-frame',
    fields: [{ name: 'ticket', value: 'one-use-content-ticket', type: 'hidden' }] }])
  assert.doesNotMatch(browser.submitted[0].action, /one-use|LocalWeb|page-A|\?/)
  t.mock.timers.tick(1000)
  const form = browser.nodes.find(node => node.tag === 'form')
  assert.equal(form.removed, true)
  assert.equal(form.children[0].value, '')
})

test('local web download: an account switch during page creation cannot submit an old ticket under the replacement login', async t => {
  const f = fixture(t)
  const browser = downloadDocument(t)
  await f.session.check()
  const old = f.session.transport()
  const response = deferred()
  f.setIntercept(call => call.url.endsWith('/sessions') ? response.promise : undefined)
  const starting = old.startDownload({ desktopId: 'd-A', operationId: 'op-A', ticket: 'old-ticket', expiresAt: Date.now() + 30000 })
  const rejected = assert.rejects(starting, { status: 401 })
  await turn()
  f.switchAccount('B')
  await f.session.check()
  response.resolve(json(f.page('A'), 201))
  await rejected
  assert.equal(browser.submitted.length, 0)
  assert.equal(browser.nodes.length, 0)
  assert.equal(f.session.login.value.user.id, 'B')
  const close = f.calls.find(call => call.method === 'DELETE')
  assert.equal(close.url, '/api/local-web/v1/sessions/page-A')
  assert.equal(close.headers.get('x-chery-web-csrf'), 'a'.repeat(43))
  assert.equal(f.calls.some(call => call.url.includes('/content')), false)
})

test('local web WebSocket: tickets only in first frame; revocation closes the lease, rejects requests and preserves store drafts', async t => {
  const f = fixture(t, { singleton: true })
  const sockets = browserSocket(t)
  await f.session.check()
  setActivePinia(createPinia())
  const store = useDesktopStore()
  f.setIntercept(call => {
    if (call.url === '/api/desktop/desktops') return json({ desktopId: 'desktop', ownerUserId: 'local-web:A' })
    if (call.url.endsWith('/ws-tickets')) return json({ ticket: 'secret-ticket', wsPath: '/api/desktop/ws' })
  })
  const initializing = store.ensureDesktopInitialized()
  await turn()
  assert.equal(sockets.length, 1)
  assert.equal(sockets[0].url, 'ws://192.168.1.8:17864/api/desktop/ws')
  sockets[0].open()
  assert.deepEqual(sockets[0].sent, [{ v: 1, type: 'authenticate', ticket: 'secret-ticket' }])
  sockets[0].frame({ v: 1, type: 'ready', desktopId: 'desktop', payload: {} })
  await initializing
  const win = store.openAppWindow('editor', { newInstance: true })
  store.setEditorDocumentDirty(win.windowId, win.documents[0].id, { dirty: true, saveHandler: async () => true })
  const original = f.session.transport()
  sockets[0].frame({ v: 1, type: 'auth.revoked', desktopId: 'desktop', payload: {} })
  assert.equal(f.session.login.value, null)
  assert.equal(sockets[0].readyState, 3)
  assert.equal(store.windows[0].documents[0].dirty, true)
  assert.equal(Boolean(store.identityError), true)
  const before = f.calls.length
  await assert.rejects(original.request('/profiles', { method: 'GET', responseKind: 'json', headers: {} }), { status: 401 })
  assert.equal(f.calls.length, before)
})

test('local web session: late login replies and stale account management cannot restore an invalidated identity', async t => {
  const f = fixture(t)
  await f.session.check()
  const response = deferred()
  f.setIntercept(call => call.url.endsWith('/login') ? response.promise : undefined)
  const work = f.session.authenticate('user-B', 'long-test-password')
  const rejected = assert.rejects(work, { status: 401 })
  await turn()
  f.session.invalidate('账号已在其他页面退出')
  f.switchAccount('B')
  response.resolve(json(f.login()))
  await rejected
  assert.equal(f.session.login.value, null)
  await f.session.check()
  const accounts = deferred()
  f.setIntercept(call => call.url.endsWith('/accounts') ? accounts.promise : undefined)
  const pending = f.session.accountRequest('/accounts', 'GET')
  const accountRejected = assert.rejects(pending, { status: 401 })
  await turn()
  f.session.invalidate('停机')
  accounts.resolve(json({ items: [{ id: 'must-not-display' }] }))
  await accountRejected
})

test('local web account requests: captured management actions cannot borrow a replacement login after a confirmation', async t => {
  const f = fixture(t)
  await f.session.check()
  const captured = f.session.captureAccountRequest()
  f.switchAccount('B')
  await f.session.check()
  const before = f.calls.length
  await assert.rejects(captured('/accounts/A', 'PATCH', { enabled: false }), { status: 401 })
  assert.equal(f.calls.length, before)
  await f.session.accountRequest('/accounts', 'GET')
  assert.equal(f.calls.at(-1).headers.get('x-chery-web-csrf'), 'b'.repeat(43))
})

test('local web account requests: signed-out access still returns a rejected promise, not a synchronous exception', async t => {
  const f = fixture(t)
  let request
  assert.doesNotThrow(() => { request = f.session.accountRequest('/accounts', 'GET') })
  await assert.rejects(request, { status: 401 })
  assert.equal(f.calls.length, 0)
})

test('local web session: cancelling the login form prevents accepting its late response even if fetch ignores abort', async t => {
  const f = fixture(t)
  const response = deferred()
  const controller = new AbortController()
  f.setIntercept(call => call.url.endsWith('/login') ? response.promise : undefined)
  const work = f.session.authenticate('operator', 'old-login-password', controller.signal)
  const rejected = assert.rejects(work, { name: 'AbortError' })
  await turn()
  controller.abort()
  response.resolve(json(f.login()))
  await rejected
  assert.equal(f.session.login.value, null)
  assert.equal(f.calls.some(call => call.url.endsWith('/sessions')), false)
})

test('local web profiles: unavailable storage keeps projected entries in this document only, isolated from website, instance and account', async t => {
  const old = globalThis.localStorage
  globalThis.localStorage = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  t.after(() => { globalThis.localStorage = old })
  const scope = 'local-web:isolated-instance:A'
  const profile = { id: 'local_fallback', label: 'home', host: 'host', port: '', username: 'user', createdAt: 1, updatedAt: 1, password: 'secret', token: 'secret' }
  assert.deepEqual(profiles.readLocalProfiles(scope), [])
  profiles.writeLocalProfiles(scope, [profile])
  assert.equal(profiles.localProfilesArePersistent(scope), false)
  const rows = profiles.readLocalProfiles(scope)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].rememberHostKey, true)
  assert.doesNotMatch(JSON.stringify(rows), /password|token|secret/)
  rows[0].host = 'must-not-mutate-snapshot'
  assert.equal(profiles.readLocalProfiles(scope)[0].host, 'host')
  for (const other of ['guest', 'account:A', 'local-web:isolated-instance:B', 'local-web:other-instance:A']) assert.deepEqual(profiles.readLocalProfiles(other), [])
  assert.throws(() => profiles.writeLocalProfiles('guest', [profile]), /未保存/)
  // Recovering storage must not silently resurrect an older persisted list.
  globalThis.localStorage = { getItem: () => '[]', setItem() {} }
  assert.equal(profiles.readLocalProfiles(scope).length, 1)
  profiles.writeLocalProfiles(scope, [])
  assert.deepEqual(profiles.readLocalProfiles(scope), [])
})
