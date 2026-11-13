import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import { setImmediate as turn } from 'node:timers/promises'

const mockApi = `data:text/javascript,${encodeURIComponent(`
  const creator = (authorized) => (path, method, body, options) => {
    const controller = new AbortController();
    return { abort(reason) { controller.abort(reason) }, async promise(observe) {
      const response = await fetch('/api' + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...options.headers, ...(authorized ? { Authorization: 'website-token' } : {}) }, signal: controller.signal });
      observe({ response: { result: response } });
      if (!response.ok) throw response;
      return options.responseType === 'blob' ? response.blob() : response.json();
    } };
  };
  export default creator(false);
  export const tServe = creator(true);
  export function getAccessToken() { return null; }
  export function getRefreshToken() { return null; }
  export function clearToken() {}
  export function hasTokenPair() { return false; }
  export function onTokenCleared() { return () => {}; }
  export function onTokenSessionChanged() { return () => {}; }
  export function refreshSessionToken() { return Promise.resolve(false); }
`)}`
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === '@/api' || specifier === '@/api/middleware/token') return { url: mockApi, shortCircuit: true }
  if (specifier.startsWith('@/')) return nextResolve(new URL(`../../src/${specifier.slice(2)}.ts`, import.meta.url).href, context)
  return nextResolve(specifier, context)
} })
const { ExtensionDesktopTransport } = await import('../../src/features/desktop/transport/extension.ts')
const { LocalDirectDesktopTransport } = await import('../../src/features/desktop/transport/localDirect.ts')
const { parseLocalDirectAddress, validateDirectPath } = await import('../../src/api/localDirect.ts')
const api = await import('../../src/api/desktop.ts')
const { localDownloadSummary } = await import('../../src/features/desktop/transport/downloadStatus.ts')
hooks.deregister()

const config = { bridgeVersion: 1, extensionId: 'a'.repeat(32), allowedWebOrigins: ['https://ssh.chery.invalid'], defaultPort: 17863, websiteUrl: 'https://ssh.chery.invalid/desktop' }
const fixtures = JSON.parse(fs.readFileSync(new URL('../../../../tests/desktop-bridge/fixtures/http-routes.json', import.meta.url)))
function event() { const listeners = new Set(); return { addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener), emit: value => { for (const listener of listeners) listener(value) } } }
function bridge(t, { respondHttp = true } = {}) {
  const oldWindow = globalThis.window, oldFetch = globalThis.fetch
  globalThis.window = { location: { origin: config.allowedWebOrigins[0] } }
  const sent = [], cloud = []
  const port = { onMessage: event(), onDisconnect: event(), disconnect() { this.onDisconnect.emit() }, postMessage(message) {
    sent.push(message)
    const reply = (type, payload) => queueMicrotask(() => port.onMessage.emit({ ...message, type, pageContextId: 'page-1', payload }))
    if (message.type === 'hello') reply('hello.result', { pageContextId: 'page-1', extensionVersion: '0.1.0', runtime: { state: 'ready', version: '0.1.0', coreRevision: 'revision', instanceId: 'instance', bootId: 'boot' }, capabilities: ['http', 'websocket', 'arraybuffer', 'native-download', 'response-ack'], limits: {} })
    if (message.type === 'session.open') reply('session.open.result', { ownerScope: 'local:pair', expiresAt: Date.now() + 600000 })
    if (message.type === 'session.close') reply('session.close.result', { closed: true })
    if (message.type === 'ws.open') reply('ws.opened', { socketId: 'socket-1' })
    if (message.type === 'download.start') reply('download.started', { operationId: message.payload.operationId, downloadId: 42 })
    if (message.type === 'http.request' && respondHttp) reply('http.response', { status: 200, headers: { 'content-type': 'application/json' }, bodyKind: 'json', body: { status: true, msg: 'ok', data: { items: [] } } })
    if (message.type === 'request.cancel') {
      const original = sent.find(candidate => candidate.requestId === message.payload.targetRequestId)
      queueMicrotask(() => port.onMessage.emit({ ...original, type: 'bridge.error', pageContextId: 'page-1', payload: { code: 'REQUEST_ABORTED', message: '已取消', retryable: false } }))
      reply('request.cancel.result', { accepted: true })
    }
  } }
  globalThis.fetch = async (url, options) => { cloud.push({ url, options }); return Response.json({ status: true, msg: 'ok', data: { items: [] } }) }
  const transport = new ExtensionDesktopTransport(config, { connect: () => port })
  t.after(async () => { await transport.release().catch(() => {}); globalThis.window = oldWindow; globalThis.fetch = oldFetch; api.clearDesktopIdentity() })
  const emit = (type, payload) => port.onMessage.emit({ bridgeVersion: 1, generation: sent[0].generation, pageContextId: 'page-1', type, payload })
  return { transport, port, sent, cloud, emit }
}
test('probe creates no session; local operations never use website credentials while account CRUD remains cloud', async t => {
  const { transport, sent, cloud } = bridge(t)
  await transport.probe('client')
  assert.equal(sent.some(message => message.type === 'session.open'), false)
  await transport.prepare('client')
  api.setDesktopIdentity('local', undefined, transport)
  api.setDesktopRequestContext('desktop', 'local:pair')
  await api.listHostKeys()
  await api.listProfiles()
  const local = sent.find(message => message.type === 'http.request')
  assert.equal(local.payload.path, '/api/desktop/host-trust')
  assert.equal(Object.keys(local.payload.headers).some(key => key.toLowerCase() === 'authorization'), false)
  assert.equal(cloud.length, 1)
  assert.equal(cloud[0].options.headers.Authorization, 'website-token')
  assert.equal('X-Desktop-ID' in cloud[0].options.headers, false)
  await turn()
  assert.equal(sent.some(message => message.type === 'http.response.ack' && message.payload.targetRequestId === local.requestId), true)
})
test('shared route fixtures preserve body types, query encoding, idempotency and optional fields', async t => {
  const { transport, sent } = bridge(t)
  await transport.prepare('client')
  for (const fixture of fixtures) {
    await transport.request(fixture.path.slice('/api/desktop'.length) + (fixture.query ? `?${new URLSearchParams(fixture.query)}` : ''), { method: fixture.method, body: fixture.body ? { ...fixture.body, optional: undefined } : undefined, headers: { 'Idempotency-Key': 'same-user-intent' }, responseKind: fixture.responseKind })
  }
  const messages = sent.filter(message => message.type === 'http.request')
  assert.equal(messages.length, fixtures.length)
  assert.equal(messages[1].payload.body.path, '/home/u/旧文件.txt')
  assert.equal(Object.hasOwn(messages[1].payload.body, 'optional'), false)
  assert.equal(messages[3].payload.query.path, '/home/u/中文')
  assert.equal(messages[1].payload.headers['Idempotency-Key'], 'same-user-intent')
})
test('already-aborted requests post nothing, pending cancellation and Port interruption reject without cloud fallback', async t => {
  const { transport, port, sent, cloud } = bridge(t, { respondHttp: false })
  await transport.prepare('client')
  const before = sent.length
  await assert.rejects(transport.request('/host-trust', { method: 'GET', headers: {}, responseKind: 'json', signal: AbortSignal.abort() }), { code: 'REQUEST_ABORTED' })
  assert.equal(sent.length, before)
  const controller = new AbortController()
  const pending = transport.request('/host-trust', { method: 'GET', headers: {}, responseKind: 'json', signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, { code: 'REQUEST_ABORTED' })
  const disconnected = transport.request('/host-trust', { method: 'GET', headers: {}, responseKind: 'json' })
  port.onDisconnect.emit()
  await assert.rejects(disconnected, { code: 'LOCAL_CHANNEL_INTERRUPTED' })
  assert.equal(cloud.length, 0)
})
test('WS bridge ACK only follows delivery; terminal ACK remains an explicit business frame; gaps close context', async t => {
  const { transport, emit, sent } = bridge(t)
  await transport.prepare('client')
  const frames = [], closed = []
  const socket = transport.openControl({ desktopId: 'd', ticket: 'ticket' }, { onFrame: frame => frames.push(frame.type), onError: error => { throw error }, onClose: code => closed.push(code) })
  await turn()
  emit('ws.event', { socketId: 'socket-1', bridgeSeq: 1, frame: { v: 1, type: 'terminal.output', payload: { data: '5Lit5paH' } } })
  assert.deepEqual(frames, ['terminal.output'])
  assert.equal(sent.filter(message => message.type === 'event.ack').length, 1)
  assert.equal(sent.some(message => message.type === 'ws.send'), false)
  socket.send(JSON.stringify({ v: 1, type: 'terminal.ack', payload: { outputSeq: 1, processedBytes: 6 } }))
  assert.equal(sent.find(message => message.type === 'ws.send').payload.frame.type, 'terminal.ack')
  emit('page.challenge', { nonce: 'nonce' })
  assert.equal(sent.at(-1).type, 'page.alive')
  emit('ws.event', { socketId: 'socket-1', bridgeSeq: 3, frame: { v: 1, type: 'terminal.output', payload: {} } })
  assert.deepEqual(closed, [4003])
})
test('native download sends no URL or stream and core errors win over browser completion', async t => {
  const { transport, sent } = bridge(t)
  await transport.prepare('client')
  await transport.startDownload({ desktopId: 'd', operationId: 'op', ticket: 'secret-ticket', expiresAt: Date.now() + 1000 })
  assert.deepEqual(Object.keys(sent.at(-1).payload).sort(), ['expiresAt', 'operationId', 'ticket'])
  assert.match(localDownloadSummary({ state: 'failed', error: { code: 'SOURCE_CHANGED' } }, { state: 'complete' }), /不能视为成功/)
  assert.match(localDownloadSummary({ state: 'sent-to-browser' }, { state: 'complete' }), /未进行落盘哈希校验/)
  assert.match(localDownloadSummary({ state: 'running' }, { state: 'complete' }), /核心结果待核对/)
})

function directInfo(mappingId = 'map-1') {
  return { directProtocolVersion: 1, desktopProtocolVersion: 1, instanceId: 'inst-1', bootId: 'boot-1', mappingId, generation: 1 }
}
function directSession(token = 't'.repeat(32), mappingId = 'map-1') {
  const now = Date.now()
  return {
    sessionId: 'sess-1', token, ownerScope: `local-direct:${mappingId}`,
    expiresAt: now + 600000, absoluteExpiresAt: now + 3600000, instanceId: 'inst-1', bootId: 'boot-1',
    mapping: { id: mappingId, generation: 1, keyVersion: 1, name: '家庭映射', target: { protocol: 'ssh', host: '192.168.1.20', port: 22 }, browserProtocol: 'http-ws' }
  }
}

test('local-direct address and path validators enforce strict loopback/RFC1918 and path boundaries', () => {
  assert.deepEqual(parseLocalDirectAddress(' http://localhost:17865/ '), { origin: 'http://localhost:17865', lan: false })
  assert.deepEqual(parseLocalDirectAddress('http://127.0.0.1:17865'), { origin: 'http://127.0.0.1:17865', lan: false })
  assert.deepEqual(parseLocalDirectAddress('http://10.0.0.9:17865'), { origin: 'http://10.0.0.9:17865', lan: true })
  assert.deepEqual(parseLocalDirectAddress('http://172.16.0.1:17865'), { origin: 'http://172.16.0.1:17865', lan: true })
  assert.deepEqual(parseLocalDirectAddress('http://172.31.255.254:17865'), { origin: 'http://172.31.255.254:17865', lan: true })
  assert.deepEqual(parseLocalDirectAddress('http://192.168.1.8:65535'), { origin: 'http://192.168.1.8:65535', lan: true })
  for (const invalid of [
    'https://localhost:17865', 'http://localhost:1023', 'http://localhost:65536',
    'http://localhost:17865/api', 'http://user:pass@localhost:17865',
    'http://127.000.000.001:17865', 'http://0x7f.0.0.1:17865', 'http://2130706433:17865',
    'http://172.15.0.1:17865', 'http://172.32.0.1:17865', 'http://169.254.1.1:17865', 'http://8.8.8.8:17865', 'http://[::1]:17865'
  ]) assert.throws(() => parseLocalDirectAddress(invalid), { code: 'LOCAL_DIRECT_INVALID_ADDRESS' })

  for (const validPath of [
    '/api/local-direct/v1/info', '/api/local-direct/v1/sessions', '/api/local-direct/v1/sessions/sess-1', '/api/local-direct/v1/sessions/sess-1/renew',
    '/api/desktop/desktops', '/api/desktop/connections/c1/files/entries?path=%2Fhome%2Fu%2F%E4%B8%AD%E6%96%87', '/api/desktop/downloads/op-1/content'
  ]) assert.doesNotThrow(() => validateDirectPath(validPath))
  for (const badPath of [
    '/api/other/route', '/api/desktop/../secret', '/api/desktop/files/%2e%2e/secret',
    '/api/desktop/files/%2fetc', '/api/desktop/files/%5cetc', '/api/desktop/files/%252fetc', '/api/desktop/files#hash'
  ]) assert.throws(() => validateDirectPath(badPath), { code: 'LOCAL_DIRECT_INVALID_PATH' })
})

test('local-direct transport admission exchanges accessKey for private token, enforces fixed target and single-flight renewal', async t => {
  const oldFetch = globalThis.fetch
  const calls = []
  let renewResolve, renewCount = 0
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options })
    if (url.endsWith('/api/local-direct/v1/info')) return Response.json({ status: true, data: directInfo(), msg: 'ok' })
    if (url.endsWith('/api/local-direct/v1/sessions') && options.method === 'POST') return Response.json({ status: true, data: directSession('s'.repeat(40)), msg: 'ok' })
    if (url.endsWith('/api/local-direct/v1/sessions/sess-1/renew')) {
      renewCount++
      return new Promise(resolve => { renewResolve = () => resolve(Response.json({ status: true, data: { sessionId: 'sess-1', expiresAt: Date.now() + 900000 }, msg: 'ok' })) })
    }
    if (url.endsWith('/api/local-direct/v1/sessions/sess-1') && options.method === 'DELETE') return Response.json({ status: true, data: { closed: true }, msg: 'ok' })
    return Response.json({ status: true, data: { items: [] }, msg: 'ok' })
  }
  const transport = new LocalDirectDesktopTransport('http://192.168.1.8:17865')
  t.after(async () => { await transport.release().catch(() => {}); globalThis.fetch = oldFetch; api.clearDesktopIdentity() })

  const summary = await transport.connect('map-access-key', 'client-1')
  assert.equal('token' in summary, false)
  assert.equal('token' in transport.summary(), false)
  assert.equal(calls[0].options.targetAddressSpace, 'local')
  assert.equal(calls[0].options.credentials, 'omit')
  assert.equal(JSON.parse(calls[1].options.body).accessKey, 'map-access-key')

  assert.doesNotThrow(() => transport.assertTarget('192.168.1.20', 22))
  assert.throws(() => transport.assertTarget('192.168.1.21', 22), { code: 'LOCAL_DIRECT_TARGET_MISMATCH' })
  assert.throws(() => transport.assertTarget('192.168.1.20', 2222), { code: 'LOCAL_DIRECT_TARGET_MISMATCH' })

  await assert.rejects(transport.request('/host-trust', { method: 'GET', headers: { Authorization: 'Bearer website-token' }, responseKind: 'json' }), { code: 'LOCAL_DIRECT_INVALID_HEADER' })
  await transport.request('/host-trust', { method: 'GET', headers: { 'X-Desktop-ID': 'd1' }, responseKind: 'json' })
  assert.equal(calls.at(-1).options.headers.Authorization, `LocalDirect ${'s'.repeat(40)}`)

  const r1 = transport.renewSession()
  const r2 = transport.renewSession()
  await turn()
  assert.equal(renewCount, 1)
  renewResolve()
  await Promise.all([r1, r2])
})

test('local-direct late or mismatched session admission revokes only at its own origin', async t => {
  const oldFetch = globalThis.fetch
  const calls = []
  let finishSession
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options })
    if (url.endsWith('/info')) return Response.json({ status: true, data: directInfo('map-a'), msg: 'ok' })
    if (url.endsWith('/sessions') && options.method === 'POST') {
      return new Promise(resolve => { finishSession = data => resolve(Response.json({ status: true, data, msg: 'ok' })) })
    }
    return Response.json({ status: true, data: { closed: true }, msg: 'ok' })
  }
  t.after(() => { globalThis.fetch = oldFetch })

  const t1 = new LocalDirectDesktopTransport('http://127.0.0.1:17865')
  const p1 = t1.connect('key-1', 'client-1')
  await turn()
  // Release while /sessions POST is still pending; late reply must be revoked at 127.0.0.1:17865
  await t1.release()
  finishSession(directSession('late'.repeat(8), 'map-a'))
  await assert.rejects(p1, { code: 'REQUEST_ABORTED' })
  const revoke1 = calls.find(c => c.options.method === 'DELETE')
  assert.equal(revoke1.url, 'http://127.0.0.1:17865/api/local-direct/v1/sessions/sess-1')
  assert.equal(revoke1.options.headers.Authorization, `LocalDirect ${'late'.repeat(8)}`)

  // Mismatched mappingId in session response must also be revoked at its origin and rejected
  calls.length = 0
  const t2 = new LocalDirectDesktopTransport('http://127.0.0.1:17866')
  const p2 = t2.connect('key-2', 'client-2')
  await turn()
  finishSession(directSession('badm'.repeat(8), 'map-wrong'))
  await assert.rejects(p2, { code: 'LOCAL_DIRECT_INVALID_RESPONSE' })
  const revoke2 = calls.find(c => c.options.method === 'DELETE')
  assert.equal(revoke2.url, 'http://127.0.0.1:17866/api/local-direct/v1/sessions/sess-1')
})

test('local-direct streaming download writes chunks, rejects non-binary error bodies without writing, and aborts + cancels core on interruption', async t => {
  const oldFetch = globalThis.fetch, oldWindow = globalThis.window
  const calls = [], events = []
  let mode = 'success'
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options })
    if (url.endsWith('/info')) return Response.json({ status: true, data: directInfo(), msg: 'ok' })
    if (url.endsWith('/sessions') && options.method === 'POST') return Response.json({ status: true, data: directSession('d'.repeat(36)), msg: 'ok' })
    if (url.includes('/downloads/') && url.endsWith('/content')) {
      if (mode === 'json-error') return new Response(JSON.stringify({ status: false, msg: 'bad ticket' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (mode === 'short-read') {
        const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.close() } })
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '5' } })
      }
      const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array([10, 20, 30])); c.close() } })
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '3' } })
    }
    return Response.json({ status: true, data: {}, msg: 'ok' })
  }
  const written = [], aborted = [], closed = []
  const makeDest = () => ({
    async createWritable() {
      return {
        async write(chunk) { written.push(...chunk) },
        async close() { closed.push(true) },
        async abort() { aborted.push(true) }
      }
    }
  })
  globalThis.window = { showSaveFilePicker: async () => makeDest() }
  const transport = new LocalDirectDesktopTransport('http://127.0.0.1:17865')
  transport.onDownload(state => events.push(state))
  t.after(async () => { await transport.release().catch(() => {}); globalThis.fetch = oldFetch; globalThis.window = oldWindow })
  await transport.connect('key-ok', 'client-1')

  const dest1 = await transport.prepareDownload('report.bin')
  await transport.startDownload({ desktopId: 'd1', operationId: 'op-ok', ticket: 'tk-1', expiresAt: Date.now() + 10000, destination: dest1 })
  await turn(); await turn()
  assert.deepEqual(written, [10, 20, 30])
  assert.equal(closed.length, 1)
  assert.equal(events.at(-1).state, 'complete')
  assert.equal(events.at(-1).source, 'file-system')
  assert.equal(calls.find(c => c.url.endsWith('/op-ok/content')).options.body.toString(), 'ticket=tk-1')
  assert.match(localDownloadSummary({ state: 'sent-to-browser' }, events.at(-1)), /文件写入已完成/)
  assert.match(localDownloadSummary({ state: 'failed', error: { code: 'ERR' } }, events.at(-1)), /不能视为成功/)

  // Non-binary response never opens createWritable and cancels core operation
  mode = 'json-error'
  written.length = 0
  await transport.startDownload({ desktopId: 'd1', operationId: 'op-json', ticket: 'tk-2', expiresAt: Date.now() + 10000, destination: makeDest() })
  await turn(); await turn()
  assert.equal(written.length, 0)
  assert.equal(events.at(-1).state, 'interrupted')
  assert.equal(calls.some(c => c.url.endsWith('/api/desktop/operations/op-json/cancel')), true)

  // Length mismatch aborts writer and cancels core operation
  mode = 'short-read'
  await transport.startDownload({ desktopId: 'd1', operationId: 'op-short', ticket: 'tk-3', expiresAt: Date.now() + 10000, destination: makeDest() })
  await turn(); await turn()
  assert.equal(aborted.length, 1)
  assert.equal(events.at(-1).state, 'interrupted')
  assert.equal(calls.some(c => c.url.endsWith('/api/desktop/operations/op-short/cancel')), true)
})
