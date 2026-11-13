const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createDesktopWsServer } = require('../../desktop/ws/wsServer');

class Socket extends EventEmitter {
  readyState = 1;
  frames = [];
  pings = 0;
  autoPong = true;
  send(raw) { this.frames.push(JSON.parse(raw)); }
  ping() { this.pings++; if (this.autoPong) this.emit('pong'); }
  close() { this.readyState = 3; this.emit('close'); }
  terminate() { this.close(); }
  message(frame) { this.emit('message', Buffer.from(JSON.stringify({ v: 1, ...frame })), false); }
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

function harness(t, introspect = async () => ({})) {
  let released = 0, inputs = 0;
  const closed = [];
  const desktop = { desktopId: 'd', state: 'open', siteSessionId: 'sid', accessToken: 'token', accessExpiresAt: Date.now() + 600000, seq: 0 };
  const server = createDesktopWsServer({ config: { maxWsMessageBytes: 10000, wsAuthTimeoutMs: 1000, wsHeartbeatMs: 10000, wsDeadMs: 30000 },
    introspectClient: { introspect }, connectionManager: {
      desktops: new Map([['d', desktop]]), attachControl() {},
      consumeWsTicket: () => ({ desktop, record: { userId: 'u', siteSessionId: 'sid' } }),
      releaseControlResources: () => { released++; }, closeDesktop(_id, { reason }) { closed.push(reason); desktop.state = 'closed'; },
      handleTerminalInput: () => { inputs++; }
    } });
  t.after(() => server.shutdown());
  const socket = () => { const ws = new Socket(); server.wss.emit('connection', ws); return ws; };
  return { server, socket, desktop, closed, released: () => released, inputs: () => inputs };
}

test('native heartbeat keeps a background control alive without page timer messages', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  let checks = 0;
  const h = harness(t, async () => { checks++; });
  const ws = h.socket(); ws.message({ type: 'authenticate', ticket: 'ticket' }); await turn();
  for (let i = 0; i < 12; i++) { t.mock.timers.tick(10000); await turn(); }
  assert.equal(ws.pings, 12);
  assert.equal(ws.readyState, 1);
  assert.equal(h.released(), 0);
  assert.equal(checks, 13); // Native Pong never replaces session verification.
  assert.deepEqual(h.closed, []);
});

test('heartbeat timeout releases SSH control without closing the retained desktop', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  const h = harness(t);
  const ws = h.socket(); ws.autoPong = false;
  ws.message({ type: 'authenticate', ticket: 'ticket' }); await turn();
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(10000); await turn(); }
  assert.equal(ws.readyState, 3);
  assert.equal(h.released(), 1);
  assert.equal(h.desktop.state, 'open');
  assert.deepEqual(h.closed, []);
});

test('an old or unauthenticated socket Pong cannot keep the current control alive', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  const h = harness(t);
  const old = h.socket(); old.message({ type: 'authenticate', ticket: 'first' }); await turn();
  const current = h.socket(); current.autoPong = false;
  current.message({ type: 'authenticate', ticket: 'second' }); await turn();
  const stranger = h.socket();
  for (let i = 0; i < 4; i++) {
    old.emit('pong'); stranger.emit('pong');
    t.mock.timers.tick(10000); await turn();
  }
  assert.equal(current.readyState, 3);
  assert.equal(h.released(), 1);
});

test('native Pong never extends an expired authorization', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  const h = harness(t);
  const ws = h.socket(); ws.message({ type: 'authenticate', ticket: 'ticket' }); await turn();
  h.desktop.accessExpiresAt = Date.now() + 10000;
  t.mock.timers.tick(10000); await turn();
  assert.equal(ws.readyState, 3);
  assert.deepEqual(h.closed, ['auth-expired']);
  assert.equal(ws.frames.some(frame => frame.type === 'auth.revoked'), true);
});

test('native Pong never bypasses a revoked session check', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  let revoked = false;
  const { DesktopError } = require('../../desktop/utils/errors');
  const h = harness(t, async () => { if (revoked) throw new DesktopError(401, 'SESSION_REVOKED', 'revoked'); });
  const ws = h.socket(); ws.message({ type: 'authenticate', ticket: 'ticket' }); await turn();
  revoked = true;
  t.mock.timers.tick(10000); await turn();
  assert.equal(ws.readyState, 3);
  assert.deepEqual(h.closed, ['SESSION_REVOKED']);
});

test('replacing a control socket isolates old messages and never releases the new control resources', async (t) => {
  const h = harness(t);
  const first = h.socket(); first.message({ type: 'authenticate', ticket: 'first' }); await turn();
  const second = h.socket(); second.message({ type: 'authenticate', ticket: 'second' }); await turn();
  assert.equal(first.readyState, 3);
  assert.equal(h.released(), 0);
  // Even a message already queued before close must not reach the PTY.
  first.readyState = 1;
  first.message({ type: 'terminal.input', payload: { data: 'old', inputSeq: 1 } });
  second.message({ type: 'terminal.input', payload: { data: 'new', inputSeq: 1 } });
  await turn();
  assert.equal(h.inputs(), 1);
  assert.doesNotThrow(() => first.emit('error', new Error('old transport failed')));
  assert.equal(h.released(), 0);
  second.emit('error', new Error('current transport failed'));
  assert.equal(h.released(), 1);
});

test('a closed socket cannot authenticate after a late session verification', async (t) => {
  let finish;
  const h = harness(t, () => new Promise((resolve) => { finish = resolve; }));
  const ws = h.socket(); ws.message({ type: 'authenticate', ticket: 'ticket' });
  ws.close(); finish({}); await turn();
  assert.equal(ws.frames.length, 0);
  assert.equal(h.released(), 0);
});

test('events missed without a control socket advance the snapshot sequence', (t) => {
  const h = harness(t);
  assert.equal(h.server.emitDesktopEvent('d', 'operation.changed', { state: 'interrupted' }), false);
  assert.equal(h.desktop.seq, 1);
});

test('guest WebSocket revalidates memory credentials and rejects expired or replayed tickets', async (t) => {
  const { createGuestSessions } = require('../../desktop/auth/publicAccess');
  const { createIntrospectClient } = require('../../desktop/auth/introspectClient');
  const { createConnectionManager } = require('../../desktop/ssh/connectionManager');
  const { loadDesktopConfig } = require('../../desktop/config');
  let now = Date.now();
  const config = loadDesktopConfig({ sshTargetMode: 'public' });
  const manager = createConnectionManager({ config });
  const sessions = createGuestSessions({ now: () => now });
  const guest = sessions.issue('source');
  const authorization = `Guest ${guest.token}`;
  const identity = sessions.introspect(authorization);
  const desktop = manager.createDesktop({ ...identity, accessToken: authorization, clientInstanceId: 'guest-tab' });
  const server = createDesktopWsServer({ config, connectionManager: manager, introspectClient: createIntrospectClient({ config, guestSessions: sessions }) });
  t.after(() => { server.shutdown(); manager.shutdown(); });
  const ticket = manager.createWsTicket(desktop.desktopId, identity);
  const ws = new Socket(); server.wss.emit('connection', ws);
  ws.message({ type: 'authenticate', ticket: ticket.ticket }); await turn();
  assert.equal(ws.frames[0].type, 'ready');
  const replay = new Socket(); server.wss.emit('connection', replay);
  replay.message({ type: 'authenticate', ticket: ticket.ticket }); await turn();
  assert.equal(replay.readyState, 3);
  assert.equal(ws.readyState, 1);
  const lateTicket = manager.createWsTicket(desktop.desktopId, identity);
  now += 8 * 3600000;
  const expired = new Socket(); server.wss.emit('connection', expired);
  expired.message({ type: 'authenticate', ticket: lateTicket.ticket }); await turn();
  assert.equal(expired.readyState, 3);
  ws.close();
});
