const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { buildProductionPackageJson, buildProductionLockfile } = require('../../scripts/build');
const { createDesktopNotices } = require('../../../../tools/desktop-notices.cjs');

const root = path.resolve(__dirname, '../..');
const checker = path.join(root, 'desktop/bin/check-config.js');

test('deployment preflight is offline, redacts the secret, ignores the site .env and creates no database', (t) => {
  const directory = fs.mkdtempSync('/tmp/opencode/desktop-config-');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const guard = path.join(directory, 'guard.cjs');
  fs.writeFileSync(guard, `
    const deny = () => { throw new Error('PREFLIGHT_SIDE_EFFECT'); };
    require('node:net').Server.prototype.listen = deny;
    require('node:net').Socket.prototype.connect = deny;
    globalThis.fetch = deny;
    const Module = require('node:module'); const load = Module._load;
    Module._load = function(id, ...args) {
      if (id === 'better-sqlite3') return class { constructor() { deny(); } };
      return load.call(this, id, ...args);
    };
  `);
  fs.writeFileSync(path.join(directory, '.env'), 'AUTH_INTERNAL_SECRET=site-secret-must-not-load\nDESKTOP_PORT=invalid\n');
  const run = (extra = {}) => spawnSync(process.execPath, ['-r', guard, checker], {
    cwd: directory, encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH, ...extra }
  });
  const missing = run();
  assert.equal(missing.status, 1);
  assert.doesNotMatch(missing.stderr, /site-secret|DESKTOP_PORT:|PREFLIGHT_SIDE_EFFECT/);
  const secret = randomBytes(32).toString('hex');
  const database = path.join(directory, 'not-created', 'desktop.db');
  fs.writeFileSync(path.join(directory, '.env.desktop'), `DESKTOP_PORT=4010\nFRONTEND_ORIGIN=https://desktop.example.test\nAUTH_INTERNAL_BASE_URL=http://127.0.0.1:4000\nAUTH_INTERNAL_SECRET=${secret}\nSSH_ALLOWED_TARGETS=192.0.2.1:22\nDESKTOP_SQLITE_PATH=${database}\n`);
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).valid, true);
  assert.doesNotMatch(valid.stdout + valid.stderr, new RegExp(secret));
  assert.equal(fs.existsSync(path.dirname(database)), false);
  const placeholder = run({ AUTH_INTERNAL_SECRET: 'replace-with-a-random-secret-before-starting' });
  assert.equal(placeholder.status, 1);
  assert.doesNotMatch(placeholder.stdout + placeholder.stderr, /replace-with-a-random-secret-before-starting/);
  const alternate = path.join(directory, 'alternate.env');
  fs.writeFileSync(alternate, 'DESKTOP_PORT=invalid\n');
  assert.equal(run({ DESKTOP_ENV_FILE: alternate }).status, 1);
  assert.equal(run({ DESKTOP_ENV_FILE: path.join(directory, 'missing.env') }).status, 1);
  assert.equal(run({ DESKTOP_SQLITE_PATH: 'relative.db' }).status, 1);
  assert.equal(run({ SSH_TARGET_MODE: 'public' }).status, 1);
  const publicConfig = { SSH_TARGET_MODE: 'public', SSH_PROTECTED_ENDPOINTS: '127.0.0.1:4000,[::1]:4010' };
  const publicResult = run(publicConfig);
  assert.equal(publicResult.status, 0, publicResult.stderr);
  assert.equal(JSON.parse(publicResult.stdout).protectedEndpointCount, 2);
  assert.equal(run({ ...publicConfig, SSH_DENIED_TARGETS: '8.8.8.8' }).status, 1);
  assert.equal(run({ ...publicConfig, SSH_PROTECTED_ENDPOINTS: '10.0.0.1' }).status, 1);
  assert.equal(run({ ...publicConfig, AUTH_INTERNAL_BASE_URL: 'http://localhost:4000' }).status, 1);
  assert.equal(fs.existsSync(path.dirname(database)), false);
});

test('production lock export preserves the resolved graph and rejects missing or mismatched direct dependencies', () => {
  const pkg = buildProductionPackageJson(path.join(root, 'package.json'));
  assert.deepEqual(pkg.engines, { node: '>=22.12 <23' });
  assert.deepEqual(pkg.engines, JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).engines);
  const source = fs.readFileSync(path.resolve(root, '../../pnpm-lock.yaml'), 'utf8');
  const result = buildProductionLockfile(source, pkg.dependencies);
  assert.match(result, /importers:\n\n  \.:\n    dependencies:/);
  assert.doesNotMatch(result.split('\npackages:')[0], /workspace\/|nodemon:|devDependencies:/);
  assert.equal(result.slice(result.indexOf('\npackages:')), source.slice(source.indexOf('\npackages:')));
  for (const name of Object.keys(pkg.dependencies)) assert.ok(result.split('\npackages:')[0].includes(`      ${name}:\n`));
  assert.throws(() => buildProductionLockfile(source, { ...pkg.dependencies, ws: '^0.0.0' }), /specifier mismatch: ws/);
  assert.throws(() => buildProductionLockfile(source, { ...pkg.dependencies, missing: '1' }), /missing from root lockfile/);
  assert.equal(pkg.scripts['start:desktop'], 'node ./desktop/bin/www.js');
});

test('desktop release notices retain exact license bodies, including bundled native component licenses', () => {
  const result = createDesktopNotices(root);
  assert.ok(result.packages.some((pkg) => pkg.name === 'ssh2' && pkg.version === '1.17.0'));
  const license = fs.readFileSync(path.join(root, 'node_modules/ssh2/LICENSE'), 'utf8');
  assert.ok(result.text.includes(license));
  assert.ok(result.packages.some((pkg) => pkg.name === 'tweetnacl'));
  const optional = result.packages.find((pkg) => pkg.name === 'cpu-features');
  if (optional) {
    assert.ok(optional.notices.some((notice) => notice.path === 'deps/cpu_features/LICENSE'));
    assert.match(result.text, /Apache License/);
  }
});
