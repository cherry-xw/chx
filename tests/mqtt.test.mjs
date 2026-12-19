import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { effectScope } from 'vue'
import { topicError, useMqttSession } from '../src/pages/main/mqtt/useMqttSession.ts'

const config = {
  protocol: 'wss://',
  url: 'broker.example.test/mqtt',
  clientId: 'test-client',
  username: 'test',
  password: 'test',
  friendName: '测试设备'
}
class FakeClient extends EventEmitter {
  ended = false
  subscriptions = []
  unsubscribed = []
  grant = 1
  async subscribeAsync(topic, options) {
    this.subscriptions.push({ topic, ...options })
    return [{ topic, qos: this.grant }]
  }
  async unsubscribeAsync(topic) {
    this.unsubscribed.push(topic)
  }
  end(force) {
    this.ended = force
    this.emit('close')
  }
}
function setup(t) {
  const clients = []
  const options = []
  const scope = effectScope()
  const session = scope.run(() =>
    useMqttSession((url, opts) => {
      options.push({ url, ...opts })
      const client = new FakeClient()
      clients.push(client)
      return client
    })
  )
  t.after(() => scope.stop())
  const open = () => {
    session.connect(config)
    const client = clients.at(-1)
    client.emit('connect')
    return client
  }
  return { session, clients, options, open, scope }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('single-use MQTT credentials are never reused on transport loss', (t) => {
  const { session, clients, options } = setup(t)
  session.connect({ ...config, singleUse: true })
  assert.equal(options[0].reconnectPeriod, 0)
  assert.equal(session.activeConfig.value.password, '')
  clients[0].emit('connect')
  clients[0].emit('close')
  assert.equal(session.state.value, 'error')
  assert.equal(clients[0].ended, true)
})

test('relay controls use the displayed sequence, refresh after events, renew tickets and clear revoked data', async (t) => {
  const transportModule =
    'data:text/javascript,export const transport = {}; export const tServe = (...args) => ({ sync: transport.request(...args) })'
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '@/api/cloudOrigin')
        return next(new URL('../src/api/cloudOrigin.ts', import.meta.url).href, context)
      if (specifier === '@/api/devices')
        return next(new URL('../src/api/devices.ts', import.meta.url).href, context)
      if (specifier === './useMqttSession') return next('./useMqttSession.ts', context)
      if (specifier === './index' && context.parentURL.endsWith('/api/devices.ts')) {
        return next(transportModule, context)
      }
      return next(specifier, context)
    }
  })
  t.after(() => hooks.deregister())
  const { useRelayControl } = await import('../src/pages/main/mqtt/useRelayControl.ts')
  const { transport } = await import(transportModule)
  const deviceId = 'esp01-112233aabbcc'
  const state = { sessionId: '87a492bcf13d8e20', seq: 1, relay: true }
  const device = {
    deviceId,
    model: 'ESP-01S',
    productionStatus: 'ready',
    state,
    online: true,
    fresh: true,
    commands: []
  }
  const second = {
    ...device,
    deviceId: 'esp01-223344556677',
    state: { sessionId: 'bcf13d8e2087a492', seq: 8, relay: false }
  }
  const unsupported = { deviceId: 'sensor-112233aabbcc', online: true, fresh: true }
  const sent = []
  const secondCommands = []
  let tickets = 0
  let listRequests = 0
  let revoked = false
  const registered = { ...device, online: false, fresh: false, state: null }
  let rows = [registered, second, unsupported]
  transport.request = async (path, method, body) => {
    if (revoked) throw Response.json({ msg: '设备授权已撤销' }, { status: 403 })
    if (path === '/iot/devices' && method === 'GET') {
      listRequests++
      return { status: true, data: rows }
    }
    if (path === '/iot/mqtt-ticket' && method === 'POST') {
      return {
        status: true,
        data: { clientId: `web_${++tickets}`, password: 'ticket', topic: 'events' }
      }
    }
    if (path === `/iot/devices/${deviceId}/commands` && method === 'POST') {
      sent.push(body)
      throw new Error('connection lost')
    }
    if (path === `/iot/devices/${second.deviceId}/commands` && method === 'POST') {
      secondCommands.push(body)
      return { status: true, data: { requestId: body.requestId, status: 'pending' } }
    }
    throw new Error(`Unexpected request ${method} ${path}`)
  }
  globalThis.location = new URL('https://site.test/main/mqtt')
  t.after(() => {
    delete globalThis.location
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  t.after(() => scope.stop())
  const relay = scope.run(useRelayControl)
  const connections = []
  relay.feed.connect = (options) => {
    connections.push(options)
    relay.feed.state.value = 'connected'
  }
  relay.feed.subscribe = async (topic, qos) => {
    relay.feed.subscriptions.value = [{ topic, qos, active: true }]
    return true
  }
  await tick()
  assert.equal(connections[0].url, 'site.test/api/iot/mqtt')
  assert.equal(connections[0].protocol, 'wss://')
  assert.equal(connections[0].singleUse, true)
  assert.deepEqual(relay.feed.subscriptions.value, [{ topic: 'events', qos: 1, active: true }])
  assert.equal(relay.devices.value[0].deviceId, deviceId)
  assert.equal(relay.devices.value[0].online, false)
  assert.equal(relay.devices.value[0].state, null)
  await relay.send(relay.devices.value[0])
  assert.equal(sent.length, 0)
  rows = [device, second, unsupported]
  relay.feed.received.value++
  await tick()
  const displayed = relay.devices.value[0]
  assert.equal(displayed.online, true)
  relay.send({ ...displayed, online: false }, false)
  relay.send({ ...displayed, fresh: false }, false)
  assert.equal(sent.length, 0)
  relay.send(displayed, false)
  relay.send(displayed, false)
  relay.send(relay.devices.value[1], true)
  relay.send(relay.devices.value[2], true)
  assert.deepEqual([...relay.sending], [deviceId, second.deviceId])
  await tick()
  assert.equal(relay.sending.size, 0)
  assert.equal(relay.commandErrors.size, 1)
  assert.match(relay.commandErrors.get(deviceId), /结果未知/)
  assert.equal(relay.actionError.value, '')
  assert.equal(secondCommands.length, 1)
  assert.equal(secondCommands[0].sessionId, second.state.sessionId)
  assert.equal(secondCommands[0].expectedSeq, 8)
  assert.equal(secondCommands[0].relay, true)
  const pending = { ...secondCommands[0], status: 'pending' }
  rows = [device, { ...second, commands: [pending] }]
  await relay.refresh()
  await relay.send(relay.devices.value[1], true)
  await relay.send(relay.devices.value[1])
  assert.equal(secondCommands.length, 1)
  assert.equal(relay.devices.value[1].state.relay, false)
  rows = [device, { ...second, commands: [{ ...pending, status: 'unknown' }] }]
  t.mock.timers.tick(1500)
  await tick()
  assert.equal(relay.devices.value[1].commands[0].status, 'unknown')
  assert.equal(relay.devices.value[1].state.relay, false)
  assert.equal(secondCommands.length, 1)
  assert.match(sent[0].requestId, /^[a-zA-Z0-9_.:-]{1,48}$/)
  assert.deepEqual(sent, [
    {
      requestId: sent[0].requestId,
      action: 'set',
      relay: false,
      sessionId: state.sessionId,
      expectedSeq: 1
    }
  ])
  rows = [{ ...device, state: { ...state, seq: 2, relay: false } }]
  relay.feed.received.value++
  await tick()
  assert.equal(relay.devices.value[0].state.seq, 2)
  rows = [{ ...rows[0], online: false, fresh: false }]
  relay.feed.received.value++
  await tick()
  assert.equal(relay.devices.value[0].deviceId, deviceId)
  assert.equal(relay.devices.value[0].online, false)
  assert.equal(relay.devices.value[0].state.seq, 2)
  relay.feed.state.value = 'error'
  await tick()
  t.mock.timers.tick(3000)
  await tick()
  assert.deepEqual(
    connections.map((item) => item.clientId),
    ['web_1', 'web_2']
  )
  assert.equal(sent.length, 1)
  relay.feed.messages.value = [
    { payload: JSON.stringify({ deviceId, authVersion: 1 }) },
    { payload: JSON.stringify({ deviceId: second.deviceId, authVersion: 1 }) }
  ]
  rows = [second]
  await relay.refresh()
  assert.deepEqual(
    relay.feed.messages.value.map((item) => JSON.parse(item.payload).deviceId),
    [second.deviceId]
  )
  assert.equal(relay.commandErrors.has(deviceId), false)
  assert.equal(relay.refreshed.value, false)
  const before = listRequests
  const refresh = relay.refreshManually()
  assert.equal(relay.refreshing.value, true)
  await Promise.all([refresh, relay.refreshManually()])
  assert.equal(listRequests, before + 1)
  assert.equal(relay.refreshing.value, false)
  assert.equal(relay.refreshed.value, true)
  t.mock.timers.tick(3000)
  assert.equal(relay.refreshed.value, false)
  relay.credentials.value = { deviceId, bindCode: 'temporary', expiresAt: null }
  revoked = true
  await relay.refreshManually()
  assert.equal(relay.refreshing.value, false)
  assert.equal(relay.refreshed.value, false)
  assert.equal(relay.devices.value.length, 0)
  assert.equal(relay.credentials.value, undefined)
  assert.equal(relay.feed.connected.value, false)
  assert.match(relay.loadError.value, /授权已撤销/)
})

test('MQTT topic validation enforces wildcard levels and encoded length', () => {
  for (const topic of ['sensors/+/temperature', 'devices/#', '#', '/a', '中文/温度'])
    assert.equal(topicError(topic), '')
  for (const topic of ['', '  ', 'a/#/b', 'a+/', 'a/#b', 'a\0b', '中'.repeat(22000)])
    assert.notEqual(topicError(topic), '')
})
test('cancel stops transport and stale events cannot revive a session', (t) => {
  const { session, clients, options } = setup(t)
  session.connect(config)
  assert.equal(session.state.value, 'connecting')
  assert.equal(options[0].clientId, 'chx_test-client')
  assert.equal(options[0].resubscribe, false)
  session.disconnect()
  clients[0].emit('connect')
  clients[0].emit('error', new Error('late error'))
  assert.equal(clients[0].ended, true)
  assert.equal(session.state.value, 'idle')
  assert.equal(session.connected.value, false)
})
test('subscriptions require broker acknowledgement; rejection never produces active UI', async (t) => {
  const { session, open } = setup(t)
  assert.equal(await session.subscribe('a', 0), false)
  const client = open()
  client.grant = 128
  assert.equal(await session.subscribe('a', 1), false)
  assert.equal(session.subscriptions.value.length, 0)
  assert.match(session.error.value, /拒绝/)
  client.grant = 1
  assert.equal(await session.subscribe('a', 1), true)
  assert.deepEqual(session.subscriptions.value, [{ topic: 'a', qos: 1, active: true }])
  await session.unsubscribe('a')
  assert.deepEqual(client.unsubscribed, ['a'])
  assert.equal(session.subscriptions.value.length, 0)
})
test('network loss marks subscriptions inactive and restores them after reconnect', async (t) => {
  const { session, open } = setup(t)
  const client = open()
  await session.subscribe('sensor/+', 1)
  client.emit('close')
  assert.equal(session.state.value, 'reconnecting')
  assert.equal(session.subscriptions.value[0].active, false)
  client.emit('connect')
  await tick()
  assert.equal(session.connected.value, true)
  assert.equal(session.subscriptions.value[0].active, true)
  assert.equal(client.subscriptions.length, 2)
})
test('cancelled pending requests cannot alter a replacement connection', async (t) => {
  const { session, open, clients } = setup(t)
  const first = open()
  let acknowledge
  first.subscribeAsync = () =>
    new Promise((resolve) => {
      acknowledge = resolve
    })
  const pending = session.subscribe('pending', 1)
  session.disconnect()
  open()
  acknowledge([{ topic: 'pending', qos: 1 }])
  assert.equal(await pending, false)
  assert.equal(session.subscriptions.value.length, 0)
  assert.equal(session.state.value, 'connected')
  assert.equal(clients.length, 2)
})
test('close and immediate reconnect cannot apply a stale subscription response', async (t) => {
  const { session, open } = setup(t)
  const client = open()
  let acknowledge
  client.subscribeAsync = () =>
    new Promise((resolve) => {
      acknowledge = resolve
    })
  const pending = session.subscribe('pending', 0)
  client.emit('close')
  client.emit('connect')
  acknowledge([{ topic: 'pending', qos: 0 }])
  assert.equal(await pending, false)
  assert.equal(session.subscriptions.value.length, 0)
  assert.equal(session.error.value, '')
})
test('message history bounds memory and preserves accurate counts and packet metadata', (t) => {
  const { session, open } = setup(t)
  const client = open()
  for (let i = 0; i < 305; i++)
    client.emit('message', 'sensor/temp', Buffer.from('23'), { qos: 1, retain: true })
  assert.equal(session.messages.value.length, 300)
  assert.equal(session.received.value, 305)
  assert.equal(session.receivedBytes.value, 610)
  assert.equal(session.messages.value[0].id, 6)
  assert.equal(session.messages.value[0].retain, true)
  client.emit('message', 'large', Buffer.alloc(20000, 65), { qos: 0, retain: false })
  assert.equal(session.messages.value.at(-1).payload.length, 16384)
  assert.equal(session.messages.value.at(-1).bytes, 20000)
  assert.equal(session.messages.value.at(-1).truncated, true)
  session.clearMessages()
  assert.equal(session.messages.value.length, 0)
  assert.equal(session.received.value, 0)
})
test('changing device clears previous topics and messages', async (t) => {
  const { session, open } = setup(t)
  const client = open()
  await session.subscribe('private/device-1', 1)
  client.emit('message', 'private/device-1', Buffer.from('hello'), { qos: 0, retain: false })
  session.connect({ ...config, clientId: 'device-2' })
  assert.equal(session.subscriptions.value.length, 0)
  assert.equal(session.messages.value.length, 0)
  assert.equal(client.ended, true)
})
test('connection deadline exits loading state and closes transport', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { session, clients } = setup(t)
  session.connect(config)
  t.mock.timers.tick(10000)
  assert.equal(session.state.value, 'error')
  assert.equal(session.busy.value, false)
  assert.equal(clients[0].ended, true)
  assert.match(session.error.value, /超时/)
})
test('scope disposal closes a live session', (t) => {
  const { scope, open } = setup(t)
  const client = open()
  scope.stop()
  assert.equal(client.ended, true)
})

test('unacknowledged subscription times out and late acknowledgement cannot create a hidden subscription', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { session, open } = setup(t)
  const client = open()
  let acknowledge
  client.subscribeAsync = () =>
    new Promise((resolve) => {
      acknowledge = resolve
    })
  const pending = session.subscribe('silent-broker', 1)
  t.mock.timers.tick(8000)
  assert.equal(await pending, false)
  acknowledge([{ topic: 'silent-broker', qos: 1 }])
  await Promise.resolve()
  assert.equal(client.ended, true)
  assert.equal(session.state.value, 'error')
  assert.equal(session.pendingTopics.value.size, 0)
  assert.equal(session.subscriptions.value.length, 0)
})
