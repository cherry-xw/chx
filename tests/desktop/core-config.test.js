const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createLocalDesktopConfig, loadDesktopConfig } = require('../../desktop/config');
const { localControlPlaneProtection, controlPlaneProtection, createPublicTargetPolicy } = require('../../desktop/ssh/targetPolicy');
const { inspectCore } = require('../../scripts/export-desktop-core');

test('detached desktop retention is configurable independently of heartbeat detection', () => {
  const config = loadDesktopConfig({}, {});
  assert.equal(config.wsDeadMs, 45000);
  assert.equal(config.desktopDetachedTtlMs, 1800000);
  assert.equal(loadDesktopConfig({}, { DESKTOP_DETACHED_TTL_MS: '3600000' }).desktopDetachedTtlMs, 3600000);
  assert.equal(loadDesktopConfig({ desktopDetachedTtlMs: 60000 }, {}).desktopDetachedTtlMs, 60000);
  for (const value of ['0', '-1', 'bad', '1.5']) {
    assert.throws(() => loadDesktopConfig({}, { DESKTOP_DETACHED_TTL_MS: value }), /DESKTOP_DETACHED_TTL_MS/);
  }
});

test('local config shares limits without reading ambient cloud settings', () => {
  const keys = ['AUTH_INTERNAL_BASE_URL', 'AUTH_INTERNAL_SECRET', 'MAX_TEXT_BYTES', 'DESKTOP_PORT'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.AUTH_INTERNAL_BASE_URL = 'not-a-url';
    process.env.AUTH_INTERNAL_SECRET = 'do-not-inherit';
    process.env.MAX_TEXT_BYTES = 'not-a-number';
    process.env.DESKTOP_PORT = 'bad-port';
    const config = createLocalDesktopConfig({ port: 17863, frontendOrigin: `chrome-extension://${'a'.repeat(32)}`, sqlitePath: path.resolve('isolated.sqlite') });
    assert.equal(config.port, 17863);
    assert.equal(config.maxTextBytes, 2097152);
    assert.equal(config.authInternalBaseUrl, '');
    assert.equal(config.authInternalSecret, '');
    assert.equal(config.sshTargetMode, 'public');
    assert.equal(config.maxDesktopsPerUser, 4);
    assert.equal(config.allowedOrigins[0], `chrome-extension://${'a'.repeat(32)}`);
    assert.throws(() => loadDesktopConfig(), /configuration/);
  } finally {
    for (const key of keys) if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
  }
});

test('local control protection needs no authentication URL and preserves cloud protection', () => {
  const interfaces = { eth0: [{ address: '192.168.1.7' }] };
  const local = localControlPlaneProtection({ port: 17863 }, interfaces);
  const policy = createPublicTargetPolicy(local);
  assert.equal(policy.isAllowed('127.0.0.1', 17863), false);
  assert.equal(policy.isAllowed('192.168.1.7', 17863), false);
  assert.equal(policy.isAllowed('127.0.0.1', 22), true);
  assert.equal(policy.isAllowed('169.254.169.254', 22), false);
  const cloud = controlPlaneProtection({ port: 4010, authInternalBaseUrl: 'http://127.0.0.1:4000' }, interfaces);
  assert.equal(createPublicTargetPolicy(cloud).isAllowed('192.168.1.7', 4000), false);
});

test('local web config is explicit and does not invent an extension identity', () => {
  const sqlitePath = path.resolve('isolated-web.sqlite');
  const config = createLocalDesktopConfig({ mode: 'web', port: 17864, frontendOrigin: 'http://127.0.0.1:17864', sqlitePath });
  assert.equal(config.port, 17864);
  assert.equal(config.authInternalBaseUrl, '');
  assert.deepEqual(config.allowedOrigins, ['http://127.0.0.1:17864']);
  assert.throws(() => createLocalDesktopConfig({ port: 17864, frontendOrigin: 'http://127.0.0.1:17864', sqlitePath }), /exact origin/);
  assert.throws(() => createLocalDesktopConfig({ mode: 'web', port: 17864, frontendOrigin: 'http://192.168.1.2:17864', sqlitePath }), /exact origin/);
  assert.throws(() => createLocalDesktopConfig({ mode: 'web', port: 17864, frontendOrigin: 'http://127.0.0.1:17863', sqlitePath }), /exact origin/);
});

test('exported source dependency closure excludes cloud launchers and deployment', () => {
  const { sources, dependencyNames } = inspectCore();
  assert.equal(sources.has('desktop/app.js'), true);
  assert.equal([...sources.keys()].some((file) => /(?:bin|deploy|helper)\//.test(file)), false);
  assert.deepEqual(dependencyNames, ['better-sqlite3', 'busboy', 'cors', 'express', 'nanoid', 'ssh2', 'ws']);
});
