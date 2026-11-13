const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const { BASE_READ_SCRIPT, DETAILS_READ_SCRIPT, MAX_NETWORK_BYTES, parseNetworkInventory, readNetworkInventory } = require('../../desktop/system/networkInventory');
const { createSystemBridge } = require('../../desktop/system/systemBridge');

const record = (key, body, code = 0) => `\nCHERY_NET_V1\t${key}\n${typeof body === 'string' ? body : JSON.stringify(body)}\nCHERY_NET_RC\t${code}\n`;
function snapshot({ ipCode = 0, resolved = true, driver = false } = {}) {
  return record('sysfs:2', 'name=enp1s0\npath=/sys/devices/pci0000:00/net/enp1s0\ndevicePath=/sys/devices/pci0000:00/0000:00:01.0\nbus=/sys/bus/pci\ndriver=/sys/bus/pci/drivers/virtio_net\nvendor=0x1af4\ndevice=0x1000\nflags=0x1003\ncarrier=1\nspeed=1000\nduplex=full\nrx_bytes=18446744073709551615\nmtu=1500') +
    record('sysfs:3', 'name=not-a-wlan-prefix\npath=/sys/devices/pci0000:00/net/odd\ndevicePath=/sys/devices/pci0000:00/0000:00:02.0\nwireless=1') +
    record('sysfs:4', 'name=veth0\npath=/sys/devices/virtual/net/veth0\nflags=0x1002\ncarrier=0') + record('sysfs-count', '3') +
    record('links', ipCode ? 'ip unavailable' : [
      { ifindex: 2, ifname: 'enp1s0', link_type: 'ether', address: '02:00:00:00:00:01', mtu: 1500, flags: ['UP', 'LOWER_UP'], operstate: 'UP' },
      { ifindex: 3, ifname: 'not-a-wlan-prefix', link_type: 'ether', flags: ['UP'], operstate: 'DOWN' },
      { ifindex: 4, ifname: 'veth0', link_type: 'ether', linkinfo: { info_kind: 'veth' }, flags: [], operstate: 'DOWN', master: 'br0' },
      { ifindex: 5, ifname: 'unknown0', flags: ['UP'], operstate: 'UNKNOWN' }
    ], ipCode) + record('addresses', ipCode ? 'missing' : [{ ifindex: 2, addr_info: [
      { family: 'inet', local: '192.0.2.7', prefixlen: 24, scope: 'global', broadcast: '192.0.2.255', valid_life_time: 3600 },
      { family: 'inet', local: '198.51.100.7', prefixlen: 32 },
      { family: 'inet6', local: '2001:db8::7', prefixlen: 64, scope: 'global', valid_life_time: 4294967295 },
      { family: 'inet6', local: 'fe80::7', prefixlen: 64, scope: 'link' }
    ] }], ipCode) + record('routes4', ipCode ? 'missing' : [
      { dst: 'default', gateway: '192.0.2.1', dev: 'enp1s0', metric: 100, protocol: 'dhcp' },
      { dst: 'default', gateway: '198.51.100.1', dev: 'other', metric: 300, table: 100 }
    ], ipCode) + record('routes6', ipCode ? 'missing' : [{ dst: 'default', gateway: 'fe80::1', dev: 'enp1s0', metric: 600 }], ipCode) +
    record('resolv-conf', 'nameserver 127.0.0.53\nsearch example.test') +
    record('resolved-dns', resolved ? 'Global: 9.9.9.9\nLink 2 (enp1s0): 192.0.2.53 2001:db8::53' : '', resolved ? 0 : 127) +
    record('resolved-domains', resolved ? 'Global: example.test\nLink 2 (enp1s0): ~internal.test' : '', resolved ? 0 : 127) +
    (driver ? record('driver-tool', '', 127) + record('driver:2', '', 127) + record('driver:3', '', 127) : '') + record('done', '');
}
const cap = (state, id) => state.capabilities.find(item => item.id === `network.${id}`);

test('network inventory covers hardware, wireless, down virtual and unknown interfaces without name guessing', () => {
  const state = parseNetworkInventory(snapshot());
  assert.equal(state.interfaces.length, 4);
  assert.deepEqual(state.interfaces.map(item => item.medium), ['ethernet', 'wireless', 'other', 'unknown']);
  assert.equal(state.interfaces[0].hardware.driver, 'virtio_net');
  assert.equal(state.interfaces[0].hardware.vendorId, '0x1af4');
  assert.equal(state.interfaces[0].statistics.rx_bytes, '18446744073709551615');
  assert.equal(state.interfaces[2].hardwareClass, 'virtual');
  assert.equal(state.interfaces[2].adminUp, false);
  assert.equal(state.interfaces[2].addresses.length, 0);
  assert.equal(state.interfaces[3].hardwareClass, 'unknown');
  assert.equal(cap(state, 'interfaces').readable, true);
});

test('network addresses preserve multiple IPv4/IPv6, masks and lifetimes without claiming DHCP', () => {
  const addresses = parseNetworkInventory(snapshot()).interfaces[0].addresses;
  assert.equal(addresses.length, 4);
  assert.equal(addresses[0].netmask, '255.255.255.0');
  assert.equal(addresses[1].netmask, '255.255.255.255');
  assert.equal(addresses[2].netmask, null);
  assert.equal(addresses[2].validLifetime, 4294967295);
  assert.equal(addresses[3].scope, 'link');
  assert.equal('method' in addresses[0], false);
});

test('network snapshot preserves distinct defaults and separates DNS stub, upstream and per-link domains', () => {
  const state = parseNetworkInventory(snapshot());
  assert.equal(state.routes.length, 3);
  assert.equal(state.routes[1].table, 100);
  assert.equal(state.routes[2].family, 'inet6');
  assert.deepEqual(state.dns.stubResolvers, ['127.0.0.53']);
  assert.deepEqual(state.dns.servers, ['9.9.9.9', '192.0.2.53', '2001:db8::53']);
  assert.deepEqual(state.dns.links[0].domains, ['~internal.test']);
  const fallback = parseNetworkInventory(snapshot({ resolved: false }));
  assert.equal(cap(fallback, 'dns').reasonCode, 'DNS_UPSTREAM_UNKNOWN');
  assert.equal(cap(fallback, 'dns').readable, true);
  assert.deepEqual(fallback.dns.servers, []);
  assert.deepEqual(fallback.dns.resolvConfServers, ['127.0.0.53']);
});

test('missing ip and optional ethtool only disable their parts, keeping sysfs interface inventory', () => {
  const state = parseNetworkInventory(snapshot({ ipCode: 127, driver: true }), { details: true });
  assert.equal(state.interfaces.length, 3);
  assert.equal(state.interfaces[0].adminUp, true);
  assert.equal(cap(state, 'interfaces').readable, true);
  assert.equal(cap(state, 'addresses').reasonCode, 'NETWORK_TOOL_MISSING');
  assert.equal(cap(state, 'routes').readable, false);
  assert.equal(cap(state, 'driver').reasonCode, 'NETWORK_TOOL_MISSING');
  assert.equal(cap(state, 'hardware').readable, true);
});

test('malformed or limited read is not mistaken for an empty machine; valid parts survive', () => {
  const empty = parseNetworkInventory('', { terminalCode: 'NETWORK_READ_TIMEOUT' });
  assert.equal(cap(empty, 'interfaces').readable, false);
  assert.equal(cap(empty, 'interfaces').reasonCode, 'NETWORK_READ_TIMEOUT');
  const partial = parseNetworkInventory(record('links', [{ ifindex: 2, ifname: 'keep' }]) + record('addresses', 'not-json'), { terminalCode: 'NETWORK_OUTPUT_LIMIT' });
  assert.equal(partial.interfaces[0].name, 'keep');
  assert.equal(cap(partial, 'addresses').readable, false);
  assert.equal(cap(partial, 'routes').reasonCode, 'NETWORK_OUTPUT_LIMIT');
  const routes = parseNetworkInventory(record('routes4', Array.from({ length: 1100 }, () => ({ dst: 'default' }))) + record('routes6', []));
  assert.equal(routes.routes.length, 1024);
  assert.equal(cap(routes, 'routes').reasonCode, 'NETWORK_OUTPUT_LIMIT');
});

test('fixed network scripts are valid POSIX shell and keep optional tools out of baseline collection', () => {
  for (const script of [BASE_READ_SCRIPT, DETAILS_READ_SCRIPT]) {
    execFileSync('sh', ['-n'], { input: script });
    assert.doesNotMatch(script, /sudo|apt-get|netplan|ip link set|RequestScan|nmcli/);
    assert.match(script, /"\$\{p##\*\/\}"/);
  }
  assert.doesNotMatch(BASE_READ_SCRIPT, /ethtool -i/);
  assert.match(DETAILS_READ_SCRIPT, /timeout 1s ethtool -i/);
});

function sshFixture(reply = snapshot()) {
  const f = { calls: [], streams: [], closed: 0 };
  f.conn = { state: 'connected', capabilities: new Map(), client: { exec(command, options, callback) {
    f.calls.push(command);
    const channel = new EventEmitter(); channel.stderr = new EventEmitter(); channel.close = () => { f.closed++; };
    f.streams.push(channel); callback(null, channel);
    if (reply !== null) setImmediate(() => { const data = Buffer.from(reply); for (let index = 0; index < data.length; index += 101) channel.emit('data', data.subarray(index, index + 101)); channel.emit('close', 0); });
  } } };
  return f;
}

test('SSH network reads coalesce in-flight requests, preserve UTF-8 and close their own channel', async () => {
  const f = sshFixture(record('links', [{ ifindex: 2, ifname: '中文网卡' }]) + record('done', ''));
  const first = readNetworkInventory(f.conn, 1000), second = readNetworkInventory(f.conn, 1000);
  assert.equal(first === second, true);
  assert.equal((await first).interfaces[0].name, '中文网卡');
  assert.equal(f.calls.length, 1);
  assert.equal(f.closed, 1);
});

test('SSH timeout and overflow are bounded; late callbacks and stderr errors are harmless', async () => {
  const f = sshFixture(null);
  const timed = await readNetworkInventory(f.conn, 5);
  assert.equal(cap(timed, 'interfaces').reasonCode, 'NETWORK_READ_TIMEOUT');
  assert.equal(f.closed, 1);
  assert.doesNotThrow(() => f.streams[0].stderr.emit('error', new Error('late')));
  const large = sshFixture(null);
  const reading = readNetworkInventory(large.conn, 1000);
  large.streams[0].emit('data', Buffer.alloc(MAX_NETWORK_BYTES + 1));
  assert.equal(cap(await reading, 'interfaces').reasonCode, 'NETWORK_OUTPUT_LIMIT');
  let late;
  const conn = { state: 'connected', client: { exec(_cmd, _opts, callback) { late = callback; } } };
  await readNetworkInventory(conn, 5);
  const channel = new EventEmitter(); channel.stderr = new EventEmitter(); let closed = false; channel.close = () => { closed = true; };
  late(null, channel);
  assert.equal(closed, true);
  assert.doesNotThrow(() => channel.emit('error', new Error('late')));
});

test('system bridge exposes baseline network without starting helper and keeps Wi-Fi capability independent', async () => {
  const f = sshFixture();
  f.conn.capabilities.set('network', { id: 'network', readable: false, writable: false, reasonCode: 'NM_NOT_RUNNING' });
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000 }, connectionManager: {
    getConnectionForOwner(_id, owner) { assert.equal(owner.requireConnected, true); return f.conn; },
    updateCapability(conn, id, value) { conn.capabilities.set(id, value); }
  } });
  const state = await bridge.getSystemState('c', {}, 'network');
  assert.equal(state.capability.readable, false);
  assert.equal(state.inventory.interfaces.length, 4);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0], BASE_READ_SCRIPT);
  assert.equal(f.conn.capabilities.get('network.interfaces').readable, true);
  assert.equal(f.conn.capabilities.get('network').reasonCode, 'NM_NOT_RUNNING');
});

test('network bridge does not publish late capability data after SSH disconnection', async () => {
  const f = sshFixture(null);
  let updates = 0;
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000 }, connectionManager: {
    getConnectionForOwner: () => f.conn, updateCapability() { updates++; }
  } });
  const reading = bridge.getSystemState('c', {}, 'network');
  f.conn.state = 'offline';
  f.streams[0].emit('data', Buffer.from(snapshot())); f.streams[0].emit('close', 0);
  await assert.rejects(reading, { code: 'INVALID_STATE' });
  assert.equal(updates, 0);
});

test('malformed JSON shapes disable only their sections instead of fabricating no devices or routes', () => {
  const state = parseNetworkInventory(snapshot() + record('links', [null, { ifindex: '2', ifname: 'bad' }]) +
    record('addresses', [{ ifindex: 2, addr_info: [{ family: 'inet', local: 'invalid', prefixlen: 99 }] }]) +
    record('routes4', [{ dst: 'default', nexthops: [null] }]) + record('routes6', [17]));
  assert.equal(state.interfaces.length, 3);
  assert.equal(cap(state, 'interfaces').readable, true);
  assert.equal(cap(state, 'addresses').reasonCode, 'NETWORK_OUTPUT_INVALID');
  assert.equal(cap(state, 'routes').readable, false);
  assert.equal(cap(state, 'routes').reasonCode, 'NETWORK_OUTPUT_INVALID');
  assert.equal(cap(state, 'dns').readable, true);
  const truncated = parseNetworkInventory(record('sysfs:2', 'name=kept\npath=/sys/devices/virtual/net/kept'), { terminalCode: 'NETWORK_OUTPUT_LIMIT' });
  assert.equal(cap(truncated, 'interfaces').readable, true);
  assert.equal(cap(truncated, 'interfaces').details.partial, true);
  assert.equal(cap(truncated, 'interfaces').reasonCode, 'NETWORK_OUTPUT_LIMIT');
});

test('permanent MAC and driver details are optional, tied to the observed interface and never fabricate zero MAC', () => {
  const identity = 'interface-name: enp1s0\ndevice-path: /sys/devices/pci0000:00/0000:00:01.0\n';
  const details = snapshot() + record('driver-tool', '') + record('driver:2', identity + 'driver: virtio_net\nversion: 1.2\nfirmware-version: FW-7') +
    record('permanent:2', identity + 'Permanent address: 02:aa:bb:cc:dd:01') + record('driver:3', 'Operation not permitted', 1);
  const state = parseNetworkInventory(details, { details: true });
  assert.equal(state.interfaces[0].hardware.permanentMac, '02:aa:bb:cc:dd:01');
  assert.equal(state.interfaces[0].hardware.driverVersion, '1.2');
  assert.equal(state.interfaces[0].hardware.firmwareVersion, 'FW-7');
  assert.equal(cap(state, 'driver').readable, true);
  assert.equal(cap(state, 'driver').details.partial, true);
  assert.equal(cap(state, 'driver').reasonCode, 'NETWORK_PERMISSION_DENIED');
  const replaced = parseNetworkInventory(details + record('driver:2', identity.replace('enp1s0', 'reused') + 'driver: other\nversion: stale') +
    record('permanent:2', identity + 'Permanent address: 00:00:00:00:00:00'), { details: true });
  assert.equal(replaced.interfaces[0].hardware.driverVersion, null);
  assert.equal(replaced.interfaces[0].hardware.driver, 'virtio_net');
  assert.equal(replaced.interfaces[0].hardware.permanentMac, null);
  const baseline = parseNetworkInventory(snapshot() + record('links', [{ ifindex: 2, ifname: 'enp1s0', permaddr: '02:aa:bb:cc:dd:02' }]));
  assert.equal(baseline.interfaces[0].hardware.permanentMac, '02:aa:bb:cc:dd:02');
});

test('index reuse between sysfs, link and address reads does not attach old hardware or IP to the replacement', () => {
  const state = parseNetworkInventory(snapshot() + record('links', [{ ifindex: 2, ifname: 'replacement' }]) +
    record('addresses', [{ ifindex: 2, ifname: 'enp1s0', addr_info: [{ family: 'inet', local: '192.0.2.10', prefixlen: 24 }] }]));
  assert.equal(state.interfaces[0].name, 'replacement');
  assert.equal(state.interfaces[0].hardwareClass, 'unknown');
  assert.equal(state.interfaces[0].hardware.driver, null);
  assert.equal(state.interfaces[0].addresses.length, 0);
  assert.equal(cap(state, 'hardware').details.partial, true);
});

test('IPv4 zero prefix, point-to-point peer, ECMP defaults and resolver suffixes remain distinct', () => {
  const state = parseNetworkInventory(snapshot() + record('addresses', [{ ifindex: 2, addr_info: [{ family: 'inet', local: '192.0.2.7', prefixlen: 0, address: '192.0.2.8/32' }] }]) +
    record('routes4', [{ dst: 'default', metric: 42, nexthops: [{ gateway: '192.0.2.1', dev: 'enp1s0', weight: 1 }, { gateway: '198.51.100.1', dev: 'veth0', weight: 2 }] }]) +
    record('resolv-conf', 'nameserver ::1\nnameserver 192.0.2.53') +
    record('resolved-dns', 'Global: [::1]:5353#local 127.0.0.53%enp1s0#local 9.9.9.9#dns.example\nLink 2 (enp1s0): 2001:db8::53'));
  assert.equal(state.interfaces[0].addresses[0].netmask, '0.0.0.0');
  assert.equal(state.interfaces[0].addresses[0].peer, '192.0.2.8/32');
  assert.equal(state.routes[0].nextHops.length, 2);
  assert.deepEqual(state.dns.servers, ['9.9.9.9#dns.example', '2001:db8::53']);
  assert.deepEqual(state.dns.stubResolvers, ['::1']);
});

test('network details bridge uses only its fixed optional read and cannot start helper or change Wi-Fi capability', async () => {
  const f = sshFixture(snapshot({ driver: true }));
  f.conn.capabilities.set('network', { id: 'network', readable: true, writable: true, reasonCode: null });
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000 }, connectionManager: {
    getConnectionForOwner: () => f.conn,
    updateCapability(conn, id, value) { conn.capabilities.set(id, value); }
  } });
  const state = await bridge.getSystemState('c', {}, 'network-details');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0], DETAILS_READ_SCRIPT);
  assert.equal(state.capability.writable, true);
  assert.equal(cap(state.inventory, 'driver').reasonCode, 'NETWORK_TOOL_MISSING');
  assert.equal(f.conn.capabilities.get('network').reasonCode, null);
});

function bridgeFixture(f) {
  return createSystemBridge({ config: { readTimeoutMs: 1000 }, connectionManager: {
    getConnectionForOwner: () => f.conn,
    updateCapability(conn, id, value) { conn.capabilities.set(id, { ...value }); }
  } });
}
const wifiCapability = () => ({ id: 'network', provider: 'NetworkManager', state: 'available', readable: true,
  writable: true, reasonCode: null, details: { checkpointTransactionVersion: 1 }, observedAt: 10 });

test('network bridge retains valid Wi-Fi state alongside independent baseline interfaces', async () => {
  const f = sshFixture();
  f.conn.capabilities.set('network', wifiCapability());
  const wifi = { section: 'network', observedAt: 20, capability: wifiCapability(),
    adapters: [{ id: 'wifi-1', name: 'wlan0' }], networks: [{ networkId: 'ssid-1' }] };
  f.conn.helperBridge = { ensureStarted: async () => {}, sendRequest: async (action, params) => {
    assert.equal(action, 'state.read'); assert.deepEqual(params, { section: 'network' }); return wifi;
  } };
  const state = await bridgeFixture(f).getSystemState('c', {}, 'network');
  assert.equal(state.adapters[0].id, 'wifi-1');
  assert.equal(state.networks[0].networkId, 'ssid-1');
  assert.equal(state.capability.writable, true);
  assert.equal(state.inventory.interfaces.length, 4);
  assert.equal(f.calls.length, 1);
});

for (const stage of ['ensureStarted', 'sendRequest']) {
  test(`network bridge keeps baseline data and publishes Wi-Fi failure when helper ${stage} fails`, async () => {
    const f = sshFixture();
    f.conn.capabilities.set('network', wifiCapability());
    f.conn.helperBridge = { ensureStarted: async () => {}, sendRequest: async () => {} };
    f.conn.helperBridge[stage] = async () => { throw Object.assign(new Error('helper unavailable'), { code: 'HELPER_UNAVAILABLE' }); };
    const state = await bridgeFixture(f).getSystemState('c', {}, 'network');
    assert.equal(state.inventory.interfaces.length, 4);
    assert.equal(cap(state.inventory, 'addresses').readable, true);
    assert.deepEqual(state.adapters, []);
    assert.equal(state.capability.readable, false);
    assert.equal(state.capability.writable, false);
    assert.equal(f.conn.capabilities.get('network').reasonCode, 'HELPER_UNAVAILABLE');
    assert.equal(f.conn.capabilities.get('network.interfaces').readable, true);
  });
}

for (const [name, response] of [
  ['missing snapshot', null],
  ['invalid capability', { capability: 'invalid', adapters: [], networks: [] }],
  ['invalid arrays', { capability: wifiCapability(), adapters: {}, networks: [] }]
]) {
  test(`network bridge rejects helper ${name} without losing baseline data`, async () => {
    const f = sshFixture();
    f.conn.capabilities.set('network', wifiCapability());
    f.conn.helperBridge = { ensureStarted: async () => {}, sendRequest: async () => response };
    const state = await bridgeFixture(f).getSystemState('c', {}, 'network');
    assert.equal(state.inventory.interfaces.length, 4);
    assert.deepEqual(state.adapters, []);
    assert.deepEqual(state.networks, []);
    assert.equal(state.capability.writable, false);
    assert.equal(f.conn.capabilities.get('network').reasonCode, 'HELPER_PROTOCOL_ERROR');
  });
}

test('older baseline capabilities held by a slow helper cannot overwrite newer detail diagnostics', async t => {
  let now = 100;
  t.mock.method(Date, 'now', () => now);
  const f = sshFixture();
  f.conn.capabilities.set('network', wifiCapability());
  let resolveWifi;
  const waiting = new Promise(resolve => { resolveWifi = resolve; });
  f.conn.helperBridge = { ensureStarted: async () => {}, sendRequest: () => waiting };
  const bridge = bridgeFixture(f);
  const old = bridge.getSystemState('c', {}, 'network');
  await new Promise(resolve => setImmediate(resolve));
  now = 200;
  await bridge.getSystemState('c', {}, 'network-details');
  resolveWifi({ capability: wifiCapability(), adapters: [], networks: [] });
  assert.equal((await old).inventory.observedAt, 100);
  for (const id of ['interfaces', 'addresses', 'routes', 'dns', 'hardware']) {
    assert.equal(f.conn.capabilities.get(`network.${id}`).observedAt, 200);
  }
  assert.equal(f.conn.capabilities.has('network.driver'), true);
});

for (const failed of [false, true]) {
  test(`late Wi-Fi ${failed ? 'failure' : 'success'} cannot replace a newer capability probe`, async () => {
    const f = sshFixture();
    f.conn.capabilities.set('network', wifiCapability());
    let finish, started;
    const called = new Promise(resolve => { started = resolve; });
    const waiting = new Promise((resolve, reject) => { finish = () => failed ? reject(new Error('old failure')) : resolve({ capability: wifiCapability(), adapters: [], networks: [] }); });
    f.conn.helperBridge = { ensureStarted: async () => {}, sendRequest: () => { started(); return waiting; } };
    const reading = bridgeFixture(f).getSystemState('c', {}, 'network');
    await called;
    const newer = { ...wifiCapability(), state: 'permission-denied', readable: false, writable: false, reasonCode: 'PERMISSION_DENIED', observedAt: 500 };
    f.conn.capabilities.set('network', newer);
    finish(); await reading;
    assert.equal(f.conn.capabilities.get('network').reasonCode, 'PERMISSION_DENIED');
    assert.equal(f.conn.capabilities.get('network').writable, false);
  });
}
