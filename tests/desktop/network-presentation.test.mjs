import assert from 'node:assert/strict'
import test from 'node:test'
import { currentNetworkLinks, networkInterfaceTags, networkKeyFields, settingsInterfaceGroups, sortedInterfaces, usefulAddresses } from '../../src/features/desktop/shell/networkPresentation.ts'

const address = (ip, family = 'inet', scope = 'global') => ({ address: ip, family, scope, prefixLength: family === 'inet' ? 24 : 64 })
const device = (name, overrides = {}) => ({ id: name, name, ifindex: 1, kind: 'ether', medium: 'ethernet', hardwareClass: 'hardware', adminUp: true, carrier: true, operstate: 'up', addresses: [address('10.1.2.3')], ...overrides })
const route = (device, metric = 100, family = 'inet') => ({ device, metric, family, destination: 'default', nextHops: [] })

test('network presentation: stable route/link sorting hides loopback and idle virtual devices without mutating the snapshot', () => {
  const interfaces = [device('lo', { kind: 'loopback', addresses: [address('127.0.0.1', 'inet', 'host')] }),
    device('veth0', { hardwareClass: 'virtual', medium: 'other', adminUp: false, carrier: false, addresses: [] }),
    device('enp9', { addresses: [], carrier: false }), device('wlan0', { medium: 'wireless' }), device('enp2'), device('enp1')]
  const inventory = { interfaces, routes: [route('wlan0', 50), route('enp2', 100)] }
  const original = JSON.stringify(inventory)
  assert.deepEqual(sortedInterfaces(inventory).map(item => item.name), ['wlan0', 'enp2', 'enp1', 'enp9'])
  assert.deepEqual(sortedInterfaces(inventory, true).map(item => item.name), ['wlan0', 'enp2', 'enp1', 'enp9', 'veth0', 'lo'])
  assert.equal(JSON.stringify(inventory), original)
})

test('network presentation: IPv4 and lower metric default routes sort first, including multipath devices and active bridges', () => {
  const inventory = { interfaces: [device('enp1'), device('enp2'), device('br0', { hardwareClass: 'virtual', medium: 'other' })],
    routes: [route('enp1', 0, 'inet6'), route(null, 20), route('enp2', 30)] }
  inventory.routes[1].nextHops.push({ device: 'br0', gateway: '10.1.2.1' })
  assert.deepEqual(sortedInterfaces(inventory).map(item => item.name), ['br0', 'enp2', 'enp1'])
  assert.deepEqual(currentNetworkLinks({ inventory }).map(item => item.name), ['br0', 'enp2', 'enp1'])
})

test('network presentation: settings folds active and idle virtual/system interfaces but retains default-route and unknown devices', () => {
  const inventory = { interfaces: [
    device('lo', { kind: 'loopback', hardwareClass: 'virtual', medium: 'other' }),
    device('veth0', { hardwareClass: 'virtual', medium: 'other' }),
    device('docker0', { hardwareClass: 'virtual', medium: 'other', carrier: false, addresses: [] }),
    device('tun0', { hardwareClass: 'virtual', medium: 'other' }),
    device('br0', { hardwareClass: 'virtual', medium: 'other' }),
    device('unknown0', { hardwareClass: 'unknown', medium: 'unknown', carrier: false, addresses: [] }),
    device('wlan0', { medium: 'wireless', adminUp: false, addresses: [] }), device('veth-named-hardware'),
    device('virtual-wifi', { hardwareClass: 'virtual', medium: 'wireless' }), device('virtual-wired', { hardwareClass: 'virtual' })
  ], routes: [route('tun0', 0, 'inet6'), { ...route(null, 10), nextHops: [{ device: 'br0' }] }] }
  const before = JSON.stringify(inventory)
  const groups = settingsInterfaceGroups(inventory)
  assert.deepEqual(groups.common.map(item => item.name), ['br0', 'tun0', 'veth-named-hardware', 'virtual-wifi', 'virtual-wired', 'unknown0', 'wlan0'])
  assert.deepEqual(groups.system.map(item => item.name), ['veth0', 'docker0', 'lo'])
  assert.equal(groups.common.length + groups.system.length, inventory.interfaces.length)
  assert.equal(JSON.stringify(inventory), before)
  // Tray/tile policy is unchanged: it may retain an active virtual interface.
  assert.equal(sortedInterfaces(inventory).some(item => item.name === 'veth0'), true)
})

test('network presentation: settings regroups routes without hiding unknown types or losing any interfaces', () => {
  assert.deepEqual(settingsInterfaceGroups(), { common: [], system: [] })
  const item = device('br0', { hardwareClass: 'virtual', medium: 'other', adminUp: false, addresses: [] })
  const inventory = { interfaces: [item], routes: [route('br0')] }
  assert.deepEqual(settingsInterfaceGroups(inventory).common.map(item => item.name), ['br0'])
  inventory.routes = []
  assert.deepEqual(settingsInterfaceGroups(inventory).system.map(item => item.name), ['br0'])
  item.hardwareClass = 'unknown'
  assert.deepEqual(settingsInterfaceGroups(inventory).common.map(item => item.name), ['br0'])
})

test('network presentation: excludes only low-value addresses, keeps private IPv4 and IPv6 ULA, and restores all on demand', () => {
  const item = device('enp1', { addresses: [address('::1', 'inet6', 'host'), address('0:0:0:0:0:0:0:1', 'inet6'),
    address('127.4.5.6'), address('169.254.1.2'), address('fe80::1234', 'inet6'), address('febf::1234', 'inet6'),
    address('fd00::1', 'inet6'), address('192.168.1.2'), address('172.16.1.2'), address('10.1.2.3')] })
  assert.deepEqual(usefulAddresses(item).map(item => item.address), ['10.1.2.3', '172.16.1.2', '192.168.1.2', 'fd00::1'])
  assert.equal(usefulAddresses(item, true).length, 10)
})

test('network presentation: never promotes a down link, loopback or link-local address to the current IP', () => {
  const inventory = { interfaces: [device('enp1', { carrier: false }), device('lo', { kind: 'loopback' }),
    device('wlan0', { medium: 'wireless', addresses: [address('fe80::1', 'inet6')] })], routes: [route('enp1')] }
  assert.deepEqual(currentNetworkLinks({ inventory }), [])
  assert.deepEqual(currentNetworkLinks(null), [])
})

test('network presentation: key fields keep DNS scope honest and bound summaries without dropping full values', () => {
  const item = device('enp1', { mac: '02:00:00:00:00:01', addresses: [address('192.168.1.2'), address('192.168.1.3'), address('fd00::1', 'inet6')] })
  const inventory = { interfaces: [item], routes: [], capabilities: [{ id: 'network.addresses', readable: true }],
    dns: { links: [{ ifindex: item.ifindex, servers: ['192.168.1.1', 'fd00::53'] }], servers: ['203.0.113.53'], stubResolvers: ['127.0.0.53'] } }
  const before = JSON.stringify(inventory)
  assert.deepEqual(networkKeyFields(inventory, item), [
    ['IPv4', '192.168.1.2/24\n192.168.1.3/24'], ['IPv6', 'fd00::1/64'], ['接口 DNS', '192.168.1.1\nfd00::53'], ['MAC 地址', item.mac]
  ])
  assert.equal(networkKeyFields(inventory, item, { summary: true })[0][1], '192.168.1.2/24（另 1 项）')
  assert.equal(JSON.stringify(inventory), before)
  inventory.dns.links = []
  assert.deepEqual(networkKeyFields(inventory, item)[2], ['系统 DNS', '203.0.113.53'])
  inventory.dns.servers = []
  assert.deepEqual(networkKeyFields(inventory, item)[2], ['本地 DNS stub', '127.0.0.53'])
})

test('network presentation: absent, unreadable, hidden and IPv6-only address states are distinct', () => {
  const item = device('wlan0', { medium: 'wireless', addresses: [address('fd00::1', 'inet6'), address('fe80::1', 'inet6', 'link')] })
  const inventory = { interfaces: [item], routes: [], capabilities: [{ id: 'network.addresses', readable: true }] }
  assert.deepEqual(networkKeyFields(inventory, item).slice(0, 2), [['IPv4', '未分配'], ['IPv6', 'fd00::1/64']])
  assert.equal(currentNetworkLinks({ inventory })[0].family, 'IPv6')
  item.addresses.shift()
  assert.equal(networkKeyFields(inventory, item)[1][1], '其他地址已收起')
  assert.equal(networkKeyFields(inventory, item, { all: true })[1][1], 'fe80::1/64')
  inventory.capabilities[0].readable = false
  assert.equal(networkKeyFields(inventory, item)[0][1], '地址未取得')
})

test('network presentation: tags identify actual link state and multipath default routes, never internet or bare-metal claims', () => {
  const item = device('enp1')
  const inventory = { routes: [{ ...route(null), nextHops: [{ device: item.name }] }] }
  assert.deepEqual(networkInterfaceTags(item, inventory), [
    { label: '有线', tone: 'neutral' }, { label: '硬件关联', tone: 'neutral' },
    { label: '链路已连接', tone: 'success' }, { label: '默认路由', tone: 'info' }
  ])
  assert.equal(networkInterfaceTags({ ...item, adminUp: false })[2].label, '已停用')
  assert.equal(networkInterfaceTags({ ...item, carrier: false })[2].label, '无链路')
  assert.equal(networkInterfaceTags({ ...item, carrier: null, operstate: null })[2].label, '链路状态未知')
  assert.equal(networkInterfaceTags({ ...item, hardwareClass: 'virtual' })[1].label, '软件虚拟')
})
