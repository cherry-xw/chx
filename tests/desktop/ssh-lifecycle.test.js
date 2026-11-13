const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createConnectionManager, computeKeyFingerprint } = require('../../desktop/ssh/connectionManager');
const { loadDesktopConfig } = require('../../desktop/config');
const { createIdempotencyHelper } = require('../../desktop/utils/idempotency');

function harness(t, client = {}) {
  const events = [];
  const owner = { userId: 'u', siteSessionId: 's', desktopId: 'd' };
  const manager = createConnectionManager({ config: loadDesktopConfig({ readTimeoutMs: 15 }),
    taskRegistry: { handleConnectionClosed() {} },
    emitDesktopEvent: (_d, type, payload) => events.push({ type, payload }) });
  const conn = { ...owner, connectionId: 'c', state: 'connected', client,
    capabilities: new Map(), terminals: new Map(), terminalOrdinalCounter: 0, sftp: null };
  manager.connections.set('c', conn);
  manager.desktops.set('d', { desktopId: 'd', userId: 'u', siteSessionId: 's', state: 'open', activeConnectionId: 'c', accessExpiresAt: Date.now() + 3600000 });
  t.after(() => manager.shutdown());
  return { manager, conn, owner, events };
}
const wait = () => new Promise((resolve) => setImmediate(resolve));
const timeout = () => new Promise((resolve) => setTimeout(resolve, 30));
function channel() {
  const stream = new EventEmitter();
  stream.stderr = new EventEmitter();
  stream.end = stream.close = () => { stream.closed = true; };
  return stream;
}

test('lost control closes SSH immediately but retains its desktop for thirty minutes', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let ended = 0;
  const h = harness(t, { end() { ended++; } });
  h.manager.releaseControlResources('d');
  assert.equal(ended, 1);
  assert.equal(h.conn.state, 'closed');
  const desktop = h.manager.desktops.get('d');
  assert.equal(desktop.activeConnectionId, null);
  t.mock.timers.tick(45000);
  assert.equal(desktop.state, 'open');
  t.mock.timers.tick(1800000 - 45000 - 1);
  assert.equal(desktop.state, 'open');
  t.mock.timers.tick(1);
  assert.equal(desktop.state, 'closed');
  h.manager.prune();
  assert.equal(h.manager.desktops.has('d'), false);
});

test('reattaching control cancels detached retention without reviving the old SSH', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const h = harness(t);
  h.manager.releaseControlResources('d');
  t.mock.timers.tick(1799999);
  h.manager.attachControl('d');
  t.mock.timers.tick(1800000);
  assert.equal(h.manager.desktops.get('d').state, 'open');
  assert.equal(h.conn.state, 'closed');
  h.manager.releaseControlResources('d');
  t.mock.timers.tick(1800000);
  assert.equal(h.manager.desktops.get('d').state, 'closed');
});

test('detached retention cannot extend expired or explicitly revoked authorization', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const h = harness(t);
  h.manager.desktops.get('d').accessExpiresAt = Date.now() + 100;
  h.manager.releaseControlResources('d');
  t.mock.timers.tick(100);
  h.manager.prune();
  assert.equal(h.manager.desktops.has('d'), false);
  const created = h.manager.createDesktop({ ...h.owner, accessExpiresAt: Date.now() + 3600000 });
  h.manager.attachControl(created.desktopId);
  h.manager.releaseControlResources(created.desktopId);
  h.manager.revokeSessionDesktops('s');
  assert.equal(h.manager.desktops.get(created.desktopId).state, 'closed');
});

test('a desktop that never attached control still uses the short attachment deadline', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const h = harness(t);
  const created = h.manager.createDesktop({ ...h.owner, accessExpiresAt: Date.now() + 3600000 });
  t.mock.timers.tick(44999);
  assert.equal(h.manager.desktops.get(created.desktopId).state, 'open');
  t.mock.timers.tick(1);
  assert.equal(h.manager.desktops.get(created.desktopId).state, 'closed');
});

test('SFTP initialization is shared but a half-initialized channel is never published', async (t) => {
  let opened = 0, finishHome;
  const sftp = channel(); sftp.realpath = (_path, cb) => { finishHome = cb; };
  const h = harness(t, { sftp: (cb) => { opened++; cb(null, sftp); } });
  const first = h.manager.ensureSftp(h.conn), second = h.manager.ensureSftp(h.conn);
  await wait();
  assert.equal(opened, 1);
  assert.equal(h.conn.sftp, null);
  finishHome(null, '/actual/home');
  assert.equal(await first, sftp); assert.equal(await second, sftp);
  assert.equal(h.conn.homePath, '/actual/home');
  sftp.emit('error', new Error('lost'));
  assert.equal(h.conn.sftp, null);
  assert.equal(h.conn.capabilities.get('sftp').readable, false);
});

test('SFTP home timeout closes the acquired channel and late callbacks cannot revive it', async (t) => {
  let finishHome;
  const sftp = channel(); sftp.realpath = (_path, cb) => { finishHome = cb; };
  const h = harness(t, { sftp: (cb) => cb(null, sftp) });
  const failed = assert.rejects(h.manager.ensureSftp(h.conn), { code: 'TIMEOUT' });
  await timeout(); await failed;
  assert.equal(sftp.closed, true); assert.equal(h.conn.sftp, null);
  assert.equal(h.conn.sftpPromise, null);
  finishHome(null, '/late');
  assert.notEqual(h.conn.homePath, '/late');
});

test('SFTP startup cancellation rejects promptly and closes a late channel', async (t) => {
  let callback;
  const h = harness(t, { sftp: (cb) => { callback = cb; } });
  const failed = assert.rejects(h.manager.ensureSftp(h.conn), { code: 'CONNECTION_CLOSED' });
  await wait(); h.manager.closeConnection('c', h.owner); await failed;
  const late = channel(); callback(null, late);
  assert.equal(late.closed, true);
  assert.doesNotThrow(() => late.emit('error', new Error('late failure')));
});

test('SFTP synchronous errors clear initialization and unavailable home is not fabricated', async (t) => {
  const h = harness(t, { sftp: () => { throw new Error('sync'); } });
  await assert.rejects(h.manager.ensureSftp(h.conn), { code: 'SFTP_UNAVAILABLE' });
  assert.equal(h.conn.sftpPromise, null);
  const sftp = channel(); sftp.realpath = (_path, cb) => cb(new Error('denied'));
  h.conn.client.sftp = (cb) => cb(null, sftp);
  assert.equal(await h.manager.ensureSftp(h.conn), sftp);
  assert.equal(h.conn.homePath, null);
  assert.equal(h.conn.capabilities.get('sftp').reasonCode, 'HOME_PATH_UNAVAILABLE');
});

test('PTY timeout and close reject late shells, and stream errors stop input', async (t) => {
  let callback;
  const h = harness(t, { shell: (_opts, cb) => { callback = cb; } });
  const created = h.manager.createTerminal('c', h.owner);
  await timeout();
  const term = h.conn.terminals.get(created.terminalId);
  assert.equal(term.state, 'error');
  const late = channel(); callback(null, late); assert.equal(late.closed, true);
  const live = channel(); live.write = () => {};
  h.conn.client.shell = (_opts, cb) => cb(null, live);
  const ready = h.manager.createTerminal('c', h.owner);
  live.stderr.emit('error', new Error('PTY I/O'));
  assert.equal(h.conn.terminals.get(ready.terminalId).state, 'error');
  assert.throws(() => h.manager.handleTerminalInput('d', { connectionId: 'c', terminalId: ready.terminalId, inputSeq: 1, data: 'x' }), { code: 'INVALID_STATE' });
});

test('rejected terminal input consumes its sequence and cumulative ACK cannot exceed sent bytes', (t) => {
  const stream = channel(); stream.write = () => {}; stream.writableLength = 65536;
  const h = harness(t, { shell: (_opts, cb) => cb(null, stream) });
  const created = h.manager.createTerminal('c', h.owner);
  const args = { connectionId: 'c', terminalId: created.terminalId, inputSeq: 1, data: 'x' };
  assert.throws(() => h.manager.handleTerminalInput('d', args), { code: 'INPUT_BACKPRESSURE_LIMIT' });
  stream.writableLength = 0;
  assert.throws(() => h.manager.handleTerminalInput('d', args), { code: 'SEQUENCE_MISMATCH' });
  h.manager.handleTerminalInput('d', { ...args, inputSeq: 2 });
  stream.emit('data', Buffer.from('中文'));
  assert.throws(() => h.manager.handleTerminalAck('d', { ...args, processedBytes: 7, outputSeq: 1 }), { code: 'INVALID_ACK' });
  h.manager.handleTerminalAck('d', { ...args, processedBytes: 6, outputSeq: 1 });
  assert.equal(h.conn.terminals.get(created.terminalId).ackedBytes, 6);
});

test('host fingerprint hashes the raw SSH key bytes, not their hexadecimal representation', () => {
  const raw = Buffer.from([0, 255, 128, 1, 2, 3]);
  assert.equal(computeKeyFingerprint(raw), `SHA256:${crypto.createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`);
  assert.notEqual(computeKeyFingerprint(raw), computeKeyFingerprint(Buffer.from(raw.toString('hex'))));
});

test('idempotency reserves before a write and retries never repeat an uncertain side effect', () => {
  const records = new Map();
  const helper = createIdempotencyHelper({ hmacSecret: 'secret', desktopRepo: {
    getIdempotencyRecord: (key) => records.get(key),
    saveIdempotencyRecord: (entry) => records.set(entry.scopeKey, { payload_digest: entry.payloadDigest, http_status: entry.httpStatus, response: entry.response })
  } });
  const responses = [];
  const input = { req: { method: 'POST', headers: { 'idempotency-key': 'key' }, desktopAuth: { userId: 'u', siteSessionId: 'sid' } },
    res: { status(code) { this.code = code; return this; }, json(body) { responses.push({ code: this.code, body }); } },
    routeKey: 'action', desktopId: 'd', payloadForDigest: { password: 'sensitive' } };
  const first = helper.checkOrExecute(input);
  assert.equal(first.replayed, false);
  assert.equal(helper.checkOrExecute(input).replayed, true);
  assert.equal(responses[0].body.data.code, 'IDEMPOTENCY_PENDING');
  assert.throws(() => helper.checkOrExecute({ ...input, payloadForDigest: { password: 'other' } }), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(JSON.stringify([...records.values()]).includes('sensitive'), false);
  first.commit(202, { status: true, data: { operationId: 'op' } });
  helper.checkOrExecute(input);
  assert.equal(responses[1].body.data.operationId, 'op');
});
