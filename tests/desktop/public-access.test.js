const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createGuestSessions, createRateLimiter, requestSource } = require('../../desktop/auth/publicAccess');
const { createPublicTargetPolicy, addressKey, controlPlaneProtection, parseProtectedEndpoints, METADATA_ADDRESSES, nat64Alias } = require('../../desktop/ssh/targetPolicy');
const { canonicalizeHost } = require('../../desktop/utils/schemas');
const { loadDesktopConfig } = require('../../desktop/config');
const { createConnectionManager } = require('../../desktop/ssh/connectionManager');
const { createIntrospectClient } = require('../../desktop/auth/introspectClient');
const { buildEgressRules, runNft } = require('../../desktop/deploy/public-egress');

test('guest tokens isolate subjects, expire without renewal, revoke and do not survive restart', async () => {
  let clock = 100;
  const revoked = [];
  const sessions = createGuestSessions({ now: () => clock, ttlMs: 50, onRevoke: (value) => revoked.push(value) });
  const a = sessions.issue('source'), b = sessions.issue('source');
  assert.match(a.token, /^[\w-]{43}$/);
  const identity = sessions.introspect(`Guest ${a.token}`);
  assert.notEqual(identity.userId, sessions.introspect(`Guest ${b.token}`).userId);
  assert.throws(() => sessions.introspect(`Guest ${b.token}`, identity.siteSessionId), { code: 'GUEST_SESSION_EXPIRED' });
  assert.throws(() => createGuestSessions().introspect(`Guest ${a.token}`), { code: 'GUEST_SESSION_EXPIRED' });
  const client = createIntrospectClient({ config: { sshTargetMode: 'public' }, guestSessions: sessions,
    directIntrospect: async () => ({ status: 401, ok: false }) });
  await assert.rejects(client.introspect('invalid-account'), { code: 'AUTH_EXPIRED' });
  sessions.revoke(`Guest ${b.token}`);
  assert.throws(() => sessions.introspect(`Guest ${b.token}`), { code: 'GUEST_SESSION_EXPIRED' });
  clock = 150;
  assert.throws(() => sessions.introspect(`Guest ${a.token}`), { code: 'GUEST_SESSION_EXPIRED' });
  assert.equal(revoked.length, 2);
});

test('guest session limits evict the oldest same-source session instead of rejecting new guests', () => {
  let clock = 1000;
  const revoked = [];
  const sessions = createGuestSessions({ now: () => clock, ttlMs: 60000, onRevoke: (value) => revoked.push(value) });
  const tokens = [];
  for (let index = 0; index < 8; index += 1) tokens.push(sessions.issue('ip-a').token);
  sessions.issue('ip-b');
  // The 9th same-source guest replaces the oldest one instead of a 429.
  const replacement = sessions.issue('ip-a');
  assert.equal(sessions.introspect(`Guest ${replacement.token}`).source, 'ip-a');
  assert.throws(() => sessions.introspect(`Guest ${tokens[0]}`), { code: 'GUEST_SESSION_EXPIRED' });
  assert.equal(sessions.introspect(`Guest ${tokens[1]}`).source, 'ip-a');
  assert.deepEqual(revoked.map((item) => item.source), ['ip-a']);
  // Expiry still ages sessions out independently of the eviction path.
  clock = 61000;
  sessions.prune();
  assert.throws(() => sessions.introspect(`Guest ${tokens[1]}`), { code: 'GUEST_SESSION_EXPIRED' });
});

test('source limits only trust loopback proxy, canonicalize mapped IPv4 and group IPv6 /64', () => {
  const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers });
  assert.equal(requestSource(req('8.8.8.8', { 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '1.1.1.1' })), '8.8.8.8');
  assert.equal(requestSource(req('127.0.0.1', { 'x-real-ip': '::FFFF:8.8.8.8' })), '8.8.8.8');
  assert.equal(requestSource(req('2001:4860:4860::8888')), requestSource(req('2001:4860:4860:0:1234::1')));
  let now = 0;
  const limiter = createRateLimiter({ now: () => now, capacity: 2 });
  limiter.consume('one', 1);
  assert.throws(() => limiter.consume('one', 1), (err) => err.code === 'RATE_LIMITED' && err.details.retryAfterSeconds === 60);
  limiter.consume('two', 1);
  assert.throws(() => limiter.consume('three', 1), { code: 'RATE_LIMITED' });
  now = 60000;
  limiter.consume('three', 1);
  const sessions = createGuestSessions();
  const guestTokens = [];
  for (let i = 0; i < 8; i++) guestTokens.push(sessions.issue('source').token);
  // Same-source replacement: the 9th guest evicts the oldest session, not a 429.
  const ninth = sessions.issue('source');
  assert.throws(() => sessions.introspect(`Guest ${guestTokens[0]}`), { code: 'GUEST_SESSION_EXPIRED' });
  assert.doesNotThrow(() => sessions.introspect(`Guest ${ninth.token}`));
});

test('public targets allow existing LAN, tunnel, link-local, loopback and same-host SSH without category blocks', async () => {
  const protection = controlPlaneProtection(loadDesktopConfig({ sshTargetMode: 'public', sshProtectedEndpoints: '10.0.0.1:4000,[fc00::1]:4010' }));
  const policy = createPublicTargetPolicy(protection);
  for (const host of ['127.0.0.1', '10.0.0.1', '100.64.0.1', '169.254.1.2', '172.16.0.1', '192.168.0.1',
    '198.18.1.1', '168.63.129.16', '::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2001::1234', '2002:a00:1::1',
    'fc00::1', 'fe80::1%eth0', '8.8.8.8', '2606:4700:4700::1111']) {
    assert.equal(await policy.resolve(host, 22), host);
  }
  for (const host of ['2130706433', '0x7f000001', '127.1', '0177.0.0.1']) assert.equal(await policy.resolve(canonicalizeHost(host), 22), '127.0.0.1');
  assert.equal(addressKey('::ffff:8.8.8.8'), '8.8.8.8');
  assert.equal(policy.isAllowed('10.0.0.1', 2222), true);
  assert.equal(policy.isAllowed('invalid', 22), false);
});

test('only control-plane IP+ports and exact cloud metadata are protected, including DNS and numeric aliases', async () => {
  const protection = controlPlaneProtection(loadDesktopConfig({ sshTargetMode: 'public', sshProtectedEndpoints: '10.0.0.1:4000,[fc00::1]:4010' }), { eth0: [{ address: '192.168.0.5' }] });
  const policy = createPublicTargetPolicy(protection);
  for (const [host, port] of [['10.0.0.1', 4000], ['::ffff:10.0.0.1', 4000], ['64:ff9b::a00:1', 4000],
    ['fc00::1', 4010], ['127.0.0.2', 4010], ['::1', 4000], ['192.168.0.5', 4010], ['64:ff9b::7f00:2', 4000]]) {
    await assert.rejects(policy.resolve(host, port), { code: 'TARGET_NOT_ALLOWED' });
    assert.equal(await policy.resolve(host, 22), host);
  }
  for (const address of METADATA_ADDRESSES.flatMap((ip) => [ip, ...(nat64Alias(ip) ? [nat64Alias(ip), `::ffff:${ip}`] : [])])) {
    for (const port of [22, 80, 443]) assert.equal(policy.isAllowed(address, port), false, address);
  }
  const mixed = (addresses) => createPublicTargetPolicy({ ...protection, lookup: async () => addresses.map((address) => ({ address })) });
  assert.equal(await mixed(['8.8.4.4', '10.0.0.1']).resolve('mixed.example', 22), '8.8.4.4');
  await assert.rejects(mixed(['8.8.4.4', '10.0.0.1']).resolve('mixed.example', 4000), { code: 'TARGET_NOT_ALLOWED' });
  await assert.rejects(mixed(['8.8.4.4', '169.254.169.254']).resolve('metadata.example', 22), { code: 'TARGET_NOT_ALLOWED' });
  await assert.rejects(createPublicTargetPolicy({ lookup: async () => { throw new Error('ENOTFOUND'); } }).resolve('missing.example', 22), { code: 'DNS_RESOLUTION_FAILED' });
});

test('endpoint configuration rejects whole-host bans, wildcards and unpinned authentication hosts', () => {
  for (const entry of ['10.0.0.1', '10.0.0.0/8:22', '*:4000', 'localhost:4000', '[::1]:0', '10.0.0.1:65536']) assert.throws(() => parseProtectedEndpoints(entry), /SSH_PROTECTED_ENDPOINTS/);
  assert.throws(() => loadDesktopConfig({ sshTargetMode: 'public', sshDeniedTargets: '10.0.0.1' }), /Migrate SSH_DENIED_TARGETS/);
  assert.throws(() => controlPlaneProtection(loadDesktopConfig({ sshTargetMode: 'public', authInternalBaseUrl: 'http://localhost:4000' })), /fixed IP/);
});

test('DNS reservations enforce single-active and global limits before awaits, reject late results and actual socket mismatch', async (t) => {
  let resolve;
  const client = new EventEmitter(); client.end = () => {};
  client.connect = (options) => { client.options = options; client._sock = { remoteAddress: '127.0.0.1', remotePort: options.port }; };
  const config = loadDesktopConfig({ sshTargetMode: 'public', maxConnectionsGlobal: 1 });
  const manager = createConnectionManager({ config, desktopRepo: {}, taskRegistry: {},
    dnsLookup: () => new Promise((done) => { resolve = done; }), sshClientFactory: () => client });
  t.after(() => manager.shutdown());
  const owner = { userId: 'guest:a', siteSessionId: 'guest-session:a', source: 'source', accessExpiresAt: Date.now() + 10000 };
  const first = manager.createDesktop({ ...owner, clientInstanceId: 'one' });
  const second = manager.createDesktop({ ...owner, clientInstanceId: 'two' });
  const target = { host: 'public.example', port: 22, username: 'user' };
  const pending = manager.startAttempt(first.desktopId, owner, target);
  await assert.rejects(manager.startAttempt(first.desktopId, owner, target), { code: 'RESOURCE_BUSY' });
  await assert.rejects(manager.startAttempt(second.desktopId, owner, target), { code: 'LIMIT_EXCEEDED' });
  resolve([{ address: '8.8.4.4' }]);
  const attempt = await pending;
  assert.equal(client.options.host, '8.8.4.4');
  client.emit('connect');
  assert.equal(manager.attempts.get(attempt.attemptId).error.code, 'TARGET_NOT_ALLOWED');
  const late = manager.startAttempt(second.desktopId, owner, target);
  manager.closeDesktop(second.desktopId);
  resolve([{ address: '8.8.4.4' }]);
  await assert.rejects(late, { code: 'AUTH_EXPIRED' });
});

test('manager never opens protected endpoints and pins both IP and port before host verification', async (t) => {
  const clients = [];
  const config = loadDesktopConfig({ sshTargetMode: 'public' });
  const manager = createConnectionManager({ config, desktopRepo: {}, taskRegistry: {}, sshClientFactory: () => {
    const client = new EventEmitter(); client.end = () => {};
    client.connect = (options) => { client.options = options; client._sock = { remoteAddress: options.host, remotePort: options.port }; };
    clients.push(client); return client;
  } });
  t.after(() => manager.shutdown());
  const owner = { userId: 'guest:b', siteSessionId: 'guest-session:b', source: 'source', accessExpiresAt: Date.now() + 10000 };
  const desktop = manager.createDesktop({ ...owner, clientInstanceId: 'one' });
  for (const target of [{ host: '127.0.0.1', port: 4000 }, { host: '::1', port: 4010 }, { host: '169.254.169.254', port: 22 }]) {
    await assert.rejects(manager.startAttempt(desktop.desktopId, owner, { ...target, username: 'user' }), { code: 'TARGET_NOT_ALLOWED' });
  }
  assert.equal(clients.length, 0);
  const result = await manager.startAttempt(desktop.desktopId, owner, { host: '127.0.0.1', port: 22, username: 'user' });
  clients[0].emit('connect');
  assert.equal(manager.attempts.get(result.attemptId).state, 'connecting');
  clients[0]._sock.remotePort = 4000;
  let accepted;
  clients[0].options.hostVerifier(Buffer.from('not reached'), (value) => { accepted = value; });
  assert.equal(accepted, false);
  assert.equal(manager.attempts.get(result.attemptId).error.code, 'TARGET_NOT_ALLOWED');
});

test('egress generator scopes only the dedicated UID, preserves other tables and keeps minimal fixed exceptions', () => {
  const protection = controlPlaneProtection(loadDesktopConfig({ sshProtectedEndpoints: '10.0.0.1:4000,[fc00::1]:4010' }));
  const rules = buildEgressRules({ uid: 997, protection, dnsAddresses: ['9.9.9.9'], authUrl: 'http://127.0.0.1:4000', replace: true });
  assert.match(rules, /^delete table inet chery_desktop\ntable inet chery_desktop/);
  assert.match(rules, /meta skuid 997 jump restricted/);
  assert.match(rules, /ip daddr 127\.0\.0\.1 tcp dport 4000 counter accept/);
  assert.match(rules, /ip daddr 9\.9\.9\.9 udp dport 53 counter accept/);
  assert.match(rules, /fib daddr type local tcp dport \{ 4010, 4000 \} counter reject/);
  assert.match(rules, /ip daddr 10\.0\.0\.1 tcp dport 4000 counter reject/);
  assert.match(rules, /ip6 daddr fc00::1 tcp dport 4010 counter reject/);
  assert.match(rules, /ip daddr 169\.254\.169\.254 counter reject/);
  assert.match(rules, /ip6 daddr 64:ff9b::a9fe:a9fe counter reject/);
  assert.match(rules, /meta l4proto tcp counter accept/);
  assert.doesNotMatch(rules, /flush|hook input|hook forward|2000::\/3|10\.0\.0\.0\/8|100\.64\.0\.0\/10|192\.168\.0\.0\/16|fib daddr type local counter/);
  assert.doesNotMatch(rules, /9\.9\.9\.9.*reject/);
  assert.throws(() => buildEgressRules({ uid: 0, protection, dnsAddresses: [], authUrl: 'http://evil/' }));
});

test('egress preflight does not depend on desktop PATH and reports missing administrator tools clearly', () => {
  const result = runNft(['-c', '-f', '-'], { input: 'rules' }, (command, args, options) => {
    assert.equal(command, '/usr/sbin/nft');
    assert.deepEqual(args, ['-c', '-f', '-']);
    assert.equal(options.input, 'rules');
    return { status: 0, stdout: '', stderr: '' };
  });
  assert.equal(result.status, 0);
  assert.throws(() => runNft([], {}, () => ({ error: new Error('ENOENT') })), /Cannot execute nft: ENOENT/);
});
