import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'
import { File } from 'node:buffer'
import { createHash } from 'node:crypto'
import { createPinia, setActivePinia } from 'pinia'

const mockToken = `data:text/javascript,${encodeURIComponent(`
  export function getAccessToken() { return 'token' }
  export function hasTokenPair() { return globalThis.__desktopHasTokens ?? true }
   export async function refreshSessionToken() { globalThis.__desktopRefreshCalls = (globalThis.__desktopRefreshCalls || 0) + 1; return null }
  export function onTokenCleared(listener) { globalThis.__desktopTokenCleared?.add(listener); return () => {} }
  export function onTokenSessionChanged(listener) { globalThis.__desktopSessionChanged?.add(listener); return () => {} }
  export function clearToken() {}
  export default async function tokenRefreshMiddleware(ctx, next) { ctx.request.options.headers = { ...ctx.request.options.headers, Authorization: 'token' }; await next() }
`)}`
const mockWebsiteUser = `data:text/javascript,${encodeURIComponent(`
  import { defineStore } from '${import.meta.resolve('pinia')}';
  export const useUserInfoStore = defineStore('desktop-test-website-user', {
    state: () => ({ userInfo: globalThis.__desktopHasTokens === false ? undefined : { id: 'account-user', name: 'Account' } }),
    getters: { isLoggedIn: state => Boolean(state.userInfo?.id) },
    actions: { updateUserInfo(info) { this.userInfo = info }, clearUserInfo() { this.userInfo = undefined } }
  });
`)}`
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/stores/counter') return { url: mockWebsiteUser, shortCircuit: true }
    if (specifier === '@/api/middleware/token' || (specifier === './middleware/token' && context.parentURL?.endsWith('/api/index.ts'))) return { url: mockToken, shortCircuit: true }
    if (specifier === '@/api') return nextResolve(new URL('../../src/api/index.ts', import.meta.url).href, context)
    if (specifier.startsWith('@/')) {
      return nextResolve(new URL(`../../src/${specifier.slice(2)}.ts`, import.meta.url).href, context)
    }
    return nextResolve(specifier, context)
  }
})
const api = await import('../../src/api/desktop.ts')
const { useUserInfoStore } = await import(mockWebsiteUser)
const { DesktopRuntime, sharedDesktopRuntime } = await import('../../src/features/desktop/runtime/DesktopRuntime.ts')
const preferences = await import('../../src/features/desktop/shell/desktopPreferences.ts')
const localProfiles = await import('../../src/features/desktop/shell/localProfiles.ts')
const { useDesktopStore } = await import('../../src/stores/desktop.ts')
const { useDesktopUploadsStore, UPLOAD_WARNING_BYTES } = await import('../../src/stores/desktopUploads.ts')
const { runUnifiedCloseGuard, registerCloseConfirmationHandler } = await import('../../src/features/desktop/shell/requestClose.ts')
const { clampWindowRect, snappedWindowRect } = await import('../../src/features/desktop/windows/WindowController.ts')
const { systemGuidance } = await import('../../src/features/desktop/shell/systemGuidance.ts')
hooks.deregister()

test('guest API sends explicit memory credentials, remains guest after unrelated login and never persists a token', async (t) => {
  const old = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, headers: new Headers(options.headers) })
    return Response.json({ status: true, data: {}, msg: 'ok' })
  }
  t.after(() => { globalThis.fetch = old; api.clearDesktopIdentity() })
  api.setDesktopIdentity('guest', 'guest-token-only-in-memory')
  api.setDesktopRequestContext('guest-desktop')
  await api.listHostKeys()
  assert.equal(calls[0].headers.get('authorization'), 'Guest guest-token-only-in-memory')
  assert.equal(calls[0].headers.get('x-desktop-id'), 'guest-desktop')
  assert.equal(api.getDesktopAuthMode(), 'guest')
  await api.createGuestSession()
  assert.equal(calls[1].headers.has('authorization'), false)
  assert.equal(calls[1].headers.has('x-desktop-id'), false)
  api.setDesktopIdentity('guest')
  await assert.rejects(api.listHostKeys(), { code: 'GUEST_SESSION_EXPIRED' })
  assert.equal(calls.length, 2)
})

test('local profiles partition guest/account data, project secrets away, and report storage failures', async (t) => {
  const old = globalThis.localStorage
  const storage = new Map()
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
  t.after(() => { globalThis.localStorage = old })
  const profile = { id: 'local_one', label: 'host', host: '8.8.4.4', port: 22, username: 'user', createdAt: 1, updatedAt: 1, password: 'must-not-save', token: 'must-not-save', connectionId: 'must-not-save' }
  localProfiles.writeLocalProfiles('guest', [profile])
  assert.equal(localProfiles.readLocalProfiles('guest').length, 1)
  assert.equal(localProfiles.readLocalProfiles('guest')[0].rememberHostKey, true)
  localProfiles.writeLocalProfiles('guest', [{ ...profile, rememberHostKey: false, fingerprint: 'must-not-save', privateKey: 'must-not-save' }])
  assert.equal(localProfiles.readLocalProfiles('guest')[0].rememberHostKey, false)
  const key = 'chery-desktop-profiles:v1:guest'
  storage.set(key, JSON.stringify([profile, { ...profile, id: 'local_bad', rememberHostKey: 'false' }, { ...profile, id: 'local_null', rememberHostKey: null }]))
  assert.equal(localProfiles.readLocalProfiles('guest').length, 1)
  assert.equal(localProfiles.readLocalProfiles('guest')[0].rememberHostKey, true)
  localProfiles.writeLocalProfiles('guest', [profile])
  assert.deepEqual(localProfiles.readLocalProfiles('account:one'), [])
  assert.doesNotMatch([...storage.values()].join(''), /password|token|connectionId|must-not-save/)
  const store = desktopStore()
  store.authMode = 'guest'
  useUserInfoStore().clearUserInfo()
  await assert.rejects(store.saveProfile({ name: 'name', host: '8.8.4.4', port: 22, username: 'user' }), /请选择/)
  await assert.rejects(store.saveProfile({ name: 'name', host: '8.8.4.4', port: 22, username: 'user', sync: true }), /不会自动上传/)
  globalThis.localStorage = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  assert.deepEqual(localProfiles.readLocalProfiles('guest'), [])
  assert.throws(() => localProfiles.writeLocalProfiles('guest', [profile]), /未保存/)
})

test('cloud profile CRUD uses website credentials without inheriting or changing an expired guest desktop', async t => {
  const old = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, headers: new Headers(options.headers) })
    return Response.json({ status: true, data: { id: 'cloud', items: [] } })
  }
  t.after(() => { globalThis.fetch = old; api.clearDesktopIdentity() })
  api.setDesktopIdentity('guest')
  api.setDesktopRequestContext('old-guest-desktop')
  const value = { label: '', host: 'example.invalid', port: 22, username: 'u' }
  await api.listProfiles()
  await api.createProfile(value)
  await api.updateProfile('cloud', value)
  await api.deleteProfile('cloud')
  assert.equal(calls.length, 4)
  for (const call of calls) {
    assert.equal(call.headers.get('authorization'), 'token')
    assert.equal(call.headers.has('x-desktop-id'), false)
  }
  assert.equal(api.getDesktopAuthMode(), 'guest')
  await assert.rejects(api.listHostKeys(), { code: 'GUEST_SESSION_EXPIRED' })
})

test('desktop preferences recover malformed data and preserve an empty tray', () => {
  assert.deepEqual(preferences.normalizeTrayPins(null), ['tasks', 'audio', 'wifi'])
  assert.deepEqual(preferences.normalizeTrayPins([]), [])
  assert.deepEqual(preferences.normalizeTrayPins(['tasks', 'tasks', 'invalid', 'audio']), ['tasks', 'audio'])
  assert.deepEqual(preferences.normalizeDesktopShortcuts(null), ['terminal', 'files', 'editor', 'settings', 'tasks', 'diagnostics'])
  assert.deepEqual(preferences.normalizeDesktopShortcuts(['files', 'files', 'invalid', 'terminal']), ['files', 'terminal'])
  assert.deepEqual(preferences.normalizeTaskbarPins(null), [])
  assert.deepEqual(preferences.normalizeTaskbarPins(['terminal', 'invalid', 'terminal', 'profiles']), ['terminal'])
  const tiles = preferences.normalizeTileLayout([{ id: 'wifi', size: '2x2' }, { id: 'wifi', size: '1x1' }, { id: 'audio', size: 'wrong' }, { id: 'terminal', size: '2x2' }, { id: 'old', size: '1x1' }])
  assert.deepEqual(tiles.slice(0, 3), [{ id: 'wifi', size: '2x2' }, { id: 'audio', size: '2x1' }, { id: 'terminal', size: '1x1' }])
  assert.equal(tiles.length, preferences.DEFAULT_TILES.length)
  assert.equal(new Set(tiles.map((tile) => tile.id)).size, tiles.length)
})

test('tray pin limits, desktop shortcuts, taskbar pins and tile edits persist without requiring storage availability', (t) => {
  const old = globalThis.localStorage
  const values = new Map()
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  t.after(() => { globalThis.localStorage = old })
  setActivePinia(createPinia())
  const store = useDesktopStore()
  assert.equal(store.setTrayPin('tasks', true), true)
  store.setTrayPin('tasks', false)
  assert.equal(store.setTrayPin('tasks', true), true)
  assert.deepEqual(JSON.parse(values.get(preferences.TRAY_PINS_KEY)), ['audio', 'wifi', 'tasks'])
  store.setTrayPinsOrder(['tasks', 'audio'])
  assert.deepEqual(JSON.parse(values.get(preferences.TRAY_PINS_KEY)), ['tasks', 'audio'])
  assert.deepEqual(store.taskbarPins, [])
  store.setTaskbarPin('terminal', true)
  store.setTaskbarPin('files', true)
  store.setTaskbarPinsOrder(['files', 'terminal'])
  assert.deepEqual(JSON.parse(values.get(preferences.TASKBAR_PINS_KEY)), ['files', 'terminal'])
  store.setDesktopShortcutVisible('diagnostics', false)
  assert.equal(store.desktopShortcuts.includes('diagnostics'), false)
  store.resetDesktopShortcuts()
  assert.deepEqual(store.desktopShortcuts, preferences.DEFAULT_DESKTOP_SHORTCUTS)
  store.moveTile('editor', 0)
  store.resizeTile('editor', '2x2')
  assert.deepEqual(JSON.parse(values.get(preferences.TILE_LAYOUT_KEY))[0], { id: 'editor', size: '1x1' })
  store.resizeTile('resources', '2x2')
  assert.equal(store.tileLayout.find((tile) => tile.id === 'resources')?.size, '2x2')
  store.resetTileLayout()
  assert.deepEqual(store.tileLayout, preferences.DEFAULT_TILES)
  globalThis.localStorage = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  assert.equal(store.setTrayPin('audio', false), true)
})

test('tray network migration runs once, preserves order and later explicit hiding, and tolerates blocked storage', t => {
  const old = globalThis.localStorage, values = new Map()
  t.after(() => { globalThis.localStorage = old })
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  for (const previous of [[], ['audio', 'tasks'], ['wifi', 'audio']]) {
    values.clear(); values.set(preferences.TRAY_PINS_KEY, JSON.stringify(previous))
    const migrated = preferences.restoreTrayPins()
    assert.deepEqual(migrated, previous.includes('wifi') ? previous : [...previous, 'wifi'])
    assert.equal(values.get(preferences.TRAY_PINS_VERSION_KEY), '1')
    preferences.writeDesktopPreference(preferences.TRAY_PINS_KEY, migrated.filter(pin => pin !== 'wifi'))
    assert.deepEqual(preferences.restoreTrayPins(), previous.filter(pin => pin !== 'wifi'))
  }
  globalThis.localStorage = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  assert.deepEqual(preferences.restoreTrayPins(), ['tasks', 'audio', 'wifi'])
})

test('close guard fails closed when no confirmation surface is available', async () => {
  const decision = await runUnifiedCloseGuard('window-close', [{ id: '1', kind: 'dirty-editor', title: 'file', detail: 'dirty' }])
  assert.equal(decision.allowed, false)
  assert.equal((await runUnifiedCloseGuard('window-close', [])).allowed, true)
})

test('window geometry stays within a small viewport rather than forcing its minimum size', () => {
  const rect = clampWindowRect({ x: 0, y: 0, width: 900, height: 600 }, { width: 280, height: 260, topReserved: 44, bottomReserved: 68 }, { minWidth: 400, minHeight: 300 })
  assert.equal(rect.width, 280)
  assert.equal(rect.height, 148)
  assert.equal(rect.y, 44)
})

test('system guidance distinguishes unimplemented providers from missing dependencies', () => {
  assert.match(systemGuidance('network', 'PROVIDER_NOT_IMPLEMENTED').title, /尚未实现/)
  assert.deepEqual(systemGuidance('network', 'PROVIDER_NOT_IMPLEMENTED').commands, [])
  assert.match(systemGuidance('network', 'NM_NOT_RUNNING').steps.join(' '), /救援通道/)
  assert.match(systemGuidance('bluetooth', 'HELPER_NOT_INSTALLED').title, /helper/)
})

test('desktop requests use the server profile, trust and operation contracts', async (t) => {
  const previous = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, ...options, headers: Object.fromEntries(new Headers(options.headers)) })
    return Response.json({ status: true, data: {}, msg: 'ok' })
  }
  t.after(() => { globalThis.fetch = previous })
  await api.createProfile({ label: 'host', host: 'example', port: 22, username: 'user' })
  await api.updateProfile('p', { label: 'host', host: 'example', port: 22, username: 'user' })
  await api.deleteHostKey('h', 'SHA256:abc')
  await api.listDirectoryEntries('d', 'c', { includeHidden: true })
  await api.cancelOperation('d', 'o')
  await api.probeSystemCapabilities('d', 'c')
  assert.equal(JSON.parse(calls[0].body).label, 'host')
  assert.equal(calls[1].method, 'PUT')
  assert.ok(calls[1].headers['idempotency-key'])
  assert.equal(calls[2].url, '/api/desktop/host-trust/h')
  assert.deepEqual(JSON.parse(calls[2].body), { expectedFingerprint: 'SHA256:abc' })
  assert.match(calls[3].url, /[?&]hidden=1/)
  assert.equal(calls[4].url, '/api/desktop/operations/o/cancel')
  assert.equal(calls[4].method, 'POST')
  assert.equal(calls[5].url, '/api/desktop/connections/c/probe')
})

test('uploads hash bounded chunks without reading the complete file', async (t) => {
  const previous = globalThis.fetch
  const chunks = []
  let final
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/uploads')) {
      assert.equal(JSON.parse(options.body).conflict, 'reject')
      return Response.json({ status: true, data: { operation: { operationId: 'o' }, chunkBytes: 2 }, msg: 'ok' })
    }
    if (url.endsWith('/chunks')) {
      chunks.push(await options.body.get('chunk').text())
      return Response.json({ status: true, data: { nextOffset: String(chunks.join('').length) }, msg: 'ok' })
    }
    final = JSON.parse(options.body)
    return Response.json({ status: true, data: { operationId: 'o' }, msg: 'ok' })
  }
  t.after(() => { globalThis.fetch = previous })
  const file = new File(['abcde'], 'test.txt')
  file.arrayBuffer = () => { throw new Error('whole-file read') }
  await new DesktopRuntime().uploadFileInChunks({ desktopId: 'd', connectionId: 'c', directory: '/', file })
  assert.deepEqual(chunks, ['ab', 'cd', 'e'])
  assert.equal(final.sha256, createHash('sha256').update('abcde').digest('hex'))
})

test('an upload can be locally cancelled from its creation callback even for a zero-byte file', async t => {
  const previousFetch = globalThis.fetch
  const runtime = new DesktopRuntime()
  const requests = []
  globalThis.fetch = async url => {
    requests.push(url)
    return Response.json({ status: true, data: url.endsWith('/uploads')
      ? { operation: { operationId: 'cancel-immediately' }, chunkBytes: 2 }
      : { operationId: 'cancel-immediately', state: 'cancelled' } })
  }
  t.after(() => { runtime.dispose(); globalThis.fetch = previousFetch })
  await assert.rejects(runtime.uploadFileInChunks({ desktopId: 'd', connectionId: 'c', directory: '/', file: new File([], 'empty.txt'),
    onOperationUpdated: operation => runtime.abortLocalUpload(operation.operationId) }), { name: 'AbortError' })
  assert.equal(requests.some(url => url.endsWith('/complete') || url.endsWith('/chunks')), false)
  assert.equal(requests.some(url => url.endsWith('/cancel')), true)
})

test('websocket connection waits for authentication before resolving', async (t) => {
  const old = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, window: globalThis.window }
  class FakeSocket extends EventTarget {
    static OPEN = 1
    static CONNECTING = 0
    readyState = 0
    sent = []
    constructor() { super(); FakeSocket.instance = this }
    send(data) { this.sent.push(JSON.parse(data)) }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')) }
    message(data) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })) }
  }
  globalThis.WebSocket = FakeSocket
  globalThis.window = { location: { protocol: 'https:', host: 'example.test' } }
  globalThis.fetch = async () => Response.json({ status: true, data: { ticket: 'ticket' }, msg: 'ok' })
  t.after(() => Object.assign(globalThis, old))
  const runtime = new DesktopRuntime()
  const events = []
  runtime.onEvent((event) => events.push(event))
  runtime.setDesktopId('d')
  let done = false
  const connected = runtime.ensureWebSocketConnected().then(() => { done = true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(done, false)
  const socket = FakeSocket.instance
  socket.readyState = FakeSocket.OPEN
  socket.dispatchEvent(new Event('open'))
  assert.equal(socket.sent[0].type, 'authenticate')
  socket.message({ v: 1, type: 'ready', seq: 10, payload: {} })
  await connected
  assert.equal(done, true)
  socket.message({ v: 1, type: 'operation.changed', seq: 12, payload: {} })
  socket.message({ v: 1, type: 'operation.changed', seq: 11, payload: {} })
  assert.deepEqual(events.map((frame) => frame.type), ['ready', 'transport.resync', 'operation.changed'])
  runtime.dispose()
})

function desktopStore() {
  setActivePinia(createPinia())
  const store = useDesktopStore()
  store.$patch({ desktopId: 'd', activeConnection: { connectionId: 'c', state: 'connected', target: {
    host: 'host', port: 22, username: 'ubuntu', fingerprint: 'SHA256:key', algorithm: 'ssh-ed25519'
  } } })
  return store
}

function runtimeContextHarness(t, handleRequest) {
  const oldFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('unexpected cloud fallback') }
  const requests = [], replacementRequests = [], downloads = [], events = []
  let handlers
  const transport = {
    kind: 'local-extension', ownsHeartbeat: true,
    prepare: async () => ({}), release: async () => {},
    request: async (path, options) => {
      requests.push({ path, ...options })
      const data = await handleRequest(path, options)
      if (options.responseKind === 'binary') return { status: 200, headers: new Headers(), bodyKind: 'binary', body: new Blob(['fixture']) }
      return { status: 200, headers: new Headers(), bodyKind: 'json', body: { status: true, data } }
    },
    openControl(_input, value) {
      handlers = value
      return { state: 'open', bufferedAmount: 0, send: text => events.push(JSON.parse(text)), close: () => handlers.onClose(1000, 'closed') }
    },
    startDownload: async input => { downloads.push(input) }
  }
  api.setDesktopIdentity('local', undefined, transport)
  api.setDesktopRequestContext('old-desktop', 'local:old-pair')
  const runtime = new DesktopRuntime()
  runtime.setDesktopId('old-desktop')
  t.after(() => { runtime.dispose(); api.clearDesktopIdentity(); globalThis.fetch = oldFetch })
  return { runtime, requests, replacementRequests, downloads, events, frame: value => handlers.onFrame(value),
    replace() {
      api.setDesktopIdentity('local', undefined, { ...transport, request: async (...args) => { replacementRequests.push(args); throw new Error('old request reached new transport') } })
      api.setDesktopRequestContext('new-desktop', 'local:new-pair')
      runtime.setDesktopId('new-desktop')
    }
  }
}

for (const phase of ['create', 'read', 'ack', 'complete']) {
  test(`runtime context: late upload ${phase} cannot send to or update the replacement desktop`, async t => {
    let enter, release
    const entered = new Promise(resolve => { enter = resolve })
    const blocked = new Promise(resolve => { release = resolve })
    const progress = [], operations = []
    const init = { operation: { operationId: 'old-upload' }, chunkBytes: 2 }
    const h = runtimeContextHarness(t, async path => {
      if (path.endsWith('/uploads')) { if (phase === 'create') { enter(); return blocked }; return init }
      if (path.endsWith('/chunks')) { if (phase === 'ack') { enter(); return blocked }; return { nextOffset: '2' } }
      if (path.endsWith('/complete')) { enter(); return blocked }
      return { operationId: 'old-upload', state: 'cancelled' }
    })
    const file = new File(['ab'], 'file.txt')
    if (phase === 'read') file.slice = () => ({ arrayBuffer: async () => { enter(); return blocked } })
    const pending = h.runtime.uploadFileInChunks({ desktopId: 'old-desktop', connectionId: 'old-connection', directory: '/', file,
      onProgress: bytes => progress.push(bytes), onOperationUpdated: operation => operations.push(operation.operationId) })
    const rejected = assert.rejects(pending, /目标已失效|上传已取消/)
    await entered
    const before = { progress: progress.length, operations: operations.length }
    h.replace()
    release(phase === 'create' ? init : phase === 'read' ? new TextEncoder().encode('ab').buffer : phase === 'ack' ? { nextOffset: '2' } : { operationId: 'old-upload' })
    await rejected
    assert.equal(h.replacementRequests.length, 0)
    assert.equal(progress.length, before.progress)
    assert.equal(operations.length, before.operations)
    assert.equal(h.requests.at(-1).path, '/operations/old-upload/cancel')
    assert.equal(h.requests.at(-1).headers['X-Desktop-ID'], 'old-desktop')
    if (phase !== 'complete') assert.equal(h.requests.some(request => request.path.endsWith('/complete')), false)
  })
}

test('runtime context: late download creation is cancelled on its original channel without starting a browser download', async t => {
  let release
  const result = new Promise(resolve => { release = resolve })
  const h = runtimeContextHarness(t, path => path.endsWith('/downloads') ? result : {})
  const pending = h.runtime.triggerBrowserDownload('old-desktop', 'old-connection', '/file')
  const rejected = assert.rejects(pending, /下载所属桌面已关闭/)
  h.replace()
  release({ operation: { operationId: 'old-download' }, ticket: 'old-ticket', expiresAt: Date.now() + 30000 })
  await rejected
  assert.equal(h.downloads.length, 0)
  assert.equal(h.replacementRequests.length, 0)
  assert.equal(h.requests.at(-1).path, '/operations/old-download/cancel')
})

test('runtime context: invalidated account snapshots never borrow replacement website credentials', async t => {
  const oldFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (...args) => { calls.push(args); return Response.json({ status: true, data: {} }) }
  t.after(() => { globalThis.fetch = oldFetch; api.clearDesktopIdentity() })
  api.setDesktopIdentity('account')
  const context = api.captureDesktopRequestContext()
  api.clearDesktopIdentity()
  await assert.rejects(api.cancelOperation('old-desktop', 'old-upload', context), { code: 'DESKTOP_CONTEXT_EXPIRED' })
  assert.equal(calls.length, 0)
})

test('file/system APIs forward an explicit original context instead of reading the replacement transport', async t => {
  const h = runtimeContextHarness(t, () => ({}))
  const context = api.captureDesktopRequestContext()
  h.replace()
  await api.statRemotePath('old-desktop', 'old-connection', '/file', context)
  await api.readRemoteTextFile('old-desktop', 'old-connection', '/file', context)
  await api.saveRemoteTextFile('old-desktop', 'old-connection', { path: '/file', text: 'draft', baseVersion: 'v', bom: false, newline: 'lf' }, context)
  await api.previewRemoteBinaryFile('old-desktop', 'old-connection', { path: '/file', kind: 'image' }, context)
  await api.getSystemSectionState('old-desktop', 'old-connection', 'audio', context)
  await api.executeSystemAction('old-desktop', 'old-connection', { action: 'audio.set-mute', params: {} }, context)
  await api.probeSystemCapabilities('old-desktop', 'old-connection', context)
  await api.respondOperationChallenge('old-desktop', 'operation', 'challenge', { decision: 'reject' }, context)
  await api.confirmNetworkCheckpoint('old-desktop', 'operation', 'old-connection', context)
  await api.reconcileSystemOperation('old-desktop', 'operation', 'old-connection', context)
  await api.rollbackNetworkCheckpoint('old-desktop', 'operation', 'old-connection', context)
  await api.resolveNetworkOperation('old-desktop', 'operation', 'old-connection', context)
  assert.equal(h.requests.length, 12)
  assert.equal(h.replacementRequests.length, 0)
  assert.equal(h.requests.every(request => request.headers['X-Desktop-ID'] === 'old-desktop'), true)
})

test('terminal APIs retain the original context for limits, creation and late PTY cleanup', async t => {
  const h = runtimeContextHarness(t, () => ({}))
  const context = api.captureDesktopRequestContext()
  h.replace()
  await api.getConnectionCapabilities('old-desktop', 'old-connection', context)
  await api.createTerminalSession('old-desktop', 'old-connection', { cols: 80, rows: 24 }, context)
  await api.closeTerminalSession('old-desktop', 'old-connection', 'old-terminal', context)
  assert.equal(h.requests.length, 3)
  assert.equal(h.replacementRequests.length, 0)
  assert.equal(h.requests.every(request => request.headers['X-Desktop-ID'] === 'old-desktop'), true)
})

for (const action of ['confirmPendingNetworkChange', 'reconcilePendingOperation', 'rollbackPendingNetworkChange', 'resolveReviewedNetworkChange', 'respondToActiveChallenge']) {
  test(`system task context: a late ${action} receipt cannot update replacement account state with matching IDs`, async t => {
    const store = desktopStore()
    const response = Promise.withResolvers()
    const h = runtimeContextHarness(t, () => response.promise)
    store.desktopId = 'old-desktop'
    store.activeConnection = { ...store.activeConnection, connectionId: 'old-connection' }
    store.activeChallenge = { challengeId: 'same-challenge', operationId: 'original-operation' }
    const work = action === 'respondToActiveChallenge' ? store[action]('accept', '123456') : store[action]('original-operation')
    h.replace()
    const replacementChallenge = { challengeId: 'same-challenge', operationId: 'replacement-operation' }
    store.activeChallenge = replacementChallenge
    response.resolve({ operationId: 'original-operation', kind: 'network.connect', state: 'succeeded', seq: 1 })
    await work
    assert.equal(store.operations.length, 0)
    assert.equal(store.activeChallenge?.operationId, 'replacement-operation')
    assert.equal(h.replacementRequests.length, 0)
  })
  test(`system task context: current ${action} still updates its original task`, async t => {
    const store = desktopStore()
    const h = runtimeContextHarness(t, () => ({ operationId: 'original-operation', kind: 'network.connect', state: 'succeeded', seq: 1 }))
    store.desktopId = 'old-desktop'
    store.activeConnection = { ...store.activeConnection, connectionId: 'old-connection' }
    store.activeChallenge = { challengeId: 'original-challenge', operationId: 'original-operation' }
    if (action === 'respondToActiveChallenge') await store[action]('accept', '123456')
    else await store[action]('original-operation')
    assert.equal(h.requests.length, 1)
    assert.equal(store.operations[0].operationId, 'original-operation')
    if (action === 'respondToActiveChallenge') assert.equal(store.activeChallenge === null, true)
  })
}

function fileMutationHarness(t, handleRequest) {
  const store = desktopStore()
  t.after(() => store.$dispose())
  const h = runtimeContextHarness(t, handleRequest)
  store.desktopId = 'old-desktop'
  store.activeConnection = { ...store.activeConnection, connectionId: 'old-connection' }
  const entry = { path: '/source/file.txt', name: 'file.txt', type: 'file', size: '3' }
  return { ...h, store, entry,
    replace() { h.replace(); api.setDesktopRequestContext('old-desktop', 'local:new-pair') },
    mutate(action) {
      if (action === 'create') return store.createFileEntry('files', { directory: '/source', name: 'new.txt', kind: 'file' })
      if (action === 'delete') return store.deleteFileEntry('files', entry.path)
      return store.pasteFileClipboard('files', '/target')
    }
  }
}

for (const action of ['create', 'delete', 'paste']) {
  test(`file mutation context: late ${action} cannot update replacement tasks or clear its clipboard with matching IDs`, async t => {
    const response = Promise.withResolvers()
    const h = fileMutationHarness(t, () => response.promise)
    h.store.setFileClipboard('cut', h.entry)
    const work = h.mutate(action)
    assert.equal(h.requests.length, 1)
    assert.equal(typeof h.requests[0].headers['Idempotency-Key'], 'string')
    h.replace()
    h.store.setFileClipboard('copy', h.entry)
    response.resolve({ operationId: 'original-operation', kind: `file.${action}`, state: 'succeeded', seq: 1 })
    await work
    assert.equal(h.store.operations.length, 0)
    assert.equal(h.store.fileClipboard?.mode, 'copy')
    assert.equal(h.replacementRequests.length, 0)
    assert.equal(h.store.collectCloseGuards('files').filter(item => item.kind === 'active-file-write').length, 0)
  })

  test(`file mutation context: current ${action} still records its task and applies its own clipboard cleanup`, async t => {
    const h = fileMutationHarness(t, () => ({ operationId: 'original-operation', kind: `file.${action}`, state: 'succeeded', seq: 1 }))
    h.store.setFileClipboard('cut', h.entry)
    await h.mutate(action)
    assert.equal(h.store.operations[0]?.operationId, 'original-operation')
    assert.equal(h.store.fileClipboard === null, action !== 'create')
    assert.equal(h.store.collectCloseGuards('files').filter(item => item.kind === 'active-file-write').length, 0)
    assert.equal(h.requests.length, 1)
  })
}

test('file mutation context: an old clipboard cannot submit through a replacement identity with matching resource IDs', async t => {
  const h = fileMutationHarness(t, () => ({}))
  h.store.setFileClipboard('cut', h.entry)
  h.replace()
  await assert.rejects(h.store.pasteFileClipboard('files', '/target'), /剪贴板|身份|失效/)
  assert.equal(h.requests.length, 0)
  assert.equal(h.replacementRequests.length, 0)
})

test('terminal file writes use the original SFTP context and task guard without consuming the file manager clipboard', async t => {
  let reply = Promise.withResolvers()
  const h = fileMutationHarness(t, () => reply.promise)
  const owner = { windowId: 'terminal', desktopId: 'old-desktop', connectionId: 'old-connection', context: api.captureDesktopRequestContext() }
  h.store.setFileClipboard('cut', h.entry)
  const commands = [
    ['create', 'file.create', { directory: '/source', name: 'new-dir', kind: 'directory' }],
    ['transfer', 'file.move', { sourcePath: h.entry.path, targetDirectory: '/source', targetName: 'new-name.txt', mode: 'cut' }],
    ['delete', 'file.delete', { path: h.entry.path }]
  ]
  for (const [action, kind, payload] of commands) {
    const pending = h.store.writeTerminalFile(owner, { action, ...payload })
    const call = h.requests.at(-1)
    assert.equal(call.path, `/connections/old-connection/files/${action === 'create' ? 'entries' : action}`)
    assert.equal(call.method, 'POST')
    assert.equal(call.headers['X-Desktop-ID'], 'old-desktop')
    assert.equal(typeof call.headers['Idempotency-Key'], 'string')
    assert.deepEqual(call.body, payload)
    assert.equal(h.store.collectCloseGuards('terminal').filter(item => item.kind === 'active-file-write').length, 1)
    reply.resolve({ operationId: action, kind, state: 'succeeded', seq: 1 })
    await pending
    assert.equal(h.store.operations.some(op => op.operationId === action), true)
    assert.equal(h.store.fileClipboard?.entry.path, h.entry.path)
    assert.equal(h.store.fileClipboard?.mode, 'cut')
    assert.equal(h.store.collectCloseGuards('terminal').filter(item => item.kind === 'active-file-write').length, 0)
    reply = Promise.withResolvers()
  }
})

test('terminal file writes refuse a replacement context and never record an old reply with matching IDs', async t => {
  const reply = Promise.withResolvers()
  const h = fileMutationHarness(t, () => reply.promise)
  const owner = { windowId: 'terminal', desktopId: 'old-desktop', connectionId: 'old-connection', context: api.captureDesktopRequestContext() }
  const command = { action: 'delete', path: h.entry.path }
  const pending = h.store.writeTerminalFile(owner, command)
  h.replace()
  h.store.setFileClipboard('copy', h.entry)
  reply.resolve({ operationId: 'old-delete', kind: 'file.delete', state: 'succeeded', seq: 1 })
  await pending
  assert.equal(h.store.operations.length, 0)
  assert.equal(h.store.fileClipboard?.mode, 'copy')
  await assert.rejects(h.store.writeTerminalFile(owner, command), /原终端连接不可用/)
  assert.equal(h.requests.length, 1)
  assert.equal(h.replacementRequests.length, 0)
})

test('file mutation context: clipboard state contains only non-secret file data', t => {
  const h = fileMutationHarness(t, () => ({}))
  h.store.setFileClipboard('copy', h.entry)
  assert.deepEqual(JSON.parse(JSON.stringify(h.store.fileClipboard)), { connectionId: 'old-connection', mode: 'copy', entry: h.entry })
})

for (const action of ['delete', 'paste']) {
  test(`file mutation context: current ${action} completion does not clear a newer clipboard object for the same path`, async t => {
    const response = Promise.withResolvers()
    const h = fileMutationHarness(t, () => response.promise)
    h.store.setFileClipboard('cut', h.entry)
    const work = h.mutate(action)
    h.store.setFileClipboard('copy', h.entry)
    response.resolve({ operationId: 'original-operation', kind: `file.${action}`, state: 'succeeded', seq: 1 })
    await work
    assert.equal(h.store.operations[0]?.operationId, 'original-operation')
    assert.equal(h.store.fileClipboard?.mode, 'copy')
  })
}

test('file mutation APIs forward the captured context and unchanged idempotency keys', async t => {
  const h = runtimeContextHarness(t, () => ({}))
  const context = api.captureDesktopRequestContext()
  h.replace()
  await api.createRemoteEntry('old-desktop', 'old-connection', { directory: '/source', name: 'new.txt', kind: 'file' }, 'create-key', context)
  await api.deleteRemoteEntry('old-desktop', 'old-connection', { path: '/source/file.txt' }, 'delete-key', context)
  await api.transferRemoteEntry('old-desktop', 'old-connection', { sourcePath: '/source/file.txt', targetDirectory: '/target', mode: 'cut' }, 'transfer-key', context)
  assert.deepEqual(h.requests.map(request => request.headers['Idempotency-Key']), ['create-key', 'delete-key', 'transfer-key'])
  assert.equal(h.replacementRequests.length, 0)
})

for (const action of ['cancel', 'snapshot', 'snapshot-error']) {
  test(`task snapshot context: late ${action} cannot update a replacement account with matching IDs`, async t => {
    const response = Promise.withResolvers()
    const h = fileMutationHarness(t, () => response.promise)
    const work = action === 'cancel' ? h.store.cancelTaskOperation('original-operation') : h.store.refreshOperations()
    const settled = action === 'snapshot-error' ? assert.rejects(work, /original snapshot failure/) : work
    h.replace()
    h.store.operationsSyncError = 'replacement status'
    if (action === 'snapshot-error') response.reject(new Error('original snapshot failure'))
    else if (action === 'cancel') response.resolve({ operationId: 'original-operation', state: 'cancelled', seq: 1 })
    else response.resolve({ items: [{ operationId: 'original-operation', state: 'running', seq: 1 }] })
    await settled
    assert.equal(h.store.operations.length, 0)
    assert.equal(h.store.operationsSyncError, 'replacement status')
    assert.equal(h.replacementRequests.length, 0)
  })

  test(`task snapshot context: current ${action} keeps normal task and error feedback`, async t => {
    const h = fileMutationHarness(t, () => {
      if (action === 'snapshot-error') throw new Error('current snapshot failure')
      const operation = { operationId: 'original-operation', state: 'cancelled', seq: 1 }
      return action === 'cancel' ? operation : { items: [operation] }
    })
    h.store.operationsSyncError = 'old status'
    if (action === 'snapshot-error') {
      await assert.rejects(h.store.refreshOperations(), /current snapshot failure/)
      assert.match(h.store.operationsSyncError, /current snapshot failure/)
    } else {
      if (action === 'cancel') await h.store.cancelTaskOperation('original-operation')
      else await h.store.refreshOperations()
      assert.equal(h.store.operations[0]?.operationId, 'original-operation')
      if (action === 'snapshot') assert.equal(h.store.operationsSyncError, '')
    }
    assert.equal(h.requests.length, 1)
  })
}

test('task snapshot API retains its explicit context for a paginated snapshot', async t => {
  const h = runtimeContextHarness(t, () => ({ items: [], nextCursor: null }))
  const context = api.captureDesktopRequestContext()
  h.replace()
  await api.listOperations('old-desktop', { connectionId: 'old-connection', cursor: 'page', limit: 200 }, context)
  assert.equal(h.requests.length, 1)
  assert.match(h.requests[0].path, /connectionId=old-connection&cursor=page&limit=200/)
  assert.equal(h.replacementRequests.length, 0)
})

test('system task context: answering an older challenge cannot clear a replacement object reusing its challenge ID', async t => {
  const response = Promise.withResolvers()
  const h = fileMutationHarness(t, () => response.promise)
  h.store.activeChallenge = { challengeId: 'same-challenge', operationId: 'pairing-operation', deviceId: 'original-device' }
  const work = h.store.respondToActiveChallenge('accept', '123456')
  h.store.activeChallenge = { challengeId: 'same-challenge', operationId: 'pairing-operation', deviceId: 'replacement-device' }
  response.resolve({ operationId: 'pairing-operation', kind: 'bluetooth.pair', state: 'running', seq: 1 })
  await work
  assert.equal(h.store.activeChallenge?.deviceId, 'replacement-device')
  assert.equal(h.store.operations[0]?.operationId, 'pairing-operation')
})

test('runtime context: local control keeps business ready, input ordering and ACK without website renewal or page heartbeat', async t => {
  const refreshBefore = globalThis.__desktopRefreshCalls || 0
  const h = runtimeContextHarness(t, async () => ({ ticket: 'local-ticket' }))
  const pending = h.runtime.ensureWebSocketConnected()
  await new Promise(resolve => setImmediate(resolve))
  h.frame({ v: 1, type: 'ready', seq: 1, payload: {} })
  await pending
  h.runtime.setTerminalLimits('old-connection', 1024, 1024)
  h.runtime.sendTerminalInput('old-connection', 'pty', '中文')
  h.runtime.sendTerminalAck('old-connection', 'pty', 2, 6)
  h.frame({ v: 1, type: 'auth.expiring', seq: 2, payload: {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(globalThis.__desktopRefreshCalls || 0, refreshBefore)
  assert.equal(Boolean(h.runtime.heartbeatTimer), false)
  assert.deepEqual(h.events.map(frame => frame.type), ['terminal.input', 'terminal.ack'])
  assert.equal(h.events[0].payload.inputSeq, 1)
  assert.equal(h.events[1].payload.processedBytes, 6)
  const before = h.events.length
  h.replace()
  h.frame({ v: 1, type: 'ready', seq: 3, payload: {} })
  assert.throws(() => h.runtime.sendTerminalInput('old-connection', 'pty', 'stale'), /控制连接不可用/)
  assert.equal(h.events.length, before)
})

function localLifecycleHarness(t, { failCreate = false, delayOpen = false, failClose = false, delayDownloadCancel = false } = {}) {
  const old = { window: globalThis.window, chrome: globalThis.chrome, config: globalThis.__DESKTOP_LOCAL_CONFIG__, ensure: sharedDesktopRuntime.ensureWebSocketConnected }
  const origin = 'https://ssh.chery.invalid'
  globalThis.window = { location: { origin } }
  globalThis.__DESKTOP_LOCAL_CONFIG__ = { bridgeVersion: 1, extensionId: 'a'.repeat(32), allowedWebOrigins: [origin], defaultPort: 17863, websiteUrl: `${origin}/desktop` }
  const sent = [], ports = []
  let openReply, downloadCancelReply
  const event = () => {
    const listeners = new Set()
    return { addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener), emit: value => { for (const listener of listeners) listener(value) } }
  }
  globalThis.chrome = { runtime: { connect() {
    const port = { onMessage: event(), onDisconnect: event(), disconnect() { this.disconnected = true }, postMessage(message) {
      sent.push(message)
      const reply = (type, payload) => queueMicrotask(() => port.onMessage.emit({ ...message, pageContextId: `page-${ports.length}`, type, payload }))
      if (message.type === 'hello') reply('hello.result', { pageContextId: `page-${ports.length}`, extensionVersion: '0.1.0', runtime: { state: 'ready', version: '0.1.0', coreRevision: 'revision', instanceId: 'instance', bootId: 'boot' }, capabilities: ['http', 'websocket', 'arraybuffer', 'native-download', 'response-ack'], limits: {} })
      if (message.type === 'session.open') {
        const open = () => reply('session.open.result', { ownerScope: 'local:pair', expiresAt: Date.now() + 600000 })
        if (delayOpen) openReply = open
        else open()
      }
      if (message.type === 'session.close') reply(failClose ? 'bridge.error' : 'session.close.result', failClose ? { code: 'LOCAL_CLOSE_UNCONFIRMED', message: '未确认关闭' } : { closed: true })
      if (message.type === 'download.cancel') {
        const finish = () => reply('download.cancel.result', { cancelled: true })
        if (delayDownloadCancel) downloadCancelReply = finish
        else finish()
      }
      if (message.type === 'http.request') {
        const create = message.payload.path === '/api/desktop/desktops'
        reply('http.response', { status: create && failCreate ? 503 : 200, headers: {}, bodyKind: 'json', body: {
          status: !(create && failCreate), msg: 'fixture', data: create ? failCreate ? { code: 'LOCAL_STARTING' } : { desktopId: 'local-desktop', ownerUserId: 'local:pair' } : { items: [] }
        } })
      }
    } }
    ports.push(port)
    return port
  } } }
  sharedDesktopRuntime.ensureWebSocketConnected = async () => {}
  setActivePinia(createPinia())
  const store = useDesktopStore()
  store.connectionMethod = 'local-extension'
  t.after(async () => {
    await store.shutdownDesktopInstance()
    store.$dispose()
    globalThis.window = old.window; globalThis.chrome = old.chrome; globalThis.__DESKTOP_LOCAL_CONFIG__ = old.config
    sharedDesktopRuntime.ensureWebSocketConnected = old.ensure
    api.clearDesktopIdentity()
  })
  return { store, sent, ports, replyOpen: () => openReply?.(), replyDownloadCancel: () => downloadCancelReply?.() }
}

test('local lifecycle: failed initialization releases its session and next attempt creates a fresh transport', async t => {
  const h = localLifecycleHarness(t, { failCreate: true })
  await assert.rejects(h.store.ensureConnectionManagerInitialized(), { code: 'LOCAL_STARTING' })
  assert.equal(h.store.desktopId, null)
  assert.equal(h.store.authMode, null)
  assert.equal(h.store.initializing, false)
  assert.equal(api.getDesktopAuthMode(), 'account')
  assert.equal(h.ports[0].disconnected, true)
  await assert.rejects(h.store.ensureConnectionManagerInitialized(), { code: 'LOCAL_STARTING' })
  assert.equal(h.ports.length, 2)
  assert.equal(h.sent.filter(message => message.type === 'session.close').length, 2)
})

test('local lifecycle: website identity change during preparation cannot create an old desktop', async t => {
  const h = localLifecycleHarness(t, { delayOpen: true })
  const initialization = h.store.ensureConnectionManagerInitialized()
  const rejected = assert.rejects(initialization)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.sent.some(message => message.type === 'session.open'), true)
  useUserInfoStore().clearUserInfo()
  h.replyOpen()
  await rejected
  assert.equal(h.store.desktopId, null)
  assert.equal(h.store.authMode, null)
  assert.equal(h.sent.some(message => message.type === 'http.request'), false)
  assert.equal(h.ports[0].disconnected, true)
})

test('local lifecycle: unconfirmed session close leaves the selected transport unchanged and unlocks the guard', async t => {
  const h = localLifecycleHarness(t, { failClose: true })
  await h.store.ensureConnectionManagerInitialized()
  await assert.rejects(h.store.switchConnectionMethod('cloud'), { code: 'LOCAL_CLOSE_UNCONFIRMED' })
  assert.equal(h.store.connectionMethod, 'local-extension')
  assert.equal(h.store.closePending, false)
  assert.match(h.store.identityError, /关闭结果未确认/)
})

for (const replace of [false, true]) {
  test(`task snapshot context: browser download cancellation ${replace ? 'does not refresh through a replacement identity' : 'refreshes its current owner after completion'}`, async t => {
    const h = localLifecycleHarness(t, { delayDownloadCancel: true })
    await h.store.ensureConnectionManagerInitialized()
    h.store.upsertOperation({ operationId: 'download-operation', kind: 'file.download', state: 'running', seq: 1 })
    h.store.operationsSyncError = 'status before cancellation'
    const work = h.store.cancelTaskOperation('download-operation')
    assert.equal(h.sent.filter(message => message.type === 'download.cancel').length, 1)
    const before = h.sent.filter(message => message.type === 'http.request').length
    let replacementRequests = 0
    if (replace) {
      api.setDesktopIdentity('local', undefined, { kind: 'local-extension', request: async () => {
        replacementRequests++
        return { status: 200, bodyKind: 'json', body: { status: true, data: { items: [] } } }
      } })
      api.setDesktopRequestContext(h.store.desktopId, 'local:replacement')
    }
    h.replyDownloadCancel()
    await work
    assert.equal(replacementRequests, 0)
    assert.equal(h.sent.filter(message => message.type === 'http.request').length - before, replace ? 0 : 1)
    assert.equal(h.store.operationsSyncError, replace ? 'status before cancellation' : '')
  })
}

test('runtime context: closing while awaiting business ready rejects immediately and permits a new connection', async t => {
  const h = runtimeContextHarness(t, async () => ({ ticket: 'local-ticket' }))
  const pending = h.runtime.ensureWebSocketConnected()
  const rejected = assert.rejects(pending, /桌面连接已关闭/)
  await new Promise(resolve => setImmediate(resolve))
  h.replace()
  await rejected
  const next = h.runtime.ensureWebSocketConnected()
  await assert.rejects(next, /old request reached new transport/)
  assert.equal(h.replacementRequests.length, 1)
})

function uploadHarness(t) {
  const previous = { fetch: globalThis.fetch, upload: sharedDesktopRuntime.uploadFileInChunks }
  const store = desktopStore()
  const uploads = useDesktopUploadsStore()
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return Response.json({ status: false, data: { code: 'RESOURCE_NOT_FOUND' }, msg: 'not found' }, { status: 404 })
  }
  const target = { desktopId: 'd', connectionId: 'c', directory: '/original' }
  const op = (state, seq = 1) => ({ operationId: 'upload-op', connectionId: 'c', kind: 'file.upload', state, seq, cancellable: state === 'transferring' })
  const options = { isCurrent: item => item.connectionId === store.activeConnection?.connectionId,
    confirmLarge: async () => true, resolveConflict: async () => null, onOperationUpdated: store.upsertOperation }
  t.after(() => { uploads.clear(); globalThis.fetch = previous.fetch; sharedDesktopRuntime.uploadFileInChunks = previous.upload })
  return { store, uploads, calls, target, options, op }
}

test('uploads enqueue without network, keep the original target after navigation/window close, start explicitly and auto-remove on success', async t => {
  const h = uploadHarness(t)
  h.uploads.enqueue([new File(['abc'], 'local.txt')], h.target)
  h.target.directory = '/later-navigation'
  assert.equal(h.calls.length, 0)
  assert.equal(h.uploads.items[0].directory, '/original')
  assert.equal(h.store.collectCloseGuards().some(item => item.kind === 'pending-upload'), true)
  const win = h.store.openAppWindow('files')
  assert.equal(h.store.collectCloseGuards(win.windowId).length, 0)
  await h.store.requestCloseWindow(win.windowId)
  assert.equal(h.uploads.items.length, 1)
  let progressedBytes = 0
  sharedDesktopRuntime.uploadFileInChunks = async options => {
    assert.equal(options.directory, '/original')
    assert.equal(api.isDesktopRequestContextCurrent(options.context), true)
    options.onOperationUpdated(h.op('transferring'))
    options.onProgress(3)
    progressedBytes = h.uploads.items[0].confirmedBytes
    const result = h.op('succeeded', 2)
    options.onOperationUpdated(result)
    return result
  }
  await h.uploads.start(h.options)
  assert.equal(progressedBytes, 3)
  assert.equal(h.calls.length, 1) // Only the explicit-start stat check.
  assert.equal(h.uploads.items.length, 0)
  assert.equal(h.uploads.visible, false)
})

test('large upload is stopped before stat/create and removed; new files added during a batch wait for another explicit start', async t => {
  const h = uploadHarness(t)
  h.uploads.enqueue([{ name: 'large.bin', size: UPLOAD_WARNING_BYTES + 1 }], h.target)
  let confirmations = 0
  await h.uploads.start({ ...h.options, confirmLarge: async () => { confirmations++; h.uploads.enqueue([new File(['b'], 'later.txt')], h.target); return false } })
  assert.equal(confirmations, 1)
  assert.equal(h.calls.length, 0)
  assert.equal(h.uploads.items.length, 1)
  assert.equal(h.uploads.items[0].name, 'later.txt')
  assert.equal(h.uploads.items[0].state, 'pending')
  assert.equal(h.uploads.visible, true)
  h.uploads.remove(h.uploads.items[0].id)
  assert.equal(h.uploads.items.length, 0)
  assert.equal(h.uploads.visible, false)
  assert.equal(h.calls.length, 0)
})

test('queue protects preparation/commit, ignores older operation events and removes the item once succeeded', async t => {
  const h = uploadHarness(t)
  h.uploads.enqueue([new File(['abc'], 'local.txt')], h.target)
  sharedDesktopRuntime.uploadFileInChunks = async options => {
    h.store.upsertOperation(h.op('committing', 4)) // WebSocket beats create response.
    options.onOperationUpdated(h.op('transferring', 1))
    options.onProgress(3)
    return h.op('committing', 4)
  }
  await h.uploads.start(h.options)
  assert.equal(h.uploads.items[0].operation.state, 'committing')
  assert.equal(h.uploads.items[0].state, 'uploading')
  assert.equal(h.store.collectCloseGuards().some(item => item.kind === 'active-transfer'), true)
  h.store.upsertOperation(h.op('succeeded', 5))
  h.store.upsertOperation(h.op('transferring', 2))
  assert.equal(h.uploads.items.length, 0)
  assert.equal(h.uploads.visible, false)
  assert.equal(h.store.operations[0].seq, 5)
})

test('queue invalidation frees local files and prevents old-target or late async uploads from being revived', async t => {
  const h = uploadHarness(t)
  h.uploads.enqueue([{ name: 'large.bin', size: UPLOAD_WARNING_BYTES + 1 }], h.target)
  let release
  const confirmation = new Promise(resolve => { release = resolve })
  const starting = h.uploads.start({ ...h.options, confirmLarge: () => confirmation })
  assert.equal(h.store.collectCloseGuards().some(item => item.kind === 'active-transfer'), true)
  h.uploads.invalidate()
  release(true)
  await starting
  assert.equal(h.calls.length, 0)
  assert.equal(h.uploads.items[0].state, 'error')
  assert.equal(h.uploads.running, false)
  h.uploads.clear()
  assert.equal(h.uploads.items.length, 0)
  h.uploads.enqueue([{ name: 'large-again.bin', size: UPLOAD_WARNING_BYTES + 1 }], h.target)
  const declining = h.uploads.start({ ...h.options, confirmLarge: () => new Promise(resolve => { release = resolve }) })
  h.uploads.invalidate()
  release(false)
  await declining
  assert.equal(h.uploads.items[0].state, 'error')
  assert.equal(h.calls.length, 0)
})

for (const phase of ['enqueue', 'large confirmation', 'conflict confirmation']) {
  test(`upload queue identity: replacement at ${phase} cannot use matching resource IDs to adopt a selected file`, async t => {
    const h = uploadHarness(t)
    const requests = [], replacementRequests = [], uploads = []
    const transport = { kind: 'local-extension', ownsHeartbeat: true, prepare: async () => ({}), release: async () => {},
      request: async (path, options) => {
        requests.push({ path, options })
        return { status: 200, headers: new Headers(), bodyKind: 'json', body: { status: true, data: phase === 'conflict confirmation' ? { path: '/original/file', version: 'version-A' } : null } }
      } }
    api.setDesktopIdentity('local', undefined, transport)
    api.setDesktopRequestContext('d', 'local:account-A')
    t.after(() => api.clearDesktopIdentity())
    h.uploads.enqueue([phase === 'large confirmation' ? { name: 'file', size: UPLOAD_WARNING_BYTES + 1 } : new File(['private source'], 'file')], h.target)
    const id = h.uploads.items[0].id
    sharedDesktopRuntime.uploadFileInChunks = async options => { uploads.push(options); return h.op('succeeded') }
    let release, enter
    const waiting = new Promise(resolve => { enter = resolve })
    const confirmation = new Promise(resolve => { release = resolve })
    const confirm = () => { enter(); return confirmation }
    const replace = () => {
      api.setDesktopIdentity('local', undefined, { ...transport, request: async (...args) => { replacementRequests.push(args); return { status: 200, bodyKind: 'json', body: { status: true, data: null } } } })
      api.setDesktopRequestContext('d', 'local:account-B')
    }
    if (phase === 'enqueue') replace()
    const work = h.uploads.start({ ...h.options, confirmLarge: confirm, resolveConflict: confirm })
    if (phase !== 'enqueue') { await waiting; replace(); release(phase === 'conflict confirmation' ? 'replace' : true) }
    await work
    assert.equal(replacementRequests.length, 0)
    assert.equal(uploads.length, 0)
    assert.equal(requests.length, phase === 'conflict confirmation' ? 1 : 0)
    assert.equal(h.uploads.canRetry(id), false)
    assert.equal(h.uploads.items[0].state, 'error')
  })
}

test('a terminal upload event stays authoritative when local cancellation or a lost response arrives later, and failed items can be retried or cleared', async t => {
  const h = uploadHarness(t)
  for (const state of ['succeeded', 'cancelled']) {
    h.uploads.clear()
    h.uploads.enqueue([new File(['abc'], 'local.txt')], h.target)
    sharedDesktopRuntime.uploadFileInChunks = async options => {
      options.onOperationUpdated(h.op('transferring', 1))
      h.store.upsertOperation(h.op(state, state === 'succeeded' ? 5 : 6))
      assert.equal(options.shouldContinue(), false)
      throw new DOMException('local request aborted after terminal event', 'AbortError')
    }
    await h.uploads.start(h.options)
    assert.equal(h.uploads.items.length, 0)
    assert.equal(h.uploads.visible, false)
    assert.equal(h.store.operations[0].state, state)
  }

  // Failed upload stays in failedItems, retains source File for retry, and clearFailed closes panel
  h.uploads.clear()
  h.uploads.enqueue([new File(['retry-data'], 'fail.txt')], h.target)
  sharedDesktopRuntime.uploadFileInChunks = async () => {
    throw new Error('network failed')
  }
  await h.uploads.start(h.options)
  assert.equal(h.uploads.items.length, 1)
  assert.equal(h.uploads.items[0].state, 'error')
  assert.equal(h.uploads.visible, true)
  assert.equal(h.uploads.canRetry(h.uploads.items[0].id), true)
  assert.equal(h.uploads.retryFailed(h.uploads.items[0].id), true)
  assert.equal(h.uploads.items[0].state, 'pending')

  // Fail again and clearFailed
  await h.uploads.start(h.options)
  assert.equal(h.uploads.items[0].state, 'error')
  h.uploads.clearFailed()
  assert.equal(h.uploads.items.length, 0)
  assert.equal(h.uploads.visible, false)
})

test('changing the connection invalidates the queue and ignores an earlier upload callback', async t => {
  const h = uploadHarness(t)
  h.uploads.enqueue([new File(['abc'], 'local.txt')], h.target)
  let release
  sharedDesktopRuntime.uploadFileInChunks = options => new Promise(resolve => {
    release = () => { options.onOperationUpdated(h.op('succeeded', 9)); resolve(h.op('succeeded', 9)) }
  })
  const starting = h.uploads.start(h.options)
  await new Promise(resolve => setImmediate(resolve))
  h.store.$patch({ activeConnection: { ...h.store.activeConnection, connectionId: 'another-target' } })
  release()
  await starting
  assert.equal(h.uploads.items[0].state, 'error')
  assert.equal(h.uploads.items[0].connectionId, 'c')
  assert.equal(Boolean(h.uploads.items[0].operation), false)
  assert.equal(h.store.operations.length, 0)
})

test('create API uses explicit idempotency, and local close guards cover the request before operation events arrive', async t => {
  const h = uploadHarness(t)
  let release
  globalThis.fetch = (url, options) => new Promise(resolve => { h.calls.push({ url, options }); release = resolve })
  const creating = h.store.createFileEntry('file-window', { directory: '/original', name: 'new.txt', kind: 'file' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.store.collectCloseGuards('file-window').some(item => item.kind === 'active-file-write'), true)
  assert.equal(h.store.collectCloseGuards('other-window').length, 0)
  assert.equal(new Headers(h.calls[0].options.headers).has('idempotency-key'), true)
  assert.match(h.calls[0].url, /connections\/c\/files\/entries$/)
  release(Response.json({ status: true, data: { operationId: 'create-op', kind: 'file.create', state: 'unknown', seq: 1, result: { path: '/original/new.txt' } } }))
  assert.equal((await creating).state, 'unknown')
  assert.equal(h.store.collectCloseGuards('file-window').length, 0)
  assert.equal(h.store.operations[0].state, 'unknown')
})

test('ordinary app launch reuses the most recent instance while explicit new preserves old state', () => {
  const store = desktopStore()
  const first = store.openAppWindow('terminal')
  const second = store.openAppWindow('terminal', {}, true)
  store.setWindowTerminal(first.windowId, 'pty-one')
  assert.equal(store.windows.length, 2)
  assert.equal(store.openAppWindow('terminal').windowId, second.windowId)
  store.minimizeWindow(first.windowId)
  store.focusWindow(first.windowId)
  assert.equal(store.windows[0].payload.terminalId, 'pty-one')
  assert.equal(store.openAppWindow('terminal').windowId, first.windowId)
})

test('properties and image windows reuse only within their own tool and connection', () => {
  const store = desktopStore()
  const properties = store.openAppWindow('properties', { path: '/image.png' })
  const image = store.openAppWindow('viewer', { path: '/image.png' })
  assert.equal(properties.windowId !== image.windowId, true)
  assert.equal(properties.rect.width, 420)
  assert.equal(properties.rect.height, 560)
  assert.equal(store.openAppWindow('properties', { path: '/image.png' }).windowId, properties.windowId)
  assert.equal(store.openAppWindow('viewer', { path: '/image.png' }).windowId, image.windowId)
  store.$patch({ activeConnection: { ...store.activeConnection, connectionId: 'new-connection' } })
  assert.equal(store.openAppWindow('properties', { path: '/image.png' }).windowId !== properties.windowId, true)
  assert.equal(store.openAppWindow('viewer', { path: '/image.png' }).windowId !== image.windowId, true)
})

test('editor creates untitled documents and updates their saved paths', () => {
  const store = desktopStore()
  const editor = store.openAppWindow('editor')
  assert.equal(editor.documents.length, 1)
  assert.equal(editor.documents[0].path, '')
  const second = store.createUntitledEditorDocument(editor.windowId)
  assert.equal(editor.documents.length, 2)
  assert.equal(editor.activeDocumentId, second.id)
  store.updateEditorDocumentPath(editor.windowId, second.id, '/home/ubuntu/note.txt')
  assert.equal(second.path, '/home/ubuntu/note.txt')
  assert.equal(second.untitled, false)
  assert.equal(editor.subtitle, '/home/ubuntu/note.txt')
})

test('editor tabs reuse a dirty same-path document and close independently without dropping other drafts', async (t) => {
  const store = desktopStore()
  t.after(() => registerCloseConfirmationHandler(null))
  const editor = store.openAppWindow('editor', { path: '/one.txt' })
  const first = editor.documents[0]
  store.setEditorDocumentDirty(editor.windowId, first.id, { dirty: true, saveHandler: async () => false })
  store.openAppWindow('editor', { path: '/two.txt' })
  store.openAppWindow('editor', { path: '/one.txt' })
  assert.equal(store.windows.length, 1)
  assert.equal(store.windows[0].documents.length, 2)
  assert.equal(store.windows[0].activeDocumentId, first.id)
  assert.equal(store.collectCloseGuards().filter((item) => item.kind === 'dirty-editor').length, 1)
  registerCloseConfirmationHandler(async ({ items }) => {
    assert.equal(items.length, 1)
    assert.equal(await items[0].onSaveAndContinue(), false)
    return { allowed: false, action: 'cancelled' }
  })
  assert.equal(await store.requestCloseDocument(editor.windowId, first.id), false)
  assert.equal(store.windows[0].documents.length, 2)
  registerCloseConfirmationHandler(async () => ({ allowed: true, action: 'proceed' }))
  assert.equal(await store.requestCloseDocument(editor.windowId, first.id), true)
  assert.equal(store.windows[0].documents[0].path, '/two.txt')
  assert.equal(store.windows[0].dirty, false)
})

test('closing freezes app creation and concurrent close requests; cancellation restores the workspace', async (t) => {
  const store = desktopStore()
  t.after(() => registerCloseConfirmationHandler(null))
  const editor = store.openAppWindow('editor', { path: '/draft' })
  store.setEditorDocumentDirty(editor.windowId, editor.documents[0].id, { dirty: true, saveHandler: async () => false })
  let finish;
  registerCloseConfirmationHandler(() => new Promise((resolve) => { finish = resolve }))
  const closing = store.requestCloseWindow(editor.windowId)
  assert.equal(store.closePending, true)
  assert.throws(() => store.openAppWindow('files'), /关闭/)
  assert.equal(await store.requestCloseWindow(editor.windowId), false)
  finish({ allowed: false, action: 'cancelled' })
  assert.equal(await closing, false)
  assert.equal(store.closePending, false)
  assert.equal(store.windows[0].dirty, true)
})

for (const action of ['document', 'window', 'leave']) {
  test(`window close context: an old ${action} confirmation cannot discard retained drafts or unlock a replacement guard`, async t => {
    const h = fileMutationHarness(t, () => ({}))
    const editor = h.store.openAppWindow('editor', { path: '/draft' })
    const documentId = editor.documents[0].id
    h.store.setEditorDocumentDirty(editor.windowId, documentId, { dirty: true, saveHandler: async () => false })
    const confirmation = Promise.withResolvers()
    registerCloseConfirmationHandler(() => confirmation.promise)
    t.after(() => registerCloseConfirmationHandler(null))
    const work = action === 'document' ? h.store.requestCloseDocument(editor.windowId, documentId)
      : action === 'window' ? h.store.requestCloseWindow(editor.windowId) : h.store.confirmBeforeDesktopLeave('logout')
    h.replace()
    h.store.closePending = true
    confirmation.resolve({ allowed: true, action: 'proceed' })
    assert.equal(await work, false)
    assert.equal(h.store.windows.length, 1)
    assert.equal(h.store.windows[0].documents[0]?.id, documentId)
    assert.equal(h.store.windows[0].documents[0]?.dirty, true)
    assert.equal(h.store.closePending, true)
    assert.equal(h.requests.length + h.replacementRequests.length, 0)
  })
}

test('window close context: a stale terminal confirmation cannot send a close through replacement credentials', async t => {
  const h = fileMutationHarness(t, () => ({}))
  const terminal = h.store.openAppWindow('terminal', { terminalId: 'same-terminal' })
  h.store.registerTerminal({ terminalId: 'same-terminal', connectionId: 'old-connection', state: 'ready' })
  const confirmation = Promise.withResolvers()
  registerCloseConfirmationHandler(() => confirmation.promise)
  t.after(() => registerCloseConfirmationHandler(null))
  const work = h.store.requestCloseWindow(terminal.windowId)
  h.replace()
  confirmation.resolve({ allowed: true, action: 'proceed' })
  assert.equal(await work, false)
  assert.equal(h.requests.length + h.replacementRequests.length, 0)
  assert.equal(h.store.windows.length, 1)
})

test('window close context: a late PTY close cannot remove a retained window or unlock a replacement guard', async t => {
  const response = Promise.withResolvers()
  const h = fileMutationHarness(t, () => response.promise)
  const terminal = h.store.openAppWindow('terminal', { terminalId: 'same-terminal' })
  const work = h.store.requestCloseWindow(terminal.windowId, true)
  assert.equal(h.requests.length, 1)
  h.replace()
  h.store.closePending = true
  response.resolve({ closed: true, terminalId: 'same-terminal' })
  assert.equal(await work, false)
  assert.equal(h.store.windows.length, 1)
  assert.equal(h.store.closePending, true)
  assert.equal(h.replacementRequests.length, 0)
})

test('window close context: a current terminal close still releases its PTY before removing the window', async t => {
  const response = Promise.withResolvers()
  const h = fileMutationHarness(t, () => response.promise)
  const terminal = h.store.openAppWindow('terminal', { terminalId: 'current-terminal' })
  const work = h.store.requestCloseWindow(terminal.windowId, true)
  assert.equal(h.store.windows.length, 1)
  response.resolve({ closed: true, terminalId: 'current-terminal' })
  assert.equal(await work, true)
  assert.equal(h.store.windows.length, 0)
  assert.equal(h.store.closePending, false)
  assert.match(h.requests[0].path, /\/terminals\/current-terminal$/)
})

test('window close context: an old terminal history window never closes a matching PTY on a newer connection', async t => {
  const h = fileMutationHarness(t, () => ({}))
  const terminal = h.store.openAppWindow('terminal', { terminalId: 'reused-terminal-id' })
  h.store.activeConnection = { ...h.store.activeConnection, connectionId: 'replacement-connection' }
  assert.equal(await h.store.requestCloseWindow(terminal.windowId, true), true)
  assert.equal(h.requests.length, 0)
  assert.equal(h.store.windows.length, 0)
})

test('window close context: passive access revocation keeps a draft despite an older discard confirmation', async t => {
  const h = fileMutationHarness(t, () => ({}))
  const editor = h.store.openAppWindow('editor', { path: '/draft' })
  const doc = editor.documents[0]
  h.store.setEditorDocumentDirty(editor.windowId, doc.id, { dirty: true, saveHandler: async () => false })
  const confirmation = Promise.withResolvers()
  registerCloseConfirmationHandler(() => confirmation.promise)
  t.after(() => registerCloseConfirmationHandler(null))
  const work = h.store.requestCloseDocument(editor.windowId, doc.id)
  h.store.invalidateDesktopAccess('revoked')
  assert.equal(h.store.closePending, false)
  confirmation.resolve({ allowed: true, action: 'proceed' })
  assert.equal(await work, false)
  assert.equal(h.store.windows[0]?.documents[0]?.dirty, true)
  assert.equal(h.requests.length, 0)
})

test('same target reconnection reuses the draft without silently rebinding it to a new SSH connection', () => {
  const store = desktopStore()
  const editor = store.openAppWindow('editor', { path: '/draft' })
  const id = editor.documents[0].id
  store.setEditorDocumentDirty(editor.windowId, id, { dirty: true, saveHandler: async () => false })
  store.$patch({ activeConnection: { ...store.activeConnection, connectionId: 'new' } })
  store.openAppWindow('editor', { path: '/draft' })
  assert.equal(store.windows[0].documents.length, 1)
  assert.equal(store.windows[0].documents[0].connectionId, 'c')
  store.bindRecoveredEditor(editor.windowId, 'new', id)
  assert.equal(store.windows[0].documents[0].connectionId, 'new')
  assert.equal(store.windows[0].documents[0].dirty, true)
})

test('window snapping and narrow presentation preserve the desktop rectangle', () => {
  const store = desktopStore()
  store.updateViewportBounds({ width: 1440, height: 900 })
  const win = store.openAppWindow('terminal')
  const original = { ...win.rect }
  assert.equal(store.snapWindow(win.windowId, 'right'), true)
  assert.equal(store.windows[0].rect.x, 720)
  store.minimizeWindow(win.windowId)
  store.focusWindow(win.windowId)
  assert.equal(store.windows[0].state, 'snapped-right')
  store.toggleMaximizeWindow(win.windowId)
  assert.deepEqual(store.windows[0].rect, original)
  store.updateViewportBounds({ width: 390, height: 500 })
  assert.deepEqual(store.windows[0].rect, original)
  assert.equal(store.snapWindow(win.windowId, 'left'), false)
  assert.equal(snappedWindowRect('left', { width: 900, height: 500, topReserved: 44, bottomReserved: 68 }, { minWidth: 480, minHeight: 360 }), null)
})

test('logout clears drafts, profiles and pending guards without blocking forced navigation', async (t) => {
  const store = desktopStore()
  const oldFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ status: true, data: {}, msg: 'ok' })
  t.after(() => { globalThis.fetch = oldFetch })
  store.openAppWindow('editor', { path: '/secret' })
  store.$patch({ profiles: [{ id: 'private-profile' }], closePending: true })
  useUserInfoStore().clearUserInfo()
  await store.shutdownDesktopInstance({ notifyServer: false })
  assert.equal(store.windows.length, 0)
  assert.equal(store.profiles.length, 0)
  assert.equal(await store.confirmBeforeDesktopLeave('route-leave'), true)
})

test('client input rejection does not consume sequence or silently queue shell input', (t) => {
  const old = globalThis.WebSocket
  globalThis.WebSocket = { OPEN: 1 }
  t.after(() => { globalThis.WebSocket = old })
  const runtime = new DesktopRuntime()
  const sent = []
  runtime.wsReady = true
  runtime.ws = { state: 'open', readyState: 1, bufferedAmount: 0, send: (data) => sent.push(JSON.parse(data)), close() {} }
  runtime.setTerminalLimits('c', 8, 1000)
  assert.throws(() => runtime.sendTerminalInput('c', 't', 'too much input'), /未发送/)
  runtime.sendTerminalInput('c', 't', '中')
  assert.equal(sent[0].payload.inputSeq, 1)
  runtime.ws.bufferedAmount = 9
  assert.throws(() => runtime.sendTerminalInput('c', 't', 'x'), /未发送/)
  runtime.ws.bufferedAmount = 0
  runtime.sendTerminalInput('c', 't', 'x')
  assert.equal(sent[1].payload.inputSeq, 2)
  runtime.dispose()
})

test('late WebSocket tickets cannot reopen a disposed desktop', async (t) => {
  const oldFetch = globalThis.fetch
  let respond
  globalThis.fetch = () => new Promise((resolve) => { respond = resolve })
  t.after(() => { globalThis.fetch = oldFetch })
  const runtime = new DesktopRuntime(); runtime.setDesktopId('d')
  const rejected = assert.rejects(runtime.ensureWebSocketConnected(), /已关闭/)
  await new Promise((resolve) => setImmediate(resolve))
  runtime.dispose()
  respond(Response.json({ status: true, data: { ticket: 'late' }, msg: 'ok' }))
  await rejected
})

test('reconnected control reloads task snapshots without overwriting newer event revisions', async (t) => {
  const original = { fetch: globalThis.fetch, ensure: sharedDesktopRuntime.ensureWebSocketConnected, onEvent: sharedDesktopRuntime.onEvent }
  let receive, snapshot, requests = 0
  sharedDesktopRuntime.ensureWebSocketConnected = async () => {}
  sharedDesktopRuntime.onEvent = (handler) => { receive = handler; return () => {} }
  globalThis.fetch = async (url) => {
    if (url === '/api/desktop/desktops') return Response.json({ status: true, data: { desktopId: 'snapshot-d', ownerUserId: 'u' } })
    if (url.includes('/operations')) {
      requests++
      if (requests > 1) return new Promise((resolve) => { snapshot = resolve })
      return Response.json({ status: true, data: { items: [{ operationId: 'op', seq: 1, state: 'transferring' }] } })
    }
    return Response.json({ status: true, data: { items: [] } })
  }
  setActivePinia(createPinia())
  const store = useDesktopStore()
  t.after(async () => {
    await store.shutdownDesktopInstance({ notifyServer: false })
    globalThis.fetch = original.fetch
    sharedDesktopRuntime.ensureWebSocketConnected = original.ensure
    sharedDesktopRuntime.onEvent = original.onEvent
  })
  await store.ensureDesktopInitialized()
  receive({ v: 1, type: 'ready', payload: {} })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests, 2)
  receive({ v: 1, type: 'operation.changed', payload: { operationId: 'op', seq: 3, state: 'interrupted' } })
  snapshot(Response.json({ status: true, data: { items: [{ operationId: 'op', seq: 2, state: 'transferring' }] } }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(store.operations[0].state, 'interrupted')
})

test('ready enters the desktop once, degradation does not hide windows, and cancelled ready cannot resurrect a connection', async (t) => {
  const original = { fetch: globalThis.fetch, ensure: sharedDesktopRuntime.ensureWebSocketConnected, onEvent: sharedDesktopRuntime.onEvent }
  let receive
  const target = { host: '192.168.1.20', port: 22, username: 'ubuntu' }
  const deletes = []
  sharedDesktopRuntime.ensureWebSocketConnected = async () => {}
  sharedDesktopRuntime.onEvent = handler => { receive = handler; return () => {} }
  globalThis.fetch = async (url, options) => {
    if (url === '/api/desktop/desktops') return Response.json({ status: true, data: { desktopId: 'p06-d', ownerUserId: 'u' } })
    if (options?.method === 'DELETE') {
      deletes.push(url)
      return Response.json({ status: true, data: url.includes('connection-attempts') ? { attemptId: 'a', state: 'connected', connectionId: 'c', target } : { connectionId: 'c', state: 'closed', target } })
    }
    return Response.json({ status: true, data: { items: [] } })
  }
  setActivePinia(createPinia())
  const store = useDesktopStore()
  t.after(async () => {
    await store.shutdownDesktopInstance({ notifyServer: false })
    globalThis.fetch = original.fetch
    sharedDesktopRuntime.ensureWebSocketConnected = original.ensure
    sharedDesktopRuntime.onEvent = original.onEvent
  })
  await store.ensureDesktopInitialized()
  receive({ type: 'connection.changed', payload: { connectionId: 'c', state: 'connected', target } })
  assert.equal(store.canEnterDesktopSession, true)
  assert.equal(store.homeVisible, true)
  const win = store.openAppWindow('files')
  receive({ type: 'connection.changed', payload: { connectionId: 'c', state: 'degraded', target } })
  assert.equal(store.homeVisible, false)
  assert.equal(store.focusedWindowId, win.windowId)
  store.activeAttempt = { attemptId: 'a', state: 'authenticating', target }
  await store.abortConnectionAttempt()
  assert.equal(store.activeConnection, null)
  assert.deepEqual(deletes, ['/api/desktop/connection-attempts/a', '/api/desktop/connections/c'])
  receive({ type: 'connection.changed', payload: { connectionId: 'c', state: 'connected', target } })
  assert.equal(store.activeConnection, null)
  assert.equal(store.windows.length, 1)
})

test('window geometry uses measured chrome and safety insets without changing saved narrow-screen rectangles', () => {
  const store = desktopStore()
  store.updateViewportBounds({ width: 1200, height: 800, topReserved: 64, bottomReserved: 94 })
  const win = store.openAppWindow('files')
  assert.ok(win.rect.y >= 64)
  assert.ok(win.rect.y + win.rect.height <= 706)
  const original = { ...win.rect }
  store.updateViewportBounds({ width: 390, height: 420, topReserved: 64, bottomReserved: 94 })
  assert.deepEqual(store.windows[0].rect, original)
  assert.equal(store.viewport.bottomReserved, 94)
})

test('desktop store clamps terminal font size, toggles hidden files preference, and separates tasks from diagnostics', () => {
  const store = desktopStore()
  assert.equal(store.terminalFontSize, 14)
  store.setTerminalFontSize(99)
  assert.equal(store.terminalFontSize, 28)
  store.setTerminalFontSize(4)
  assert.equal(store.terminalFontSize, 10)
  store.setTerminalFontSize(16)
  assert.equal(store.terminalFontSize, 16)

  assert.equal(store.filesShowHidden, false)
  store.setFilesShowHidden(true)
  assert.equal(store.filesShowHidden, true)

  const tasksWin = store.openAppWindow('tasks')
  const diagWin = store.openAppWindow('diagnostics')
  assert.notEqual(tasksWin.windowId, diagWin.windowId)
  assert.equal(tasksWin.title, '任务中心')
  assert.equal(diagWin.title, '环境诊断')
})

async function connectionFlow(t, account = true, { runtime = true } = {}) {
  const original = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, ensure: sharedDesktopRuntime.ensureWebSocketConnected, onEvent: sharedDesktopRuntime.onEvent }
  globalThis.__desktopHasTokens = account
  globalThis.__desktopSessionChanged = new Set()
  globalThis.__desktopTokenCleared = new Set()
  const storage = new Map()
  const calls = []
  let cloud = []
  const fixture = { storage, calls, receive: null, respond: null }
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
  sharedDesktopRuntime.ensureWebSocketConnected = async () => {}
  sharedDesktopRuntime.onEvent = handler => { fixture.receive = handler; return () => {} }
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method, body: options.body, headers: new Headers(options.headers) })
    const ok = data => Response.json({ status: true, data, msg: 'ok' })
    if (fixture.respond) { const response = await fixture.respond(url, options); if (response) return response }
    if (url.endsWith('/guest-session') && options.method === 'POST') return ok({ token: 'guest-token', expiresAt: Date.now() + 3600000 })
    if (url === '/api/desktop/desktops') return ok({ desktopId: 'flow-d', ownerUserId: account ? 'account-user' : 'guest-user' })
    if (url === '/api/desktop/profiles' && options.method === 'POST') { const value = JSON.parse(options.body); cloud.push({ ...value, label: value.label || `${value.username}@${value.host}`, id: `cloud-${cloud.length + 1}`, source: 'account' }); return ok(cloud.at(-1)) }
    if (url.startsWith('/api/desktop/profiles/') && options.method === 'PUT') { const id = url.split('/').at(-1); cloud = cloud.map(profile => profile.id === id ? { ...profile, ...JSON.parse(options.body) } : profile); return ok(cloud.find(profile => profile.id === id)) }
    if (url === '/api/desktop/profiles') return ok({ items: cloud })
    if (url.endsWith('/connection-attempts') && options.method === 'POST') return ok({ attemptId: 'flow-a', state: 'awaiting-password', target: JSON.parse(options.body) })
    if (url.endsWith('/connection-attempts/flow-a') && options.method === 'DELETE') return ok({ attemptId: 'flow-a', state: 'cancelled' })
    return ok({ items: [] })
  }
  setActivePinia(createPinia())
  fixture.store = useDesktopStore()
  fixture.user = useUserInfoStore()
  fixture.changeUser = id => {
    globalThis.__desktopHasTokens = Boolean(id)
    fixture.user.updateUserInfo(id ? { id, name: id } : undefined)
  }
  t.after(async () => {
    await fixture.store.shutdownDesktopInstance({ notifyServer: false })
    Object.assign(globalThis, { fetch: original.fetch, localStorage: original.localStorage })
    sharedDesktopRuntime.ensureWebSocketConnected = original.ensure
    sharedDesktopRuntime.onEvent = original.onEvent
    delete globalThis.__desktopHasTokens
    delete globalThis.__desktopSessionChanged
    delete globalThis.__desktopTokenCleared
  })
  if (runtime) await fixture.store.ensureConnectionManagerInitialized()
  return fixture
}

test('store context: late guest authentication cleans up with old credentials and cannot recache its password', async t => {
  const h = await connectionFlow(t, false)
  const target = { host: '192.168.1.30', port: 22, username: 'ubuntu' }
  await h.store.beginConnectionAttempt(target)
  let finish
  h.respond = url => url.endsWith('/authenticate') ? new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { attemptId: 'flow-a', state: 'connected', connectionId: 'old-connection', target } })) }) : null
  const authenticating = h.store.submitAttemptPassword('old-secret')
  const rejected = assert.rejects(authenticating, /连接操作已取消/)
  await new Promise(resolve => setImmediate(resolve))
  await h.store.shutdownDesktopInstance({ notifyServer: false })
  h.changeUser('replacement-user')
  await h.store.ensureConnectionManagerInitialized()
  h.store.activeAttempt = { attemptId: 'new-attempt', state: 'awaiting-password', target }
  h.store.activeConnection = { connectionId: 'new-connection', state: 'closed', target }
  finish(); await rejected
  assert.equal(h.store.activeAttempt.attemptId, 'new-attempt')
  assert.equal(h.store.authMode, 'account')
  assert.equal(await h.store.reconnectLastTarget(), 'needs-config')
  const cleanup = h.calls.find(call => call.url.endsWith('/connections/old-connection'))
  assert.equal(cleanup?.headers.get('Authorization'), 'Guest guest-token')
  assert.equal(cleanup?.headers.get('X-Desktop-ID'), 'flow-d')
  assert.doesNotMatch([...h.storage.values()].join(''), /old-secret/)
})

test('store context: shutdown frees old cancellation guards while late creation cannot unlock a new pending attempt', async t => {
  const h = await connectionFlow(t, false)
  let finishOld, finishNew, sequence = 0
  const target = { host: '192.168.1.30', port: 22, username: 'ubuntu' }
  h.respond = (url, options) => {
    if (url.endsWith('/connection-attempts') && options.method === 'POST') return new Promise(resolve => {
      const finish = id => resolve(Response.json({ status: true, data: { attemptId: id, state: 'awaiting-password', target } }))
      if (sequence++ === 0) finishOld = () => finish('old-attempt')
      else finishNew = () => finish('new-attempt')
    })
  }
  const oldStarting = h.store.beginConnectionAttempt(target)
  const oldRejected = assert.rejects(oldStarting, /连接操作已取消/)
  await new Promise(resolve => setImmediate(resolve))
  const oldCancelling = h.store.cancelPendingConnectionAttempt()
  await h.store.shutdownDesktopInstance({ notifyServer: false })
  await h.store.ensureConnectionManagerInitialized()
  const newStarting = h.store.beginConnectionAttempt(target)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(typeof finishNew, 'function')
  finishOld(); await oldRejected; await oldCancelling
  assert.equal(h.store.closePending, true)
  assert.equal(h.store.activeAttempt, null)
  finishNew(); await newStarting
  assert.equal(h.store.activeAttempt.attemptId, 'new-attempt')
  assert.equal(h.store.closePending, false)
  assert.equal(h.calls.filter(call => call.url.endsWith('/connection-attempts/old-attempt') && call.method === 'DELETE').length, 1)
})

test('store context: a late disconnect cannot clear the replacement connection or its windows', async t => {
  const h = await connectionFlow(t, false)
  const target = { host: '192.168.1.30', port: 22, username: 'ubuntu' }
  h.store.activeConnection = { connectionId: 'old-connection', state: 'connected', target }
  let finish
  h.respond = (url, options) => url.endsWith('/connections/old-connection') && options.method === 'DELETE'
    ? new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { closed: true } })) }) : null
  const disconnecting = h.store.disconnectCurrentTarget(true)
  await new Promise(resolve => setImmediate(resolve))
  await h.store.shutdownDesktopInstance({ notifyServer: false })
  await h.store.ensureConnectionManagerInitialized()
  h.store.activeConnection = { connectionId: 'replacement-connection', state: 'connected', target }
  const win = h.store.openAppWindow('files')
  finish()
  assert.equal(await disconnecting, false)
  assert.equal(h.store.activeConnection.connectionId, 'replacement-connection')
  assert.equal(h.store.windows[0].windowId, win.windowId)
})

test('store context: a late transport-switch confirmation cannot close or unlock the replacement desktop', async t => {
  const h = await connectionFlow(t, false)
  const win = h.store.openAppWindow('editor', { path: '/draft' })
  h.store.setEditorDocumentDirty(win.windowId, win.documents[0].id, { dirty: true, saveHandler: async () => true })
  let decide, finishAttempt
  registerCloseConfirmationHandler(() => new Promise(resolve => { decide = resolve }))
  t.after(() => registerCloseConfirmationHandler(null))
  const switching = h.store.switchConnectionMethod('local-extension')
  assert.equal(typeof decide, 'function')
  await h.store.shutdownDesktopInstance({ notifyServer: false })
  await h.store.ensureConnectionManagerInitialized()
  h.respond = (url, options) => url.endsWith('/connection-attempts') && options.method === 'POST' ? new Promise(resolve => {
    finishAttempt = () => resolve(Response.json({ status: true, data: { attemptId: 'replacement-attempt', state: 'awaiting-password' } }))
  }) : null
  const starting = h.store.beginConnectionAttempt({ host: '192.168.1.30', port: 22, username: 'ubuntu' })
  await new Promise(resolve => setImmediate(resolve))
  decide({ allowed: true, action: 'proceed' })
  assert.equal(await switching, false)
  assert.equal(h.store.connectionMethod, 'cloud')
  assert.equal(h.store.desktopId, 'flow-d')
  assert.equal(h.store.closePending, true)
  finishAttempt(); await starting
  assert.equal(h.store.activeAttempt.attemptId, 'replacement-attempt')
})

test('store context: a cancelled reconnect never sends its cached password into a replacement attempt', async t => {
  const h = await connectionFlow(t, false)
  const target = { host: '192.168.1.30', port: 22, username: 'ubuntu' }
  let created = 0
  h.respond = (url, options) => {
    if (url.endsWith('/connection-attempts') && options.method === 'POST') return Response.json({ status: true, data: { attemptId: `a-${++created}`, state: created === 1 ? 'awaiting-password' : 'connecting', target } })
    if (url.endsWith('/authenticate')) return Response.json({ status: true, data: { attemptId: 'a-1', state: 'connected', connectionId: 'c-1', target } })
  }
  await h.store.beginConnectionAttempt(target)
  await h.store.submitAttemptPassword('cached-secret')
  h.store.activeConnection = { connectionId: 'c-1', state: 'closed', target }
  const reconnecting = h.store.reconnectLastTarget()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.store.activeAttempt.state, 'connecting')
  await h.store.shutdownDesktopInstance({ notifyServer: false })
  await h.store.ensureConnectionManagerInitialized()
  h.store.activeAttempt = { attemptId: 'replacement', state: 'awaiting-password', target }
  assert.equal(await reconnecting, 'cancelled')
  assert.equal(h.store.activeAttempt.attemptId, 'replacement')
  assert.equal(h.calls.filter(call => call.url.endsWith('/authenticate')).length, 1)
})

for (const account of [false, true]) test(`${account ? 'account' : 'guest'} local CRUD works before desktop creation, despite runtime/WS/network failures`, async t => {
  const h = await connectionFlow(t, account, { runtime: false })
  h.store.initializing = true
  h.store.identityError = 'unrelated runtime error'
  sharedDesktopRuntime.ensureWebSocketConnected = async () => { throw new Error('WS unavailable') }
  h.respond = () => { throw new Error('network must not be used') }
  const saved = await h.store.saveConnectionProfile({ name: '', host: 'EXAMPLE.invalid', port: '', username: 'demo', rememberHostKey: false, password: 'secret', privateKey: 'secret' })
  assert.equal(saved.label, 'demo@EXAMPLE.invalid')
  assert.equal(saved.port, '')
  const scope = account ? 'account:account-user' : 'guest'
  assert.equal(localProfiles.readLocalProfiles(scope)[0].port, '')
  assert.equal(h.store.desktopId, null)
  assert.equal(h.store.authMode, null)
  assert.equal(h.calls.length, 0)
  await h.store.saveConnectionProfile({ profileId: saved.id, name: 'custom', host: 'https://not-an-ssh-address/path', port: 70000, username: 'demo' })
  assert.equal(localProfiles.readLocalProfiles(scope)[0].host, 'https://not-an-ssh-address/path')
  assert.equal(localProfiles.readLocalProfiles(scope)[0].port, 70000)
  assert.equal(h.store.profiles.length, 1)
  await assert.rejects(h.store.beginConnectionAttempt({ host: 'https://not-an-ssh-address/path', port: 70000, username: 'demo' }), /连接参数无效/)
  assert.equal(h.calls.length, 0)
  assert.doesNotMatch([...h.storage.values()].join(''), /password|privateKey|secret/)
  await h.store.removeProfile(saved.id)
  assert.equal(h.store.profiles.length, 0)
  assert.equal(localProfiles.readLocalProfiles(scope).length, 0)
  assert.equal(h.calls.length, 0)
})

test('local profile reading keeps saved input beyond the former validation and count limits', () => {
  const old = globalThis.localStorage
  let stored = ''
  globalThis.localStorage = { getItem: () => stored, setItem: (_key, value) => { stored = value } }
  try {
    const rows = Array.from({ length: 101 }, (_, i) => ({ id: `local_${i}`, source: 'local', label: 'x'.repeat(81), host: 'not a host', username: 'u'.repeat(65), port: i === 0 ? 'not-a-port' : -1, rememberHostKey: false, createdAt: 1, updatedAt: 1 }))
    localProfiles.writeLocalProfiles('guest', rows)
    assert.equal(localProfiles.readLocalProfiles('guest').length, 101)
    assert.equal(localProfiles.readLocalProfiles('guest')[0].port, 'not-a-port')
  } finally { globalThis.localStorage = old }
})

test('logged-in website saves cloud without desktop/WS even while the desktop identity is guest', async t => {
  const h = await connectionFlow(t, true, { runtime: false })
  api.setDesktopIdentity('guest')
  api.setDesktopRequestContext('old-guest-desktop')
  h.store.authMode = 'guest'
  h.store.identityError = 'guest expired'
  sharedDesktopRuntime.ensureWebSocketConnected = async () => { throw new Error('WS unavailable') }
  const saved = await h.store.saveConnectionProfile({ name: '', host: 'example.invalid', port: 22, username: 'demo', destination: 'account' })
  assert.equal(saved.label, 'demo@example.invalid')
  assert.equal(saved.source, 'account')
  assert.equal(h.store.authMode, 'guest')
  assert.equal(h.store.desktopId, null)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].headers.get('authorization'), 'token')
  assert.equal(h.calls[0].headers.has('x-desktop-id'), false)
})

test('slow cloud loading and failed trust refresh never block or misreport a successful local save', async t => {
  const h = await connectionFlow(t, true, { runtime: false })
  let finish
  h.respond = (url, options) => {
    if (url.endsWith('/profiles') && options.method === 'GET') return new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { items: [{ id: 'old-cloud', label: 'cloud', host: 'cloud', port: 22, username: 'u' }] } })) })
    throw new Error('unrelated request failed')
  }
  const loading = h.store.loadConnectionProfiles()
  await new Promise(resolve => setImmediate(resolve))
  const saved = await h.store.saveConnectionProfile({ name: '', host: 'local', port: 22, username: 'u' })
  assert.equal(h.store.profiles[0].id, saved.id)
  finish(); await loading
  assert.equal(h.store.profiles.length, 2)
  assert.equal(h.store.profiles.some(p => p.id === saved.id), true)
  h.respond = () => { throw new Error('cloud offline') }
  await assert.rejects(h.store.loadConnectionProfiles(), /cloud offline/)
  const second = await h.store.saveConnectionProfile({ name: '', host: 'another-local', port: 0, username: 'u' })
  assert.equal(h.store.profiles.some(p => p.id === second.id), true)
  assert.equal(h.calls.some(call => call.url.includes('host-trust')), false)
})

test('late cloud list cannot erase a cloud save acknowledged while the list request was pending', async t => {
  const h = await connectionFlow(t, true, { runtime: false })
  let finish
  h.respond = (url, options) => url.endsWith('/profiles') && options.method === 'GET'
    ? new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { items: [] } })) }) : null
  const loading = h.store.loadConnectionProfiles()
  await new Promise(resolve => setImmediate(resolve))
  const saved = await h.store.saveConnectionProfile({ name: '', host: 'example.invalid', port: 22, username: 'u', destination: 'account' })
  finish(); await loading
  assert.equal(h.store.profiles.length, 1)
  assert.equal(h.store.profiles[0].id, saved.id)
})

test('same-account session replacement invalidates old configuration requests without blocking new local saves', async t => {
  const h = await connectionFlow(t, true, { runtime: false })
  const before = h.store.configurationIdentity
  for (const notify of globalThis.__desktopSessionChanged) notify()
  assert.notEqual(h.store.configurationIdentity, before)
  const saved = await h.store.saveConnectionProfile({ name: '', host: 'local', port: 22, username: 'u' })
  assert.equal(saved.label, 'u@local')
  assert.equal(h.calls.length, 0)
})

for (const account of [false, true]) test(`connection entry explicitly saves only to ${account ? 'cloud' : 'local'} and never starts SSH`, async t => {
  const h = await connectionFlow(t, account)
  await h.store.saveConnectionProfile({ name: 'Ubuntu', host: '192.168.1.30', port: 2222, username: 'ubuntu', password: 'must-not-store', destination: account ? 'account' : 'local' })
  assert.equal(h.store.profiles.length, 1)
  assert.equal(h.store.profiles[0].source, account ? 'account' : 'local')
  assert.equal(h.store.profiles[0].username, 'ubuntu')
  assert.equal(h.calls.filter(call => call.url === '/api/desktop/profiles' && call.method === 'POST').length, account ? 1 : 0)
  assert.equal(h.storage.size, account ? 0 : 1)
  assert.equal(h.calls.some(call => call.url.includes('connection-attempts')), false)
  assert.doesNotMatch([...h.storage.values(), ...h.calls.map(call => call.body || '')].join(''), /must-not-store|"password"/)
  if (!account) {
    const first = h.store.profiles[0]
    await h.store.saveConnectionProfile({ profileId: first.id, name: 'Edited', host: first.host, port: first.port, username: first.username })
    assert.equal(h.store.profiles.length, 1)
    assert.equal(h.store.profiles[0].id, first.id)
    await h.store.removeProfile(first.id)
    assert.equal(h.store.profiles.length, 0)
  }
})

test('account entry defaults to its own local partition without a cloud profile write or SSH attempt', async t => {
  const h = await connectionFlow(t)
  const saved = await h.store.saveConnectionProfile({ name: 'Local default', host: '192.168.1.30', port: 22, username: 'ubuntu', rememberHostKey: false, password: 'secret', privateKey: 'secret' })
  assert.equal(saved.source, 'local')
  assert.equal(h.store.profiles.length, 1)
  assert.equal(localProfiles.readLocalProfiles('account:account-user')[0].id, saved.id)
  assert.equal(localProfiles.readLocalProfiles('guest').length, 0)
  assert.equal(h.calls.some(call => call.url.endsWith('/profiles') && call.method === 'POST'), false)
  assert.equal(h.calls.some(call => call.url.includes('connection-attempts')), false)
  assert.doesNotMatch([...h.storage.values()].join(''), /password|privateKey|secret|destination/)
})

test('guest cloud and invalid destinations are rejected; only missing host/user block local writes', async t => {
  const h = await connectionFlow(t, false)
  const payload = { name: 'Example', host: '192.168.1.30', port: 22, username: 'ubuntu' }
  await assert.rejects(h.store.saveConnectionProfile({ ...payload, destination: 'account' }), /登录网站账号后/)
  await assert.rejects(h.store.saveConnectionProfile({ ...payload, destination: 'elsewhere' }), /保存位置无效/)
  await assert.rejects(h.store.saveConnectionProfile({ ...payload, host: '  ' }), /主机地址/)
  await assert.rejects(h.store.saveConnectionProfile({ ...payload, username: '' }), /用户名/)
  assert.equal(h.storage.size, 0)
  assert.equal(h.calls.some(call => call.url.includes('/profiles') && call.method !== 'GET'), false)
  assert.equal(h.calls.some(call => call.url.includes('connection-attempts')), false)
})

test('cross-destination saves create copies, same-destination edits keep IDs, and originals are never removed', async t => {
  const h = await connectionFlow(t)
  const payload = { name: 'Original local', host: '192.168.1.30', port: 22, username: 'ubuntu', rememberHostKey: false }
  const local = await h.store.saveConnectionProfile(payload)
  const localSnapshot = { ...local }
  const cloud = await h.store.saveConnectionProfile({ ...payload, profileId: local.id, name: 'Cloud copy', destination: 'account' })
  assert.equal(cloud.source, 'account')
  assert.notEqual(cloud.id, local.id)
  assert.deepEqual({ ...h.store.profiles.find(profile => profile.id === local.id) }, localSnapshot)
  const editedCloud = await h.store.saveConnectionProfile({ ...payload, profileId: cloud.id, name: 'Updated cloud', destination: 'account', rememberHostKey: true })
  assert.equal(editedCloud.id, cloud.id)
  assert.equal(h.store.profiles.length, 2)
  const cloudSnapshot = { ...h.store.profiles.find(profile => profile.id === cloud.id) }
  const otherLocal = await h.store.saveConnectionProfile({ ...payload, profileId: cloud.id, name: 'Second local', destination: 'local' })
  assert.notEqual(otherLocal.id, local.id)
  assert.notEqual(otherLocal.id, cloud.id)
  assert.equal(otherLocal.source, 'local')
  assert.equal(h.store.profiles.length, 3)
  assert.deepEqual({ ...h.store.profiles.find(profile => profile.id === cloud.id) }, cloudSnapshot)
  assert.deepEqual({ ...h.store.profiles.find(profile => profile.id === local.id) }, localSnapshot)
  await h.store.saveConnectionProfile({ ...payload, profileId: otherLocal.id, name: 'Updated local', destination: 'local' })
  assert.equal(h.store.profiles.length, 3)
  assert.equal(h.store.profiles.find(profile => profile.id === otherLocal.id).label, 'Updated local')
  assert.equal(h.calls.some(call => call.method === 'DELETE'), false)
  assert.equal(h.calls.some(call => call.url.includes('connection-attempts')), false)
  assert.equal(h.calls.filter(call => call.url.endsWith('/profiles') && call.method === 'POST').length, 1)
  assert.equal(h.calls.filter(call => call.url.endsWith(`/profiles/${cloud.id}`) && call.method === 'PUT').length, 1)
})

for (const destination of ['local', 'account']) test(`failed ${destination} save never silently writes to the other destination`, async t => {
  const h = await connectionFlow(t)
  if (destination === 'local') globalThis.localStorage = { getItem: key => h.storage.get(key) ?? null, setItem() { throw new Error('storage blocked') } }
  else h.respond = (url, options) => url.endsWith('/profiles') && options.method === 'POST' ? Response.json({ status: false, data: null, msg: 'cloud rejected' }, { status: 503 }) : null
  await assert.rejects(h.store.saveConnectionProfile({ name: 'Failure', host: '192.168.1.30', port: 22, username: 'ubuntu', destination }), /未保存/)
  assert.equal(h.storage.size, 0)
  assert.equal(h.store.profiles.length, 0)
  assert.equal(h.calls.filter(call => call.url.endsWith('/profiles') && call.method === 'POST').length, destination === 'account' ? 1 : 0)
  assert.equal(h.calls.some(call => call.url.includes('connection-attempts')), false)
})

test('save destination and non-secret input are snapshotted before a cloud request, without waiting for WS', async t => {
  const h = await connectionFlow(t)
  let finish
  sharedDesktopRuntime.ensureWebSocketConnected = async () => { throw new Error('must not wait for WS') }
  h.respond = (url, options) => url.endsWith('/profiles') && options.method === 'POST' ? new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { ...JSON.parse(options.body), id: 'snapshot' } })) }) : null
  const payload = { name: 'Cloud snapshot', host: '192.168.1.30', port: 22, username: 'ubuntu', rememberHostKey: false, destination: 'account' }
  const saving = h.store.saveConnectionProfile(payload)
  await new Promise(resolve => setImmediate(resolve))
  payload.destination = 'local'; payload.host = 'different.invalid'; payload.rememberHostKey = true
  finish(); const saved = await saving
  assert.equal(saved.source, 'account')
  assert.equal(saved.host, '192.168.1.30')
  assert.equal(saved.rememberHostKey, false)
  assert.equal(h.storage.size, 0)
})

test('identity change during cloud save never reports an old account result as a new identity success', async t => {
  const h = await connectionFlow(t)
  let finish
  h.respond = (url, options) => url.endsWith('/profiles') && options.method === 'POST'
    ? new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { ...JSON.parse(options.body), id: 'old-cloud' }, msg: 'ok' })) }) : null
  const saving = h.store.saveConnectionProfile({ name: 'Old account', host: '192.168.1.30', port: 22, username: 'ubuntu', destination: 'account' })
  await new Promise(resolve => setImmediate(resolve))
  const rejected = assert.rejects(saving, /身份已变化/)
  h.changeUser('another-account')
  finish(); await rejected
  assert.equal(h.store.profiles.length, 0)
  assert.equal(h.calls.filter(call => call.url.endsWith('/profiles') && call.method === 'POST').length, 1)
  assert.equal(h.storage.size, 0)
})

for (const account of [false, true]) for (const rememberHostKey of [false, true]) test(`${account ? 'account' : 'guest'} temporary login with remember=${rememberHostKey} never writes an entrance`, async t => {
  const h = await connectionFlow(t, account)
  const target = { host: 'once.example.invalid', port: 2222, username: 'once', rememberHostKey }
  const storage = [...h.storage.entries()]
  await h.store.beginConnectionAttempt(target)
  const requests = h.calls.filter(call => call.url.endsWith('/connection-attempts') && call.method === 'POST')
  assert.equal(requests.length, 1)
  assert.deepEqual(JSON.parse(requests[0].body), target)
  assert.equal(Object.hasOwn(JSON.parse(requests[0].body), 'profileId'), false)
  assert.equal(h.calls.some(call => call.url === '/api/desktop/profiles' && call.method !== 'GET'), false)
  assert.equal(h.store.profiles.length, 0)
  assert.deepEqual([...h.storage.entries()], storage)
  assert.equal(h.store.canEnterDesktopSession, true)
  await h.store.cancelPendingConnectionAttempt()
  assert.equal(h.store.activeAttempt.state, 'cancelled')
  assert.equal(h.store.profiles.length, 0)
  assert.deepEqual([...h.storage.entries()], storage)
})

test('changed website identity does not silently upload a guest entry when saving', async t => {
  const h = await connectionFlow(t, false)
  await h.store.saveConnectionProfile({ name: 'Guest', host: '192.168.1.30', port: 22, username: 'guest' })
  h.changeUser('account-user')
  assert.equal(h.store.profiles.length, 0)
  await h.store.saveConnectionProfile({ name: 'Account local', host: '192.168.1.30', port: 22, username: 'guest' })
  assert.equal(h.store.authMode, 'guest')
  assert.equal(h.calls.filter(call => call.url === '/api/desktop/profiles' && call.method === 'POST').length, 0)
  assert.equal(localProfiles.readLocalProfiles('guest').length, 1)
  assert.equal(localProfiles.readLocalProfiles('account:account-user').length, 1)
})

test('new session uses the same desktop and pending attempt, and can remain on session page while awaiting host confirmation', async t => {
  const h = await connectionFlow(t)
  assert.equal(h.store.canEnterDesktopSession, false)
  h.store.activeAttempt = { attemptId: 'verify', state: 'awaiting-host-confirmation' }
  assert.equal(h.store.canEnterDesktopSession, true)
  await h.store.beginConnectionAttempt({ host: '192.168.1.30', port: 22, username: 'ubuntu' })
  assert.equal(h.store.canEnterDesktopSession, true)
  assert.equal(h.store.desktopId, 'flow-d')
  assert.equal(h.calls.filter(call => call.url === '/api/desktop/desktops').length, 1)
  assert.equal(h.calls.filter(call => call.url.endsWith('/connection-attempts') && call.method === 'POST').length, 1)
  await h.store.cancelPendingConnectionAttempt()
  assert.equal(h.store.activeAttempt.state, 'cancelled')
  assert.equal(h.store.canEnterDesktopSession, false)
})

test('cancel waits for creation and closes a raced ready connection instead of leaving it invisible', async t => {
  const h = await connectionFlow(t)
  let finish
  const target = { host: '192.168.1.30', port: 22, username: 'ubuntu' }
  h.respond = (url, options) => {
    if (url.endsWith('/connection-attempts') && options.method === 'POST') return new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { attemptId: 'flow-a', state: 'connected', connectionId: 'raced-c', target } })) })
    if (url.endsWith('/connection-attempts/flow-a') && options.method === 'DELETE') return Response.json({ status: true, data: { attemptId: 'flow-a', state: 'connected', connectionId: 'raced-c', target } })
  }
  const starting = h.store.beginConnectionAttempt(target)
  await new Promise(resolve => setImmediate(resolve))
  const cancelling = h.store.cancelPendingConnectionAttempt()
  assert.equal(h.calls.some(call => call.method === 'DELETE'), false)
  finish(); await starting; await cancelling
  assert.equal(h.calls.some(call => call.url === '/api/desktop/connections/raced-c' && call.method === 'DELETE'), true)
  h.receive({ type: 'connection.changed', payload: { connectionId: 'raced-c', state: 'connected', target } })
  assert.equal(h.store.isConnected, false)
})

test('cancel during authentication waits for response and an already established session is not cancelled', async t => {
  const h = await connectionFlow(t)
  await h.store.beginConnectionAttempt({ host: '192.168.1.30', port: 22, username: 'ubuntu' })
  let finish
  h.respond = (url) => {
    if (url.endsWith('/authenticate')) return new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { attemptId: 'flow-a', state: 'authenticating' } })) })
  }
  const authenticating = h.store.submitAttemptPassword('one-use')
  await new Promise(resolve => setImmediate(resolve))
  const cancelling = h.store.cancelPendingConnectionAttempt()
  finish(); await authenticating; await cancelling
  assert.equal(h.store.activeAttempt.state, 'cancelled')
  h.store.activeAttempt = { attemptId: 'established', state: 'connected' }
  const requests = h.calls.length
  await h.store.cancelPendingConnectionAttempt()
  assert.equal(h.calls.length, requests)
})

test('failed close after raced ready retains cancellation intent for retry and blocks another attempt', async t => {
  const h = await connectionFlow(t)
  const target = { host: '192.168.1.30', port: 22, username: 'ubuntu' }
  await h.store.beginConnectionAttempt(target)
  let failClose = true
  h.respond = (url, options) => {
    if (url.endsWith('/connection-attempts/flow-a') && options.method === 'DELETE') return Response.json({ status: true, data: { attemptId: 'flow-a', state: 'connected', connectionId: 'raced-c', target } })
    if (url.endsWith('/connections/raced-c') && failClose) throw new Error('close unavailable')
  }
  await assert.rejects(h.store.cancelPendingConnectionAttempt(), /close unavailable/)
  assert.equal(h.store.activeAttempt.state, 'connected')
  await assert.rejects(h.store.beginConnectionAttempt(target), /先完成取消/)
  failClose = false
  await h.store.cancelPendingConnectionAttempt()
  assert.equal(h.calls.filter(call => call.url.endsWith('/connections/raced-c') && call.method === 'DELETE').length, 2)
  h.receive({ type: 'connection.changed', payload: { connectionId: 'raced-c', state: 'connected', target } })
  assert.equal(h.store.isConnected, false)
})

for (const account of [false, true]) test(`rememberHostKey false round-trips ${account ? 'cloud' : 'local'} saves and is sent before stripping local profile ID`, async t => {
  const h = await connectionFlow(t, account)
  await h.store.saveConnectionProfile({ name: 'No remember', host: '192.168.1.30', port: 22, username: 'ubuntu', rememberHostKey: false, destination: account ? 'account' : 'local' })
  const profile = h.store.profiles[0]
  assert.equal(profile.rememberHostKey, false)
  await h.store.beginConnectionAttempt({ profileId: profile.id, host: profile.host, port: profile.port, username: profile.username })
  const request = JSON.parse(h.calls.find(call => call.url.endsWith('/connection-attempts') && call.method === 'POST').body)
  assert.equal(request.rememberHostKey, false)
  assert.equal(request.profileId, account ? profile.id : undefined)
  assert.equal(h.store.profiles[0].rememberHostKey, false)
})

test('attempt strategy/target is snapshotted before asynchronous initialization and cannot follow a changed caller payload', async t => {
  const h = await connectionFlow(t, false)
  await h.store.saveConnectionProfile({ name: 'Snapshot', host: '192.168.1.30', port: 22, username: 'ubuntu', rememberHostKey: false })
  const profile = h.store.profiles[0]
  const payload = { profileId: profile.id, host: profile.host, port: profile.port, username: profile.username }
  let release
  sharedDesktopRuntime.ensureWebSocketConnected = () => new Promise(resolve => { release = resolve })
  const starting = h.store.beginConnectionAttempt(payload)
  await new Promise(resolve => setImmediate(resolve))
  payload.host = 'different.invalid'; payload.rememberHostKey = true
  h.store.profiles[0].rememberHostKey = true
  sharedDesktopRuntime.ensureWebSocketConnected = async () => {}
  release(); await starting
  const sent = JSON.parse(h.calls.find(call => call.url.endsWith('/connection-attempts') && call.method === 'POST').body)
  assert.equal(sent.host, profile.host)
  assert.equal(sent.rememberHostKey, false)
})

test('legacy cloud defaults true, malformed values fail closed, and stale list responses never replace another identity', async t => {
  const h = await connectionFlow(t)
  h.respond = (url, options) => url.endsWith('/profiles') && options.method === 'GET'
    ? Response.json({ status: true, data: { items: [{ id: 'legacy', label: 'old', host: 'old', port: 22, username: 'u' }] } }) : null
  await h.store.refreshProfilesAndHostKeys()
  assert.equal(h.store.profiles[0].rememberHostKey, true)
  h.respond = (url, options) => url.endsWith('/profiles') && options.method === 'GET'
    ? Response.json({ status: true, data: { items: [{ id: 'bad', rememberHostKey: null }] } }) : null
  await assert.rejects(h.store.refreshProfilesAndHostKeys(), /设置无效/)
  let finish
  h.respond = (url, options) => url.endsWith('/profiles') && options.method === 'GET' ? new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { items: [{ id: 'stale', label: 'old', host: 'old', port: 22, username: 'u' }] } })) }) : null
  const loading = h.store.loadConnectionProfiles()
  await new Promise(resolve => setImmediate(resolve))
  h.changeUser('new-account')
  h.respond = null
  finish()
  await loading
  assert.equal(h.store.profiles.length, 0)
  assert.equal(h.calls.some(call => call.url.endsWith('/profiles') && call.method === 'POST'), false)
})

test('strict shutdown retains windows and identity on server failure and clears only after acknowledged retry', async t => {
  const h = await connectionFlow(t)
  h.store.openAppWindow('editor', { path: '/draft' })
  const id = h.store.windows[0].windowId
  h.respond = (url, options) => { if (url.endsWith('/desktops/flow-d') && options.method === 'DELETE') throw new Error('server unavailable') }
  await assert.rejects(h.store.shutdownDesktopInstance({ requireServerConfirmation: true }), /server unavailable/)
  assert.equal(h.store.desktopId, 'flow-d')
  assert.equal(h.store.authMode, 'account')
  assert.equal(h.store.windows[0].windowId, id)
  assert.equal(h.store.closePending, false)
  h.respond = null
  await h.store.shutdownDesktopInstance({ requireServerConfirmation: true })
  assert.equal(h.store.desktopId, null)
  assert.equal(h.store.windows.length, 0)
})

for (const account of [false, true]) test(`late ${account ? 'account' : 'guest'} shutdown notifications never clear a reopened desktop identity`, async t => {
  const h = await connectionFlow(t, account)
  let finish
  h.respond = (url, options) => url.endsWith('/desktops/flow-d') && options.method === 'DELETE'
    ? new Promise(resolve => { finish = () => resolve(Response.json({ status: true, data: { closed: true } })) }) : null
  const closing = h.store.shutdownDesktopInstance()
  await new Promise(resolve => setImmediate(resolve))
  await h.store.ensureConnectionManagerInitialized()
  const win = h.store.openAppWindow('editor', { path: '/reopened' })
  finish(); await closing
  assert.equal(h.store.authMode, account ? 'account' : 'guest')
  assert.equal(h.store.desktopId, 'flow-d')
  assert.equal(h.store.windows[0].windowId, win.windowId)
  h.respond = null
})

test('trust reset waits for same-target dirty guards and uses confirmed fingerprint snapshots, reconciling 404 but not new records', async t => {
  const h = await connectionFlow(t)
  const target = { host: '192.168.1.30', port: 22, username: 'u' }
  const record = { id: 'trust', host: target.host, port: 22, fingerprint: 'SHA256:old', algorithm: 'ssh-ed25519' }
  h.store.activeConnection = { connectionId: 'c', state: 'connected', target }
  h.store.openAppWindow('editor', { path: '/draft' })
  const win = h.store.windows[0]
  h.store.setEditorDocumentDirty(win.windowId, win.documents[0].id, { dirty: true, saveHandler: async () => true })
  registerCloseConfirmationHandler(async () => ({ allowed: false, action: 'cancelled' }))
  t.after(() => registerCloseConfirmationHandler(null))
  assert.equal(await h.store.resetHostTrust([record], target), false)
  assert.equal(h.calls.some(call => call.url.includes('/host-trust/') && call.method === 'DELETE'), false)
  let decide
  registerCloseConfirmationHandler(() => new Promise(resolve => { decide = resolve }))
  h.respond = (url, options) => url.endsWith('/host-trust/trust') && options.method === 'DELETE'
    ? Response.json({ status: false, msg: 'gone', data: { code: 'RESOURCE_NOT_FOUND' } }, { status: 404 }) : null
  const resetting = h.store.resetHostTrust([record], target)
  record.fingerprint = 'SHA256:mutated'
  decide({ allowed: true, action: 'proceed' })
  assert.equal(await resetting, true)
  assert.equal(JSON.parse(h.calls.find(call => call.url.endsWith('/host-trust/trust')).body).expectedFingerprint, 'SHA256:old')
  h.store.setEditorDocumentDirty(win.windowId, win.documents[0].id, { dirty: false, saveHandler: async () => true })
  h.respond = (url, options) => url.endsWith('/host-trust') && options.method === 'GET'
    ? Response.json({ status: true, data: { items: [{ ...record, id: 'new' }] } }) : null
  await assert.rejects(h.store.resetHostTrust([record], target), /新增了身份记录/)
  assert.equal(h.store.closePending, false)
  assert.equal(h.calls.some(call => call.url.includes('connection-attempts') && call.method === 'POST'), false)
})

test('passive disconnect retains session and reconnectLastTarget uses in-memory password without persisting to storage', async t => {
  const h = await connectionFlow(t)
  const target = { host: '192.168.1.30', port: 22, username: 'ubuntu' }
  let attemptSeq = 0
  h.respond = (url, options) => {
    if (url.endsWith('/connection-attempts') && options.method === 'POST') {
      return Response.json({ status: true, data: { attemptId: `flow-a-${++attemptSeq}`, state: 'awaiting-password', target } })
    }
    if (url.endsWith('/authenticate') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      assert.equal(body.password, 'memory-only-pass')
      return Response.json({ status: true, data: { attemptId: `flow-a-${attemptSeq}`, state: 'connected', connectionId: 'c1', target } })
    }
    return null
  }
  await h.store.beginConnectionAttempt(target)
  await h.store.submitAttemptPassword('memory-only-pass')
  h.receive({ type: 'connection.changed', payload: { connectionId: 'c1', state: 'connected', target } })
  assert.equal(h.store.isConnected, true)
  assert.doesNotMatch([...h.storage.values()].join(''), /memory-only-pass/)

  // Simulate passive disconnect with 0 open windows
  h.receive({ type: 'connection.changed', payload: { connectionId: 'c1', state: 'offline', target } })
  assert.equal(h.store.isConnected, false)
  assert.equal(h.store.canEnterDesktopSession, true)

  // Reconnect directly using in-memory secret
  const outcome = await h.store.reconnectLastTarget()
  assert.equal(outcome, 'reconnected')
  assert.equal(h.calls.filter(call => call.url.endsWith('/authenticate')).length, 2)

  // Manual disconnect clears in-memory secret
  h.receive({ type: 'connection.changed', payload: { connectionId: 'c1', state: 'connected', target } })
  await h.store.disconnectCurrentTarget()
  assert.equal(await h.store.reconnectLastTarget(), 'needs-config')
})

async function disconnectedDesktop(t, account = true) {
  const h = await connectionFlow(t, account)
  const target = { host: '192.168.1.30', port: 22, username: 'ubuntu' }
  h.respond = url => url.endsWith('/authenticate')
    ? Response.json({ status: true, data: { attemptId: 'flow-a', state: 'connected', connectionId: 'old-c', target } }) : null
  await h.store.beginConnectionAttempt(target)
  await h.store.submitAttemptPassword('recovery-memory-secret')
  h.receive({ type: 'connection.changed', payload: { connectionId: 'old-c', state: 'connected', target } })
  const win = h.store.openAppWindow('editor', { path: '/draft' })
  h.store.setEditorDocumentDirty(win.windowId, win.documents[0].id, { dirty: true, saveHandler: async () => true })
  h.receive({ type: 'transport.closed', payload: { code: 4008 } })
  h.respond = null
  // Use the actual ticket API; opening a real socket is unnecessary here.
  sharedDesktopRuntime.ensureWebSocketConnected = async () => { await api.createDesktopWsTicket(h.store.desktopId) }
  return Object.assign(h, { target, windowId: win.windowId, context: api.captureDesktopRequestContext() })
}

for (const account of [false, true]) for (const [status, code] of [[404, 'RESOURCE_NOT_FOUND'], [409, 'INVALID_STATE']]) {
  test(`desktop recovery: ${account ? 'account' : 'guest'} ${status} recreates once and reconnects without losing drafts or identity`, async t => {
    const h = await disconnectedDesktop(t, account)
    h.respond = (url, options) => {
      if (url.endsWith('/desktops/flow-d/ws-tickets')) return Response.json({ status: false, data: { code }, msg: 'gone' }, { status })
      if (url === '/api/desktop/desktops' && options.method === 'POST') return Response.json({ status: true, data: { desktopId: 'replacement-d', ownerUserId: account ? 'account-user' : 'guest-user' } })
      if (url.endsWith('/authenticate')) {
        assert.equal(JSON.parse(options.body).password, 'recovery-memory-secret')
        return Response.json({ status: true, data: { attemptId: 'flow-a', state: 'connected', connectionId: 'new-c', target: h.target } })
      }
    }
    assert.equal(await h.store.reconnectLastTarget(), 'reconnected')
    assert.equal(h.store.desktopId, 'replacement-d')
    assert.equal(h.store.authMode, account ? 'account' : 'guest')
    assert.equal(h.store.windows[0].windowId, h.windowId)
    assert.equal(h.store.windows[0].documents[0].dirty, true)
    assert.equal(h.store.windows[0].documents[0].connectionId, 'old-c')
    assert.equal(api.isDesktopRequestContextCurrent(h.context), false)
    assert.equal(h.calls.filter(call => call.url === '/api/desktop/desktops' && call.method === 'POST').length, 2)
    assert.equal(h.calls.filter(call => call.url === '/api/desktop/guest-session' && call.method === 'POST').length, account ? 0 : 1)
    assert.equal(h.calls.some(call => call.url.endsWith('/connections/old-c') && call.method === 'DELETE'), false)
    const auth = h.calls.filter(call => call.url.endsWith('/authenticate')).at(-1)
    assert.equal(auth.headers.get('X-Desktop-ID'), 'replacement-d')
    assert.equal(auth.headers.get('Authorization'), account ? 'token' : 'Guest guest-token')
    assert.doesNotMatch([...h.storage.values()].join(''), /recovery-memory-secret/)
  })
}

test('desktop recovery: concurrent initialization shares one instance replacement', async t => {
  const h = await disconnectedDesktop(t)
  h.respond = (url, options) => {
    if (url.endsWith('/desktops/flow-d/ws-tickets')) return Response.json({ status: false, data: { code: 'RESOURCE_NOT_FOUND' }, msg: 'gone' }, { status: 404 })
    if (url === '/api/desktop/desktops' && options.method === 'POST') return Response.json({ status: true, data: { desktopId: 'replacement-d', ownerUserId: 'account-user' } })
  }
  const ids = await Promise.all([h.store.ensureDesktopInitialized(), h.store.ensureDesktopInitialized()])
  assert.deepEqual(ids, ['replacement-d', 'replacement-d'])
  assert.equal(h.calls.filter(call => call.url === '/api/desktop/desktops' && call.method === 'POST').length, 2)
  assert.equal(h.store.windows[0].windowId, h.windowId)
})

for (const [status, code] of [[401, 'AUTH_EXPIRED'], [403, 'FORBIDDEN'], [503, 'SERVICE_UNAVAILABLE']]) {
  test(`desktop recovery: ${status} does not recreate or replace identity`, async t => {
    const h = await disconnectedDesktop(t)
    h.respond = url => url.endsWith('/ws-tickets')
      ? Response.json({ status: false, data: { code }, msg: 'rejected' }, { status }) : null
    await assert.rejects(h.store.reconnectLastTarget(), { code })
    assert.equal(h.store.desktopId, 'flow-d')
    assert.equal(h.store.windows[0].windowId, h.windowId)
    assert.equal(h.store.reconnecting, false)
    assert.equal(h.calls.filter(call => call.url === '/api/desktop/desktops' && call.method === 'POST').length, 1)
    assert.equal(api.isDesktopRequestContextCurrent(h.context), true)
  })
}

test('desktop recovery: network failures and unrelated host-key 404s do not trigger instance replacement', async t => {
  const h = await disconnectedDesktop(t)
  h.respond = url => { if (url.endsWith('/ws-tickets')) throw new Error('network unavailable') }
  await assert.rejects(h.store.reconnectLastTarget(), /network unavailable/)
  h.respond = url => url.endsWith('/host-trust')
    ? Response.json({ status: false, data: { code: 'RESOURCE_NOT_FOUND' }, msg: 'host list missing' }, { status: 404 }) : null
  await assert.rejects(h.store.reconnectLastTarget(), /host list missing/)
  assert.equal(h.store.desktopId, 'flow-d')
  assert.equal(h.store.windows[0].windowId, h.windowId)
  assert.equal(h.calls.filter(call => call.url === '/api/desktop/desktops' && call.method === 'POST').length, 1)
})

test('desktop recovery: replacement failure preserves drafts, stops after one create, and allows a manual retry', async t => {
  const h = await disconnectedDesktop(t, false)
  let created = 0, rejectReplacement = true
  h.respond = (url, options) => {
    if (url === '/api/desktop/desktops' && options.method === 'POST') return Response.json({ status: true, data: { desktopId: `replacement-${++created}`, ownerUserId: 'guest-user' } })
    if (url.endsWith('/ws-tickets') && (url.includes('/flow-d/') || rejectReplacement)) return Response.json({ status: false, data: { code: 'RESOURCE_NOT_FOUND' }, msg: 'gone' }, { status: 404 })
    if (url.endsWith('/authenticate')) {
      assert.equal(JSON.parse(options.body).password, 'recovery-memory-secret')
      return Response.json({ status: true, data: { attemptId: 'flow-a', state: 'connected', connectionId: 'new-c', target: h.target } })
    }
  }
  await assert.rejects(h.store.reconnectLastTarget(), { code: 'RESOURCE_NOT_FOUND' })
  assert.equal(created, 1)
  assert.equal(h.store.desktopId, null)
  assert.equal(h.store.windows[0].windowId, h.windowId)
  assert.equal(h.store.windows[0].documents[0].dirty, true)
  assert.equal(h.store.identityError, '')
  assert.equal(h.store.authMode, 'guest')
  assert.equal(h.store.reconnecting, false)
  rejectReplacement = false
  assert.equal(await h.store.reconnectLastTarget(), 'reconnected')
  assert.equal(created, 2)
  assert.equal(h.store.windows[0].windowId, h.windowId)
  assert.equal(h.calls.filter(call => call.url === '/api/desktop/guest-session' && call.method === 'POST').length, 1)
})

test('desktop recovery: host verification still stops cached password submission', async t => {
  const h = await disconnectedDesktop(t)
  h.respond = (url, options) => {
    if (url.endsWith('/desktops/flow-d/ws-tickets')) return Response.json({ status: false, data: { code: 'RESOURCE_NOT_FOUND' }, msg: 'gone' }, { status: 404 })
    if (url === '/api/desktop/desktops' && options.method === 'POST') return Response.json({ status: true, data: { desktopId: 'replacement-d', ownerUserId: 'account-user' } })
    if (url.endsWith('/connection-attempts') && options.method === 'POST') return Response.json({ status: true, data: { attemptId: 'verify-host', state: 'awaiting-host-confirmation', target: h.target } })
  }
  assert.equal(await h.store.reconnectLastTarget(), 'needs-config')
  assert.equal(h.calls.filter(call => call.url.endsWith('/authenticate')).length, 1)
  assert.equal(h.store.windows[0].windowId, h.windowId)
})

test('desktop recovery: a late old ticket rejection cannot recreate under a replacement login', async t => {
  const h = await disconnectedDesktop(t)
  let finish
  h.respond = url => url.endsWith('/ws-tickets') ? new Promise(resolve => {
    finish = () => resolve(Response.json({ status: false, data: { code: 'RESOURCE_NOT_FOUND' }, msg: 'gone' }, { status: 404 }))
  }) : null
  const reconnecting = h.store.reconnectLastTarget()
  await new Promise(resolve => setImmediate(resolve))
  await h.store.shutdownDesktopInstance({ notifyServer: false })
  h.respond = null
  h.changeUser('replacement-user')
  await h.store.ensureConnectionManagerInitialized()
  const win = h.store.openAppWindow('editor', { path: '/replacement-draft' })
  finish()
  assert.equal(await reconnecting, 'cancelled')
  assert.equal(h.calls.filter(call => call.url === '/api/desktop/desktops' && call.method === 'POST').length, 2)
  assert.equal(h.store.windows[0].windowId, win.windowId)
  assert.equal(h.calls.filter(call => call.url.endsWith('/authenticate')).length, 1)
})

test('local-direct store lifecycle: admission, fixed target enforcement, identity change revocation and disconnect', async t => {
  const h = await connectionFlow(t, true, { runtime: false })
  const directCalls = []
  const origRespond = h.respond
  h.respond = (url, options = {}) => {
    if (url.startsWith('http://127.0.0.1:17865')) {
      directCalls.push({ url, method: options.method || 'GET', body: options.body, headers: new Headers(options.headers) })
      if (url.endsWith('/api/local-direct/v1/info')) {
        return Response.json({ status: true, data: { directProtocolVersion: 1, desktopProtocolVersion: 1, instanceId: 'inst-1', bootId: 'boot-1', mappingId: 'map-1', generation: 1 }, msg: 'ok' })
      }
      if (url.endsWith('/api/local-direct/v1/sessions') && options.method === 'POST') {
        const now = Date.now()
        return Response.json({ status: true, data: {
          sessionId: 'sess-1', token: 'k'.repeat(40), ownerScope: 'local-direct:map-1',
          expiresAt: now + 600000, absoluteExpiresAt: now + 3600000, instanceId: 'inst-1', bootId: 'boot-1',
          mapping: { id: 'map-1', generation: 1, keyVersion: 1, name: '家庭映射', target: { protocol: 'ssh', host: '192.168.1.30', port: 22 }, browserProtocol: 'http-ws' }
        }, msg: 'ok' })
      }
      if (url.endsWith('/api/local-direct/v1/sessions/sess-1') && options.method === 'DELETE') {
        return Response.json({ status: true, data: { closed: true }, msg: 'ok' })
      }
      if (url.endsWith('/api/desktop/desktops') && options.method === 'POST') {
        return Response.json({ status: true, data: { desktopId: 'direct-d', ownerUserId: 'local-direct:map-1' }, msg: 'ok' })
      }
      if (url.endsWith('/api/desktop/host-trust')) {
        return Response.json({ status: true, data: { items: [{ id: 'ht-1', host: '192.168.1.30', port: 22, fingerprint: 'SHA256:direct', algorithm: 'ssh-ed25519' }] }, msg: 'ok' })
      }
      if (url.endsWith('/api/desktop/connection-attempts') && options.method === 'POST') {
        return Response.json({ status: true, data: { attemptId: 'direct-a', state: 'awaiting-password', target: JSON.parse(options.body) }, msg: 'ok' })
      }
      return Response.json({ status: true, data: { items: [] }, msg: 'ok' })
    }
    return origRespond?.(url, options)
  }

  assert.equal(await h.store.switchConnectionMethod('local-direct'), true)
  assert.equal(h.store.connectionMethod, 'local-direct')
  assert.equal(h.store.directAccess.state, 'unchecked')

  // Before admission, selecting or starting a connection attempt fails closed
  await assert.rejects(h.store.beginConnectionAttempt({ host: '192.168.1.30', port: 22, username: 'ubuntu' }), /填写映射访问密钥/)

  assert.equal(await h.store.connectDirectService('http://127.0.0.1:17865', 'my-access-key'), true)
  assert.equal(h.store.directAccess.state, 'ready')
  assert.equal(h.store.directAccess.origin, 'http://127.0.0.1:17865')
  assert.equal(h.store.directAccess.summary?.mapping.name, '家庭映射')
  assert.doesNotMatch([...h.storage.values()].join(''), /my-access-key|kkkk/)

  // Target mismatch is rejected by both selectLoginProfile and beginConnectionAttempt without network calls
  const beforeMismatch = directCalls.length
  assert.throws(() => h.store.selectLoginProfile({ id: 'p1', label: 'bad', host: '192.168.1.99', port: 22, username: 'ubuntu', source: 'local' }), { code: 'LOCAL_DIRECT_TARGET_MISMATCH' })
  await assert.rejects(h.store.beginConnectionAttempt({ host: '192.168.1.30', port: 2222, username: 'ubuntu' }), { code: 'LOCAL_DIRECT_TARGET_MISMATCH' })
  assert.equal(directCalls.length, beforeMismatch)

  // Matching target initializes desktop on local-direct, loads host-trust, strips profileId and sends to local-direct endpoint
  await h.store.beginConnectionAttempt({ profileId: 'cloud-1', host: '192.168.1.30', port: 22, username: 'ubuntu' })
  assert.equal(h.store.hostKeys.length, 1)
  const attemptCall = directCalls.find(c => c.url.endsWith('/api/desktop/connection-attempts'))
  assert.equal(Object.hasOwn(JSON.parse(attemptCall.body), 'profileId'), false)
  assert.equal(attemptCall.headers.get('Authorization'), `LocalDirect ${'k'.repeat(40)}`)

  // Website identity change revokes the local-direct session and resets directAccess
  h.changeUser('other-account')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.store.directAccess.state, 'unchecked')
  assert.equal(directCalls.some(c => c.url.endsWith('/api/local-direct/v1/sessions/sess-1') && c.method === 'DELETE'), true)
})

test('runtime triggerBrowserDownload calls prepareDownload before creating ticket and cancels ticket on startDownload failure', async t => {
  const order = []
  let cancelledOp = null
  const destination = { createWritable: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }) }
  const h = runtimeContextHarness(t, async (path, options) => {
    order.push(`http:${options.method}:${path}`)
    if (path.endsWith('/downloads')) return { operation: { operationId: 'dl-op', kind: 'file.download', state: 'running', seq: 1 }, ticket: 'tk-1', expiresAt: Date.now() + 10000 }
    if (path === '/operations/dl-op/cancel') { cancelledOp = 'dl-op'; return { operationId: 'dl-op', state: 'cancelled', seq: 2 } }
    return {}
  })
  const transport = api.getDesktopTransport()
  transport.prepareDownload = async name => { order.push(`prepare:${name}`); return destination }
  const origStart = transport.startDownload
  transport.startDownload = async input => { order.push(`start:${Boolean(input.destination)}`); return origStart(input) }

  await h.runtime.triggerBrowserDownload('old-desktop', 'c1', '/var/log/syslog.gz')
  assert.deepEqual(order, ['prepare:syslog.gz', 'http:POST:/connections/c1/downloads', 'start:true'])

  // Picker cancellation or unsupported error rejects before any download ticket HTTP call
  order.length = 0
  transport.prepareDownload = async () => { order.push('prepare:cancelled'); throw new Error('user cancelled picker') }
  await assert.rejects(h.runtime.triggerBrowserDownload('old-desktop', 'c1', '/var/log/syslog.gz'), /user cancelled picker/)
  assert.deepEqual(order, ['prepare:cancelled'])

  // If startDownload throws after ticket creation, runtime cancels the core operation
  order.length = 0
  transport.prepareDownload = async () => destination
  transport.startDownload = async () => { throw new Error('start failed') }
  await assert.rejects(h.runtime.triggerBrowserDownload('old-desktop', 'c1', '/var/log/syslog.gz'), /start failed/)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cancelledOp, 'dl-op')
})
