const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { Duplex } = require('node:stream');
const { once } = require('node:events');
const { openClient } = require('./iotClient');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createApp } = require('../app');
const { aesEncrypt, makePassword } = require('../utils/hashers');
const { base64UrlEncode } = require('../utils/oidc');

class MemorySocket extends Duplex {
  _read() {}
  _write(chunk, encoding, callback) {
    callback();
  }
}

function invokeApp(app, { method = 'GET', url = '/', headers = {}, body, onWrite, encrypted = false } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new MemorySocket();
    socket.encrypted = encrypted;
    socket.remoteAddress = '127.0.0.1';
    const req = new http.IncomingMessage(socket);
    req.method = method.toUpperCase();
    req.url = url;
    req.headers = {};

    for (const [k, v] of Object.entries(headers)) {
      req.headers[k.toLowerCase()] = String(v);
    }

    let rawBody = '';
    if (body !== undefined) {
      rawBody = Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body);
      if (!req.headers['content-type']) {
        req.headers['content-type'] = 'application/json';
      }
      req.headers['content-length'] = String(Buffer.byteLength(rawBody));
    }

    const res = new http.ServerResponse(req);
    res.assignSocket(socket);

    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
        onWrite?.(String(chunk));
      }
      return origWrite(chunk, encoding, cb);
    };

    res.end = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      origEnd(chunk, encoding, cb);
      const text = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        // 非 JSON 响应（如 302 重定向）
      }
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        text,
        json
      });
    };

    app.handle(req, res, reject);

    process.nextTick(() => {
      if (rawBody) {
        req.push(rawBody);
      }
      req.push(null);
    });
  });
}

test('transfer isolates sessions, relays SDP and stores only filenames for direct files', { timeout: 5000 }, async t => {
  const app = createApp({ enableLogger: false, config: { sqlitePath: ':memory:' } });
  const { db, authRepo, tokenService } = app.locals;
  for (const id of ['a','b']) db.prepare("INSERT INTO users(id,name,created_at,updated_at) VALUES(?,?,'','')").run(id,id);
  const streams = [];
  t.after(async () => {
    for (const client of streams) await client.request('POST', '/api/logout', { refreshToken: client.tokens.refreshToken });
    await Promise.all(streams.map(client => client.done));
    db.close();
  });
  async function open(id) {
    const tokens = tokenService.issueTokenPair(authRepo.findUserById(id));
    const events = [];
    const request = (method, url, body, onWrite) => invokeApp(app, { method, url, body, onWrite, headers: { authorization: tokens.accessToken } });
    const ready = Promise.withResolvers();
    const done = request('GET', '/api/transfer/events?name=pc', undefined, line => {
      events.push(JSON.parse(line.slice(6)));
      ready.resolve();
    });
    await ready.promise;
    const client = { tokens, done, events, request, id: events[0].id };
    streams.push(client);
    return client;
  }
  const a = await open('a'), b = await open('b'), phone = await open('a');
  assert.equal(b.events.at(-1).items.length, 1);
  const path = '/api/transfer/messages';
  const msg = { from: a.id, key: 'k', filename: '图.png' };
  assert.equal((await phone.request('POST', path, msg)).status, 404);
  assert.equal((await a.request('POST', path, { ...msg, text: 'bytes' })).status, 400);
  assert.equal((await a.request('POST', path, { ...msg, data: 'bytes' })).status, 400);
  const saved = await a.request('POST', path, msg);
  assert.equal(saved.status, 200);
  assert.equal((await a.request('POST', path, msg)).json.data.id, saved.json.data.id);
  assert.equal(phone.events.filter(e => e.type === 'message').length, 1);
  assert.deepEqual(db.prepare('SELECT text,filename FROM transfer_messages').get(), { text: null, filename: '图.png' });
  const signal = { from: a.id, to: phone.id, call: 'c', type: 'offer', sdp: 'v=0' };
  assert.equal((await a.request('POST', '/api/transfer/signal', signal)).status, 200);
  assert.equal(phone.events.at(-1).from, a.id);
  assert.equal((await a.request('POST', '/api/transfer/signal', { ...signal, to: b.id })).status, 404);
  assert.equal((await b.request('DELETE', `${path}/${saved.json.data.id}`)).status, 404);
  assert.equal((await b.request('GET', `${path}?before=100`)).json.data.length, 0);
  assert.equal((await a.request('POST', path, { from: a.id, key: 'text', text: 'hello' })).status, 200);
  db.prepare('UPDATE transfer_messages SET created=0 WHERE filename IS NOT NULL').run();
  assert.deepEqual((await phone.request('GET', `${path}?before=100`)).json.data.map(m => m.text), ['hello']);
  await phone.request('DELETE', path);
  assert.equal(a.events.at(-1).type, 'remove');
  assert.equal(db.prepare('SELECT count(*) AS n FROM transfer_messages').get().n, 0);
});

test('production permits only the configured HTTPS browser origin', async t => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
  const frontendOrigin = 'https://www.xcherry.top';
  const app = createApp({ enableLogger: false, config: { sqlitePath: ':memory:', frontendOrigin } });
  t.after(() => app.locals.db.close());
  const preflight = origin => invokeApp(app, {
    url: '/api/version', method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET' }
  });
  const allowed = await preflight(frontendOrigin);
  assert.equal(allowed.headers['access-control-allow-origin'], frontendOrigin);
  assert.match(allowed.headers.vary, /Origin/);
  for (const origin of ['http://www.xcherry.top', 'https://www.xcherry.top.example', 'http://localhost:5173']) {
    const denied = await preflight(origin);
    assert.equal(denied.status, 403);
    assert.equal(denied.headers['access-control-allow-origin'], undefined);
  }
});

test('IoT API enforces TLS, owner isolation, credential rotation and account-wide IoT logout', { timeout: 5000 }, async t => {
  const app = createApp({ enableLogger: false, config: { sqlitePath: ':memory:',
    iot: { operators: 'a', host: 'service.example.test', secret: 's'.repeat(32) } } });
  const { db, authRepo, tokenService, iot } = app.locals;
  const session = id => tokenService.issueTokenPair(authRepo.findUserById(id));
  for (const id of ['a', 'b']) {
    db.prepare("INSERT INTO users (id,name,created_at,updated_at) VALUES (?,?, 'now','now')").run(id, id);
  }
  const user = session('a'), other = session('b'), second = session('a');
  const call = (method, path, body, account = user, encrypted = true) => invokeApp(app, {
    url: `/api/iot/${path}`, method, headers: { authorization: account.accessToken }, body, encrypted
  });
  assert.equal((await call('GET', 'devices')).status, 503);
  const { broker } = await iot.open();
  t.after(async () => {
    await new Promise(resolve => broker.close(resolve));
    db.close();
  });
  assert.equal((await call('GET', 'devices', undefined, user, false)).status, 403);
  assert.equal((await call('GET', 'devices', undefined, {})).status, 401);
  const deviceId = 'esp01-112233aabbcc';
  const path = `devices/${deviceId}`;
  const body = { deviceId, name: '打印机' };
  db.prepare("UPDATE users SET password_hash=? WHERE id='a'").run(makePassword('secret'));
  const admin = 'admin/devices';
  const factory = `${admin}/${deviceId}`;
  assert.equal((await call('POST', 'devices', body)).status, 404);
  assert.equal((await call('POST', `${admin}/provision`, body, other)).status, 403);
  const created = await call('POST', `${admin}/provision`, body);
  assert.equal(created.status, 201);
  assert.equal(created.json.data.host, 'service.example.test');
  assert.equal(created.json.data.port, 8883);
  assert.equal(created.json.data.tls, true);
  assert.equal(created.json.data.password.length, 43);
  assert.equal((await call('POST', `${admin}/provision`, body)).status, 409);
  assert.equal((await call('POST', `${factory}/release`, {})).status, 409);
  await openClient(t, broker, created.json.data);
  const disconnected = once(broker, 'clientDisconnect');
  const changed = await call('POST', `${factory}/rotate`, {});
  assert.equal(changed.status, 200);
  assert.equal(changed.json.data.tls, true);
  assert.equal(changed.json.data.port, 8883);
  await disconnected;
  assert.notEqual(changed.json.data.password, created.json.data.password);
  await assert.rejects(openClient(t, broker, created.json.data), /authorized/i);
  const prefix = `chery/v1/devices/${deviceId}/`;
  const state = { relay: true, sessionId: '87a492bcf13d8e20', seq: 1, source: 'button', uptime: 10, rssi: -53 };
  const info = { deviceId, type: 'relay', model: 'ESP-01S', firmware: '0.3.0', protocol: 1, capabilities: ['relay'] };
  async function connect() {
    const client = await openClient(t, broker, changed.json.data);
    await client.subscribeAsync(prefix + 'cmd', { qos: 1 });
    const incoming = once(client, 'message');
    for (const [key, value] of Object.entries({ info: JSON.stringify(info), state: JSON.stringify(state), availability: 'online' })) {
      await client.publishAsync(prefix + key, value, { qos: 1, retain: true });
    }
    const probe = JSON.parse((await incoming)[1]);
    assert.equal(probe.action, 'get');
    await client.publishAsync(prefix + 'ack', JSON.stringify({ ...state, ok: true, requestId: probe.requestId }), { qos: 1 });
    await client.publishAsync(prefix + 'state', JSON.stringify(state), { qos: 1, retain: true });
    return client;
  }
  const station = await connect();
  assert.deepEqual((await call('GET', 'devices')).json.data, []);
  const offline = once(broker, 'clientDisconnect');
  station.end();
  await offline;
  const released = await call('POST', `${factory}/release`, {});
  assert.equal(released.status, 200);
  assert.equal((await call('POST', `${factory}/release`, {})).status, 409);
  const binding = (await call('POST', `${factory}/reissue`, {})).json.data;
  assert.equal((await call('POST', 'devices/bind', released.json.data)).status, 409);
  db.prepare('UPDATE iot_bind_codes SET expires_at=0 WHERE device_id=?').run(deviceId);
  assert.equal((await call('POST', 'devices/bind', binding, other)).status, 409);
  const replacement = (await call('POST', `${factory}/reissue`, {})).json.data;
  const attempts = await Promise.all([user, second].map(account => call('POST', 'devices/bind', replacement, account)));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  assert.equal((await call('GET', path)).json.data.state, null);
  const legacyList = await invokeApp(app, {
    url: '/api/device/list', headers: { authorization: user.accessToken }, encrypted: true
  });
  assert.equal(legacyList.json.data[0]._id, deviceId);
  assert.doesNotMatch(legacyList.text, /password|hash/i);
  assert.equal((await call('POST', 'devices/bind', replacement, other)).status, 409);
  assert.deepEqual((await call('GET', 'devices', undefined, other)).json.data, []);
  assert.equal((await call('POST', `${path}/password`, {}, other)).status, 404);
  assert.equal((await call('POST', `${path}/commands`, { action: 'get', requestId: 'read' }, other)).status, 404);
  assert.equal((await call('DELETE', path, undefined, other)).status, 404);
  assert.equal((await call('PATCH', path, { name: 'Voron' })).status, 200);
  const detail = await call('GET', path);
  assert.equal(detail.json.data.name, 'Voron');
  assert.doesNotMatch(detail.text, /password|hash/i);
  assert.equal((await call('POST', `${path}/commands`, { action: 'get', requestId: 'read' })).status, 409);
  const device = await connect();
  const ticket = (await call('POST', 'mqtt-ticket', {}, second)).json.data;
  const browser = await openClient(t, broker, ticket);
  await browser.subscribeAsync(ticket.topic, { qos: 1 });
  const command = { action: 'set', requestId: 'off-1', expectedSeq: 1, sessionId: state.sessionId, relay: false };
  const incoming = once(device, 'message');
  const feedback = once(browser, 'message');
  assert.equal((await call('POST', `${path}/commands`, command)).status, 202);
  assert.deepEqual(JSON.parse((await incoming)[1]), command);
  assert.equal(JSON.parse((await feedback)[1]).event, 'pending');
  assert.equal((await call('POST', `${path}/unbind`, { password: 'secret' })).status, 409);
  const result = { ...state, relay: false, seq: 2, source: 'mqtt' };
  const ack = { sessionId: state.sessionId, seq: 2, relay: false, ok: true, requestId: command.requestId };
  await device.publishAsync(prefix + 'ack', JSON.stringify(ack), { qos: 1 });
  await device.publishAsync(prefix + 'state', JSON.stringify(result), { qos: 1, retain: true });
  const updated = (await call('GET', path)).json.data;
  assert.deepEqual(updated.state, result);
  assert.equal(updated.commands[0].status, 'success');
  const revoked = once(broker, 'clientDisconnect');
  await invokeApp(app, { url: '/api/logout', method: 'POST', body: { refreshToken: user.refreshToken } });
  const [closed] = await revoked;
  assert.equal(closed.id, `chx_${ticket.clientId}`);
  assert.equal((await call('GET', path, undefined, session('a'))).json.data.online, true);
  assert.equal((await call('POST', 'mqtt-ticket', {}, second)).status, 403);
  assert.equal((await call('GET', path, undefined, second)).status, 403);
  const current = session('a');
  assert.equal((await call('DELETE', path, undefined, current)).status, 404);
  assert.equal((await call('POST', `${path}/unbind`, { password: 'wrong' }, current)).status, 403);
  const transfer = await call('POST', `${path}/unbind`, { password: 'secret', transfer: true }, current);
  assert.equal(transfer.status, 200);
  assert.equal((await call('GET', path, undefined, current)).status, 404);
  assert.equal((await call('POST', 'devices/bind', transfer.json.data, other)).status, 200);
  const rebound = (await call('GET', path, undefined, other)).json.data;
  assert.equal(rebound.state, null);
  assert.equal(rebound.name, deviceId);
  assert.deepEqual(rebound.commands.map(c => c.action), ['get']);
  assert.equal((await call('POST', `${path}/commands`, command, other)).status, 409);
  assert.equal((await call('POST', `${factory}/disable`, {}, current)).status, 200);
  await assert.rejects(openClient(t, broker, changed.json.data), /authorized/i);
});

test('Chat API reconciles stop, duplicate sends, stream recovery and logout with isolated transport', { timeout: 5000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'site-chat-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const tokenFile = join(dir, 'token');
  const token = 't'.repeat(40);
  await writeFile(tokenFile, token, { mode: 0o600 });
  const upstreamRuns = [];
  const drafts = new Map();
  let memberUploads = 0;
  function chatFetchImpl(url, options) {
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.redirect, 'error');
    if (url.pathname.endsWith('/capabilities')) return Response.json({ version: 'v1', defaultModelId: 'm',
      images: { maxCount: 4, maxBytes: 5 * 1024 * 1024, types: ['image/png', 'image/jpeg'] },
      models: [{ id: 'm', label: '测试模型', thinking: [], defaultThinkingId: null, search: true, image: true, private: 'hidden' }] });
    const { owner, operation, data, name } = JSON.parse(options.body);
    if (options.headers['Content-Type'] === 'application/vnd.chery.site-image+json') {
      assert.equal(name, '截图.png');
      assert.equal(Buffer.from(data, 'base64').toString(), 'image-fixture');
      const id = owner === 'admin' ? 'image-1' : `member-image-${++memberUploads}`;
      drafts.set(id, owner);
      return Response.json({ id, name }, { status: 201 });
    }
    if (operation.action === 'discardImage') {
      if (drafts.get(operation.id) === owner) drafts.delete(operation.id);
      return Response.json(null);
    }
    if (operation.action === 'readImage') {
      const attached = upstreamRuns.some(row => row.owner === owner && row.input.conversationId === operation.conversationId &&
        row.input.imageIds?.includes(operation.id));
      if (!attached) return Response.json({ code: 'not_found' }, { status: 404 });
      return new Response('image-fixture', { headers: { 'content-type': 'image/png' } });
    }
    const requestId = operation.requestId ?? operation.input?.requestId;
    const outcomeKey = JSON.stringify([owner, requestId]);
    const run = upstreamRuns.find(row => row.owner === owner && (operation.attemptId === row.snapshot.attemptId ||
      requestId === row.snapshot.requestId));
    const rejected = outcomes.get(outcomeKey);
    if (operation.action === 'status') return Response.json(run?.snapshot ?? rejected ?? null);
    if (operation.action === 'stop') {
      if (run) {
        run.finish('stopped');
        return Response.json(run.snapshot);
      }
      const result = { state: 'stopped', code: 'stopped' };
      outcomes.set(outcomeKey, result);
      return Response.json(result);
    }
    if (operation.action === 'submit') {
      const { input } = operation;
      if (run) return Response.json(run.snapshot, { status: 202 });
      if (rejected) return Response.json({ code: rejected.code }, { status: 409 });
      if (input.imageIds?.some(id => drafts.get(id) !== owner)) {
        return Response.json({ code: 'image_unavailable' }, { status: 409 });
      }
      if (input.capabilityVersion !== 'v1') {
        const result = { state: 'rejected', code: 'capabilities_changed' };
        outcomes.set(outcomeKey, result);
        return Response.json({ code: result.code }, { status: 409 });
      }
      const snapshot = { ...input, attemptId: `attempt-${owner}-${input.requestId}`, turnId: `turn-${input.requestId}`,
        state: 'running', answer: '部分', thinking: '本轮思考', steps: [], contextEstimate: null, version: 1 };
      const subscribers = new Set();
      upstreamRuns.push({ owner, input, snapshot, subscribers, finish(state) {
        snapshot.state = state;
        snapshot.contextEstimate = state === 'completed' ? { tokens: 120, limit: 2048 } : null;
        for (const subscriber of subscribers) {
          subscriber.enqueue(Buffer.from(`data: ${JSON.stringify({ type: 'terminal', ...snapshot })}\n\n`));
          subscriber.close();
        }
        subscribers.clear();
      } });
      return Response.json(snapshot, { status: 202 });
    }
    if (operation.action === 'events') {
      if (!run || operation.conversationId !== run.snapshot.conversationId) {
        return Response.json({ code: 'not_found' }, { status: 404 });
      }
      let subscriber;
      const stream = new ReadableStream({ start(controller) {
        subscriber = controller;
        controller.enqueue(Buffer.from(`data: ${JSON.stringify({ type: 'snapshot', snapshot: run.snapshot })}\n\n`));
        if (run.snapshot.state === 'running') run.subscribers.add(controller);
        else controller.close();
        options.signal.addEventListener('abort', () => {
          if (run.subscribers.delete(controller)) controller.error(options.signal.reason);
        }, { once: true });
      }, cancel() { run.subscribers.delete(subscriber); } });
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
    }
    const detail = id => {
      if (cleared.has(id)) return { id, title: '历史数据已被清除', updatedAt: 0, active: 0, cleared: true, turns: [] };
      const turns = upstreamRuns.filter(row => row.owner === owner && row.snapshot.conversationId === id).map(({ snapshot }) =>
        ({ ...snapshot, question: snapshot.text, id: snapshot.turnId }));
      return { id, turns, title: '问题', updatedAt: 100, active: Number(turns.some(turn => turn.state === 'running')) };
    };
    if (operation.action === 'list') return Response.json(operation.ids.map(detail));
    if (operation.action === 'read') return Response.json(detail(operation.id));
    throw Error(`Unexpected upstream operation ${operation.action}`);
  }
  const outcomes = new Map();
  const cleared = new Set();
  const app = createApp({ enableLogger: false, chatFetchImpl,
    config: { sqlitePath: ':memory:', siteChat: { url: 'https://chat.invalid', tokenFile } } });
  const { authRepo, db, tokenService } = app.locals;
  t.after(() => db.close());
  db.exec("INSERT INTO users (id, username, name, created_at, updated_at) VALUES ('admin', 'chery', '管理员', 'now', 'now')");
  const session = () => tokenService.issueTokenPair(authRepo.findUserById('admin'));
  const admin = session();
  const headers = { authorization: admin.accessToken };
  const api = (path, overrides = {}) => invokeApp(app, { url: `/api/chat${path}`, headers, ...overrides });
  const post = (path, body) => api(path, { method: 'POST', body });
  const send = (requestId, overrides) => post('/turns', { requestId, conversationId: null, parentId: null, text: '问题',
    modelId: 'm', thinkingId: null, search: false, capabilityVersion: 'v1', ...overrides });
  assert.equal((await send('blank', { text: ' ' })).status, 400);
  assert.equal((await send('blank', { text: ' ', imageIds: ['one', 'two'] })).status, 400);
  assert.equal(Object.hasOwn((await api('/capabilities')).json.data.models[0], 'private'), false);
  assert.equal((await api('/capabilities')).json.data.models[0].image, true);
  assert.deepEqual((await send('stale', { capabilityVersion: 'old' })).json.data, { code: 'capabilities_changed' });
  assert.equal((await api('/requests/stale')).json.data.state, 'rejected');
  assert.equal((await post('/requests/early/stop')).json.data.state, 'stopped');
  assert.equal((await send('early')).json.data.code, 'stopped');
  assert.equal(upstreamRuns.length, 0);

  const tooLarge = await api('/images', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream',
    'Content-Length': 5 * 1024 * 1024 + 1 } });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.json.data.code, 'image_too_large');
  const upload = await api('/images', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream',
    'X-Image-Name': encodeURIComponent('截图.png') }, body: Buffer.from('image-fixture') });
  assert.equal(upload.status, 201);
  assert.equal((await api('/conversations')).json.data.items.length, 0);
  const withImage = { imageIds: [upload.json.data.id] };
  const first = (await send('first', withImage)).json.data;
  assert.equal((await send('first', withImage)).json.data.attemptId, first.attemptId);
  assert.deepEqual(upstreamRuns[0].input.imageIds, ['image-1']);
  const imagePath = `/conversations/${first.conversationId}/images/image-1`;
  assert.equal((await api(imagePath, { headers: {} })).status, 401);
  assert.equal((await api('/conversations/unlinked/images/image-1')).status, 404);
  const image = await api(imagePath);
  assert.equal(image.status, 200);
  assert.equal(image.headers['content-type'], 'image/png');
  assert.equal(image.headers['cache-control'], 'no-store');
  assert.equal(image.text, 'image-fixture');
  const second = (await send('second')).json.data;
  const streamPath = receipt => `/attempts/${receipt.attemptId}/stream?conversationId=${receipt.conversationId}`;
  const firstStream = api(streamPath(first));
  let sawPart;
  const partial = new Promise(resolve => { sawPart = resolve; });
  const secondStream = api(streamPath(second), { onWrite: text => {
    if (text.includes('部分')) sawPart();
  } });
  await partial;
  assert.equal(upstreamRuns.length, 2);
  assert.equal(Object.hasOwn(upstreamRuns[0].input, 'modelLabel'), false);
  assert.equal((await post('/requests/first/stop')).json.data.state, 'stopped');
  const firstEvents = (await firstStream).text;
  assert.match(firstEvents, /"thinking":"本轮思考"|"type":"thinking".*"text":"本轮思考"/);
  assert.match(firstEvents, /"type":"terminal".*"state":"stopped"/);
  assert.equal(upstreamRuns[0].snapshot.state, 'stopped');
  assert.equal(upstreamRuns[1].snapshot.state, 'running');

  await invokeApp(app, { url: '/api/logout', method: 'POST', body: { refreshToken: admin.refreshToken } });
  const disconnected = await secondStream;
  assert.doesNotMatch(disconnected.text, /"type":"terminal"/);
  assert.equal((await api('/requests/second')).status, 401);
  assert.equal(upstreamRuns[1].snapshot.state, 'running');
  upstreamRuns[1].finish('completed');
  const next = { authorization: session().accessToken };
  const restored = await api(streamPath(second), { headers: next });
  const events = restored.text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  assert.equal(events[0].snapshot.answer, '部分');
  assert.equal(events[0].snapshot.thinking, '本轮思考');
  const completed = events.find(event => (event.state ?? event.snapshot?.state) === 'completed');
  assert.deepEqual((completed?.snapshot ?? completed)?.contextEstimate, { tokens: 120, limit: 2048 });

  const alternate = await api('/turns', { method: 'POST', headers: next, body: {
    requestId: 'alternate', conversationId: second.conversationId, parentId: null, text: '改写首条',
    modelId: 'm', thinkingId: null, search: false, capabilityVersion: 'v1'
  } });
  assert.equal(alternate.status, 202);
  assert.equal(alternate.json.data.conversationId, second.conversationId);
  const { promise: alternatePartial, resolve: sawAlternatePartial } = Promise.withResolvers();
  const alternateStream = api(streamPath(alternate.json.data), { headers: next, onWrite: text => {
    if (text.includes('部分')) sawAlternatePartial();
  } });
  await alternatePartial;
  assert.equal(upstreamRuns[2].input.text, '改写首条');
  upstreamRuns[2].finish('completed');
  assert.match((await alternateStream).text, /"state":"completed"/);
  const detail = await api(`/conversations/${second.conversationId}`, { headers: next });
  assert.deepEqual(detail.json.data.turns[0].contextEstimate, { tokens: 120, limit: 2048 });
  assert.deepEqual(detail.json.data.turns.map(({ question, parentId }) => [question, parentId]), [
    ['问题', null], ['改写首条', null]
  ]);
  cleared.add(first.conversationId);
  assert.equal((await api(`/conversations/${first.conversationId}`, { headers: next })).json.data.cleared, true);
  assert.equal((await api(`/conversations/${second.conversationId}`, { method: 'DELETE', headers: next })).status, 200);
  assert.equal(upstreamRuns[1].snapshot.state, 'completed');
  assert.equal((await api(`/requests/second`, { headers: next })).status, 410);
  assert.deepEqual((await api('/conversations', { headers: next })).json.data.items.map(item => item.id), [first.conversationId]);

  db.exec("INSERT INTO users (id, username, name, created_at, updated_at) VALUES ('member', 'member', '普通用户', 'now', 'now')");
  const member = tokenService.issueTokenPair(authRepo.findUserById('member'));
  const memberApi = (path, overrides = {}) => api(path, { headers: { authorization: member.accessToken }, ...overrides });
  const memberCapabilities = await memberApi('/capabilities');
  assert.equal(memberCapabilities.status, 200);
  assert.equal(memberCapabilities.json.data.images.maxCount, 4);
  assert.equal(memberCapabilities.json.data.models[0].image, true);
  assert.equal((await api('/images', { method: 'POST', headers: {} })).status, 401);
  assert.equal((await memberApi(imagePath)).status, 404);
  assert.deepEqual((await memberApi('/conversations')).json.data.items, []);
  assert.equal((await memberApi('/requests/first')).status, 404);
  assert.equal((await memberApi(streamPath(first))).status, 404);

  const submission = { requestId: 'first', conversationId: null, parentId: null, text: '',
    modelId: 'm', thinkingId: null, search: false, capabilityVersion: 'v1' };
  const foreignSubmission = await memberApi('/turns', { method: 'POST', body: { ...submission, requestId: 'foreign-image', ...withImage } });
  assert.equal(foreignSubmission.status, 409);
  assert.equal(foreignSubmission.json.data.code, 'image_unavailable');
  const uploadAsMember = () => memberApi('/images', { method: 'POST', headers: { authorization: member.accessToken,
    'Content-Type': 'application/octet-stream', 'X-Image-Name': encodeURIComponent('截图.png') }, body: Buffer.from('image-fixture') });
  const discarded = await uploadAsMember();
  assert.equal(discarded.status, 201);
  assert.equal((await memberApi(`/images/${discarded.json.data.id}`, { method: 'DELETE' })).status, 200);
  assert.equal(drafts.has(discarded.json.data.id), false);
  const uploaded = await uploadAsMember();
  assert.equal(uploaded.status, 201);
  const memberImageId = uploaded.json.data.id;
  assert.equal((await api(`/images/${memberImageId}`, { method: 'DELETE', headers: next })).status, 200);
  assert.equal(drafts.get(memberImageId), 'member');
  const memberSend = await memberApi('/turns', { method: 'POST', body: { ...submission, owner: 'admin', imageIds: [memberImageId] } });
  assert.equal(memberSend.status, 202);
  const own = memberSend.json.data;
  assert.notEqual(own.conversationId, first.conversationId);
  assert.equal(upstreamRuns.at(-1).owner, 'member');
  const memberImagePath = `/conversations/${own.conversationId}/images/${memberImageId}`;
  assert.equal((await memberApi(memberImagePath)).text, 'image-fixture');
  assert.equal((await api(memberImagePath, { headers: next })).status, 404);
  assert.equal((await memberApi(`/conversations/${own.conversationId}/images/image-1`)).status, 404);
  assert.deepEqual((await memberApi('/conversations')).json.data.items.map(item => item.id), [own.conversationId]);
  assert.equal((await memberApi(`/conversations/${own.conversationId}`)).json.data.turns[0].question, submission.text);
  assert.equal((await api(`/conversations/${own.conversationId}`, { headers: next })).status, 404);
  assert.equal((await memberApi('/turns', { method: 'POST', body: { ...submission, text: '跨账号', conversationId: first.conversationId } })).status, 404);
  assert.equal((await memberApi(`/turns/${first.turnId}/retry`, { method: 'POST', body: { ...submission, conversationId: first.conversationId } })).status, 404);
  assert.equal((await memberApi(streamPath({ ...first, conversationId: own.conversationId }))).status, 404);
  assert.equal((await api(streamPath(own), { headers: next })).status, 404);
  assert.equal((await api('/requests/first/stop', { method: 'POST', headers: next })).json.data.state, 'stopped');
  assert.equal((await memberApi('/requests/first')).json.data.state, 'running');
  assert.equal((await memberApi('/requests/first/stop', { method: 'POST' })).json.data.state, 'stopped');
  assert.match((await memberApi(streamPath(own))).text, new RegExp(memberImageId));
});

test('Chat history requires an active login and stays private after logout', async t => {
  const app = createApp({ enableLogger: false, config: { sqlitePath: ':memory:' } });
  t.after(() => app.locals.db.close());
  const { authRepo, db, tokenService } = app.locals;
  const insertUser = db.prepare(`
    INSERT INTO users (id, username, name, created_at, updated_at) VALUES (?, ?, ?, 'now', 'now')
  `);
  insertUser.run('admin', 'chery', '管理员');
  insertUser.run('member', 'member', '普通用户');
  const admin = tokenService.issueTokenPair(authRepo.findUserById('admin'));
  const member = tokenService.issueTokenPair(authRepo.findUserById('member'));

  db.prepare('INSERT INTO site_chat_links (user_id, conversation_id) VALUES (?, ?)').run('member', 'other-chat');
  const root = '/api/chat/conversations';
  const headers = { authorization: admin.accessToken };

  assert.equal((await invokeApp(app, { url: root })).status, 401);
  assert.equal((await invokeApp(app, { url: `${root}/unknown`, headers: { authorization: member.accessToken } })).status, 404);
  const list = await invokeApp(app, { url: root, headers });
  assert.equal(list.headers['cache-control'], 'no-store');
  assert.deepEqual(list.json.data.items, []);
  for (const method of ['GET', 'PATCH', 'DELETE']) {
    const response = await invokeApp(app, { method, url: `${root}/other-chat`, headers, body: { title: '新标题' } });
    assert.equal(response.status, 404);
  }
  assert.equal((await invokeApp(app, { url: `${root}?cursor=bad`, headers })).status, 400);
  assert.equal((await invokeApp(app, { method: 'POST', url: '/api/logout', headers, body: { refreshToken: admin.refreshToken } })).status, 200);
  assert.equal((await invokeApp(app, { url: root, headers })).status, 401);
});

function createSignedIdToken({
  privateKey,
  kid,
  issuer,
  clientId,
  sub,
  nonce,
  name,
  preferredUsername,
  email,
  authTime,
  expOffsetSec = 300
}) {
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    iss: issuer,
    sub,
    aud: clientId,
    iat: nowSec,
    auth_time: authTime,
    exp: nowSec + expOffsetSec,
    nonce,
    name,
    preferred_username: preferredUsername || name,
    email
  };
  const encodedHeader = base64UrlEncode(Buffer.from(JSON.stringify(header)));
  const encodedPayload = base64UrlEncode(Buffer.from(JSON.stringify(payload)));
  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8');
  const sig = crypto.sign('RSA-SHA256', signingInput, privateKey);
  return `${encodedHeader}.${encodedPayload}.${base64UrlEncode(sig)}`;
}

test('GET /api/version 专用接口正常返回 package.json 声明的名称与版本号，且部署脚本支持递增小版本', async () => {
  const pkg = require('../package.json');
  const { bumpPatchVersion, bumpPackageVersion } = require('../scripts/deploy');
  const ecosystem = require('../ecosystem.config');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');

  const app = createApp({
    enableLogger: false,
    config: {
      sqlitePath: ':memory:'
    }
  });

  const res = await invokeApp(app, { method: 'GET', url: '/api/version' });
  assert.equal(res.status, 200);
  assert.equal(res.json.status, true);
  assert.equal(res.json.msg, '服务正常');
  assert.equal(res.json.data.name, pkg.name);
  assert.equal(res.json.data.version, pkg.version);

  // 校验 PM2 watch 包含 package.json，确保版本号变更可触发自动重载
  assert.ok(ecosystem.apps[0].watch.includes('package.json'));

  // 校验版本号递增逻辑
  assert.equal(bumpPatchVersion('1.0.0'), '1.0.1');
  assert.equal(bumpPatchVersion('1.2.9'), '1.2.10');
  assert.equal(bumpPatchVersion('0.0.0'), '1.0.1');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chery-backend-ver-'));
  try {
    const tmpPkgPath = path.join(tmpDir, 'package.json');
    fs.writeFileSync(tmpPkgPath, JSON.stringify({ name: 'cheryservice', version: '1.0.0' }, null, 2));
    const bumped = bumpPackageVersion(tmpPkgPath);
    assert.deepEqual(bumped, { previousVersion: '1.0.0', nextVersion: '1.0.1' });
    const updated = JSON.parse(fs.readFileSync(tmpPkgPath, 'utf8'));
    assert.equal(updated.version, '1.0.1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('受控注册与邀请码闭环：禁止无邀请码随意注册，chery 管理员生成邀请码后单次有效', async () => {
  const app = createApp({
    enableLogger: false,
    config: {
      sqlitePath: ':memory:',
      accessTokenTtl: 60,
      refreshTokenTtl: 3600
    }
  });

  // 1. 普通用户 alice 无邀请码直接注册必须被拒绝
  const codeNoInvite = await invokeApp(app, { method: 'GET', url: '/api/verifycode' });
  const rejectRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/regist',
    body: {
      username: aesEncrypt('alice', codeNoInvite.json.data.value),
      password: aesEncrypt('pass123456', codeNoInvite.json.data.value),
      verifyCodeKey: codeNoInvite.json.data.key
    }
  });
  assert.equal(rejectRes.json.status, false);
  assert.match(rejectRes.json.msg, /邀请码/);

  // 2. 首次初始化管理员 chery 免邀请码注册成功
  const codeChery = await invokeApp(app, { method: 'GET', url: '/api/verifycode' });
  const cheryReg = await invokeApp(app, {
    method: 'POST',
    url: '/api/regist',
    body: {
      username: aesEncrypt('chery', codeChery.json.data.value),
      password: aesEncrypt('admin123456', codeChery.json.data.value),
      verifyCodeKey: codeChery.json.data.key,
      name: 'chery'
    }
  });
  assert.equal(cheryReg.status, 200);
  assert.equal(cheryReg.json.status, true);
  assert.equal(cheryReg.json.data.user.username, 'chery');
  assert.equal(cheryReg.json.data.user.isAdmin, true);
  const cheryAccessToken = cheryReg.json.data.accessToken;

  // 3. chery 管理员生成邀请码
  const inviteRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/admin/invite-codes',
    headers: { Authorization: cheryAccessToken },
    body: { note: '给 Alice 测试使用', expiresInDays: 7 }
  });
  assert.equal(inviteRes.status, 200);
  assert.equal(inviteRes.json.status, true);
  const inviteCode = inviteRes.json.data.code;
  assert.ok(inviteCode.startsWith('CHX-'));

  // 4. alice 使用邀请码注册成功
  const code1 = await invokeApp(app, { method: 'GET', url: '/api/verifycode' });
  const regRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/regist',
    body: {
      username: aesEncrypt('alice', code1.json.data.value),
      password: aesEncrypt('pass123456', code1.json.data.value),
      verifyCodeKey: code1.json.data.key,
      name: 'Alice',
      inviteCode
    }
  });
  assert.equal(regRes.status, 200);
  assert.equal(regRes.json.status, true);
  assert.equal(regRes.json.data.user.name, 'Alice');
  assert.equal(regRes.json.data.user.isAdmin, false);

  // 5. 非 chery 用户（alice）尝试生成邀请码必须返回 403
  const forbiddenInvite = await invokeApp(app, {
    method: 'POST',
    url: '/api/admin/invite-codes',
    headers: { Authorization: regRes.json.data.accessToken },
    body: {}
  });
  assert.equal(forbiddenInvite.status, 403);

  // 6. 同一邀请码二次使用注册 bob 必须失败
  const codeBob = await invokeApp(app, { method: 'GET', url: '/api/verifycode' });
  const bobRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/regist',
    body: {
      username: aesEncrypt('bob', codeBob.json.data.value),
      password: aesEncrypt('pass123456', codeBob.json.data.value),
      verifyCodeKey: codeBob.json.data.key,
      inviteCode
    }
  });
  assert.equal(bobRes.json.status, false);
  assert.match(bobRes.json.msg, /邀请码/);

  // 7. 本地登录与双 Token 轮换、防重放、登出
  const code2 = await invokeApp(app, { method: 'GET', url: '/api/verifycode' });
  const loginRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/login',
    body: {
      username: aesEncrypt('alice', code2.json.data.value),
      password: aesEncrypt('pass123456', code2.json.data.value),
      verifyCodeKey: code2.json.data.key
    }
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.json.status, true);
  const { accessToken, refreshToken } = loginRes.json.data;

  const meRes = await invokeApp(app, {
    method: 'GET',
    url: '/api/userinfo',
    headers: { Authorization: accessToken }
  });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.json.data.username, 'alice');

  const refreshRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/refreshToken',
    headers: { Authorization: refreshToken }
  });
  assert.equal(refreshRes.status, 200);
  assert.equal(refreshRes.json.status, true);

  const replayRefresh = await invokeApp(app, {
    method: 'POST',
    url: '/api/refreshToken',
    headers: { Authorization: refreshToken }
  });
  assert.equal(replayRefresh.status, 401);

  const logoutRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/logout',
    body: { refreshToken: refreshRes.json.data.refreshToken }
  });
  assert.equal(logoutRes.status, 200);
});

test('Pocket ID 在线配置、chery 同名自动合并、陌生 Pocket ID 强制邀请码激活及设备解绑验证', async t => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = {
    ...publicKey.export({ format: 'jwk' }),
    kid: 'pocket-key-1',
    alg: 'RS256',
    use: 'sig'
  };

  const issuer = 'https://pocket.example.com';
  const clientId = 'chery-web-client';
  const clientSecret = 'chery-web-secret';
  let currentNonce = '';
  let authTime;
  let lastCodeVerifier = '';
  let currentSub = 'pocket-chery-001';
  let currentName = 'chery';
  let currentPreferredUsername = 'chery';
  let currentEmail = 'chery@example.com';

  const mockFetch = async (url, options = {}) => {
    const target = String(url);
    if (target === `${issuer}/.well-known/openid-configuration`) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks.json`,
            userinfo_endpoint: `${issuer}/userinfo`
          };
        }
      };
    }

    if (target === `${issuer}/token`) {
      const params = new URLSearchParams(options.body);
      lastCodeVerifier = params.get('code_verifier') || '';
      const idToken = createSignedIdToken({
        privateKey,
        kid: 'pocket-key-1',
        issuer,
        clientId,
        sub: currentSub,
        nonce: currentNonce,
        authTime,
        name: currentName,
        preferredUsername: currentPreferredUsername,
        email: currentEmail
      });
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            access_token: 'mock-oidc-access-token',
            id_token: idToken,
            token_type: 'Bearer',
            expires_in: 300
          };
        }
      };
    }

    if (target === `${issuer}/jwks.json`) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { keys: [publicJwk] };
        }
      };
    }

    throw new Error(`Unexpected fetch URL: ${target}`);
  };

  // 启动时故意不配环境变量中的 Pocket ID，验证管理员通过前端管理后台在线配置生效
  const app = createApp({
    enableLogger: false,
    fetchImpl: mockFetch,
    config: {
      sqlitePath: ':memory:',
      frontendOrigin: 'http://localhost:5173',
      pocketIdIssuer: '',
      pocketIdClientId: '',
      pocketIdClientSecret: ''
    }
  });

  // 1. 初始化本地 chery 管理员并在线配置 Pocket ID
  const codeChery = await invokeApp(app, { method: 'GET', url: '/api/verifycode' });
  const cheryReg = await invokeApp(app, {
    method: 'POST',
    url: '/api/regist',
    body: {
      username: aesEncrypt('chery', codeChery.json.data.value),
      password: aesEncrypt('admin123456', codeChery.json.data.value),
      verifyCodeKey: codeChery.json.data.key
    }
  });
  const cheryId = cheryReg.json.data.user.id;
  const cheryToken = cheryReg.json.data.accessToken;

  const saveCfgRes = await invokeApp(app, {
    method: 'PUT',
    url: '/api/admin/pocket-id',
    headers: { Authorization: cheryToken },
    body: {
      issuer,
      clientId,
      clientSecret,
      redirectUri: 'https://www.xcherry.top/api/auth/pocket-id/callback',
      scopes: 'openid profile email'
    }
  });
  assert.equal(saveCfgRes.status, 200);
  assert.equal(saveCfgRes.json.data.enabled, true);

  // 2. Pocket ID 中的 chery 登录，应自动合并绑定到已有的本地 chery 管理员账号（同一 user_id）
  const loginRedirect = await invokeApp(app, {
    method: 'GET',
    url: '/api/auth/pocket-id/login?from=%2Fmain%2Fmqtt'
  });
  assert.equal(loginRedirect.status, 302);
  const authUrl = new URL(loginRedirect.headers.location);
  const state = authUrl.searchParams.get('state');
  currentNonce = authUrl.searchParams.get('nonce');
  const expectedChallenge = authUrl.searchParams.get('code_challenge');

  const callbackRes = await invokeApp(app, {
    method: 'GET',
    url: `/api/auth/pocket-id/callback?code=auth_code_123&state=${encodeURIComponent(state)}`
  });
  assert.equal(callbackRes.status, 302);
  assert.ok(
    String(callbackRes.headers.location).startsWith('https://www.xcherry.top/#/login?'),
    '回调重定向应自动使用在线配置 redirectUri 的前端域名而非 localhost:5173'
  );

  const computedChallenge = base64UrlEncode(
    crypto.createHash('sha256').update(lastCodeVerifier).digest()
  );
  assert.equal(computedChallenge, expectedChallenge);

  const hashQuery = new URLSearchParams(String(callbackRes.headers.location).split('?')[1]);
  const oidcCode = hashQuery.get('oidcCode');
  assert.ok(oidcCode);

  const exchangeRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/pocket-id/exchange',
    body: { code: oidcCode }
  });
  assert.equal(exchangeRes.status, 200);
  assert.equal(exchangeRes.json.data.user.id, cheryId);
  assert.equal(exchangeRes.json.data.user.isAdmin, true);

  // 3. 第二个未在本地注册过的陌生 Pocket ID 用户（Carol）登录 -> 必须跳转要求输入邀请码（oidcPending）
  currentSub = 'pocket-user-002';
  currentName = 'Carol Pocket';
  currentPreferredUsername = 'carol';
  currentEmail = 'carol@example.com';

  const loginRedirect2 = await invokeApp(app, {
    method: 'GET',
    url: '/api/auth/pocket-id/login?from=%2Fmain%2Fservices'
  });
  const authUrl2 = new URL(loginRedirect2.headers.location);
  currentNonce = authUrl2.searchParams.get('nonce');
  const callbackRes2 = await invokeApp(app, {
    method: 'GET',
    url: `/api/auth/pocket-id/callback?code=auth_code_456&state=${encodeURIComponent(
      authUrl2.searchParams.get('state')
    )}`
  });
  assert.equal(callbackRes2.status, 302);
  const hashQuery2 = new URLSearchParams(String(callbackRes2.headers.location).split('?')[1]);
  const pendingToken = hashQuery2.get('oidcPending');
  assert.ok(pendingToken);
  assert.equal(hashQuery2.get('oidcCode'), null);

  // 4. 错误邀请码激活 Carol 应被拒绝；使用 chery 生成的有效邀请码激活成功
  const badActivate = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/pocket-id/complete-registration',
    body: { pendingToken, inviteCode: 'CHX-INVALID' }
  });
  assert.equal(badActivate.json.status, false);

  const newInvite = await invokeApp(app, {
    method: 'POST',
    url: '/api/admin/invite-codes',
    headers: { Authorization: cheryToken },
    body: { note: '给 Carol OIDC 激活' }
  });
  const carolActivate = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/pocket-id/complete-registration',
    body: { pendingToken, inviteCode: newInvite.json.data.code }
  });
  assert.equal(carolActivate.json.status, true);
  assert.equal(carolActivate.json.data.user.username, 'carol');
  assert.notEqual(carolActivate.json.data.user.id, cheryId);
  assert.equal(carolActivate.json.data.returnTo, '/main/services');

  // 5. Carol 激活绑定后再次通过 Pocket ID 登录，无需再填邀请码直接返回 oidcCode
  const loginRedirect3 = await invokeApp(app, {
    method: 'GET',
    url: '/api/auth/pocket-id/login'
  });
  const authUrl3 = new URL(loginRedirect3.headers.location);
  currentNonce = authUrl3.searchParams.get('nonce');
  const callbackRes3 = await invokeApp(app, {
    method: 'GET',
    url: `/api/auth/pocket-id/callback?code=auth_code_789&state=${encodeURIComponent(
      authUrl3.searchParams.get('state')
    )}`
  });
  const oidcCode3 = new URLSearchParams(String(callbackRes3.headers.location).split('?')[1]).get(
    'oidcCode'
  );
  assert.ok(oidcCode3);

  const { db, iot } = app.locals;
  const { broker } = await iot.open();
  t.after(async () => {
    await new Promise(resolve => broker.close(resolve));
    db.close();
  });
  const id = 'esp01-aabbccddeeff';
  db.prepare(`INSERT INTO iot_devices(id,owner,name,password_hash,production_status)
    VALUES (?,?,'test',randomblob(32),'ready')`).run(id, carolActivate.json.data.user.id);
  const request = (operation, body) => invokeApp(app, {
    method: 'POST', encrypted: true, url: `/api/iot/devices/${id}/${operation}`,
    headers: { Authorization: carolActivate.json.data.accessToken }, body
  });
  async function verify() {
    const challenge = await request('reauth', {});
    assert.equal(challenge.status, 200);
    const params = new URL(challenge.json.data.url).searchParams;
    assert.equal(params.get('max_age'), '0');
    currentNonce = params.get('nonce');
    return invokeApp(app, { url: `/api/auth/pocket-id/callback?code=proof&state=${params.get('state')}` });
  }
  assert.equal((await verify()).status, 403);
  authTime = Math.floor(Date.now()/1000) + 1;
  const verified = await verify();
  assert.equal(verified.status, 200);
  const proof = verified.text.split('\n').at(-1);
  assert.match(proof, /^[a-f0-9]{32}$/);
  assert.equal((await request('unbind', { proof })).status, 200);
  assert.equal(db.prepare('SELECT owner FROM iot_devices WHERE id=?').get(id).owner, null);
});

test('accessToken 过期返回 401 时，通过 refreshToken 无感刷新并重放 /api/userinfo 成功', async () => {
  const jwt = require('jsonwebtoken');
  const app = createApp({
    enableLogger: false,
    config: {
      sqlitePath: ':memory:',
      accessTokenSecret: 'test-access-secret',
      refreshTokenSecret: 'test-refresh-secret',
      accessTokenTtl: 60,
      refreshTokenTtl: 3600
    }
  });

  // 初始化 chery 获取 refreshToken
  const code = await invokeApp(app, { method: 'GET', url: '/api/verifycode' });
  const reg = await invokeApp(app, {
    method: 'POST',
    url: '/api/regist',
    body: {
      username: aesEncrypt('chery', code.json.data.value),
      password: aesEncrypt('secret123', code.json.data.value),
      verifyCodeKey: code.json.data.key,
      name: 'chery'
    }
  });
  assert.equal(reg.json.status, true);

  // 构造一个已过期的 accessToken
  const expiredAccess =
    'Bearer ' +
    jwt.sign(
      { id: reg.json.data.user.id, username: 'chery', name: 'chery', type: 'access' },
      'test-access-secret',
      { expiresIn: -10 }
    );

  let currentAccessToken = expiredAccess;
  let currentRefreshToken = reg.json.data.refreshToken;
  let refreshCalledCount = 0;

  // 模拟前端 chery-fetch tokenRefreshMiddleware 的 401 -> /refreshToken -> next(true) 重放流程
  async function requestWithAutoRefresh(url) {
    let res = await invokeApp(app, {
      method: 'GET',
      url,
      headers: { Authorization: currentAccessToken }
    });
    if (res.status === 401) {
      refreshCalledCount += 1;
      const refreshRes = await invokeApp(app, {
        method: 'POST',
        url: '/api/refreshToken',
        headers: { Authorization: currentRefreshToken }
      });
      assert.equal(refreshRes.status, 200);
      assert.equal(refreshRes.json.status, true);
      currentAccessToken = refreshRes.json.data.accessToken;
      currentRefreshToken = refreshRes.json.data.refreshToken;
      res = await invokeApp(app, {
        method: 'GET',
        url,
        headers: { Authorization: currentAccessToken }
      });
    }
    return res;
  }

  const finalRes = await requestWithAutoRefresh('/api/userinfo');
  assert.equal(refreshCalledCount, 1);
  assert.equal(finalRes.status, 200);
  assert.equal(finalRes.json.status, true);
  assert.equal(finalRes.json.data.name, 'chery');
});

test('V-AUTH: 站点会话 sid 签发、同 sid 轮换、旧无 sid Token 平滑升级、退出撤销与内部核验接口', async () => {
  const jwt = require('jsonwebtoken');
  const app = createApp({
    enableLogger: false,
    config: {
      sqlitePath: ':memory:',
      accessTokenSecret: 'test-access-secret',
      refreshTokenSecret: 'test-refresh-secret',
      accessTokenTtl: 600,
      refreshTokenTtl: 3600,
      desktopInternalSecret: 'internal-secret-key-01'
    }
  });

  // 1. 注册管理员并检查签发的 sid
  const code = await invokeApp(app, { method: 'GET', url: '/api/verifycode' });
  const reg = await invokeApp(app, {
    method: 'POST',
    url: '/api/regist',
    body: {
      username: aesEncrypt('chery', code.json.data.value),
      password: aesEncrypt('secret123', code.json.data.value),
      verifyCodeKey: code.json.data.key,
      name: 'chery'
    }
  });
  assert.equal(reg.json.status, true);
  const access1 = reg.json.data.accessToken;
  const refresh1 = reg.json.data.refreshToken;
  const payloadA1 = app.locals.tokenService.verifyAccessToken(access1);
  const payloadR1 = app.locals.tokenService.verifyRefreshToken(refresh1);
  assert.ok(payloadA1.sid);
  assert.equal(payloadA1.sid, payloadR1.sid);

  // 2. 内部核验接口校验：错误密钥 403，正确密钥 200
  const badKeyRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/internal/desktop-auth/introspect',
    headers: {
      Authorization: access1,
      'X-Desktop-Service-Key': 'wrong-key'
    },
    body: {}
  });
  assert.equal(badKeyRes.status, 403);
  assert.equal(badKeyRes.json.data.code, 'INVALID_SERVICE_KEY');

  const okIntrospect = await invokeApp(app, {
    method: 'POST',
    url: '/api/internal/desktop-auth/introspect',
    headers: {
      Authorization: access1,
      'X-Desktop-Service-Key': 'internal-secret-key-01'
    },
    body: { expectedSessionId: payloadA1.sid }
  });
  assert.equal(okIntrospect.status, 200);
  assert.equal(okIntrospect.json.status, true);
  assert.equal(okIntrospect.json.data.userId, reg.json.data.user.id);
  assert.equal(okIntrospect.json.data.siteSessionId, payloadA1.sid);

  // 3. 刷新轮换保持同一 sid，旧 refresh1 立即失效
  const rotatedRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/refreshToken',
    headers: { Authorization: refresh1 }
  });
  assert.equal(rotatedRes.status, 200);
  const access2 = rotatedRes.json.data.accessToken;
  const refresh2 = rotatedRes.json.data.refreshToken;
  const payloadA2 = app.locals.tokenService.verifyAccessToken(access2);
  const payloadR2 = app.locals.tokenService.verifyRefreshToken(refresh2);
  assert.equal(payloadA2.sid, payloadA1.sid);
  assert.equal(payloadR2.sid, payloadA1.sid);
  assert.notEqual(payloadR2.jti, payloadR1.jti);

  const reuseOldRefresh = await invokeApp(app, {
    method: 'POST',
    url: '/api/refreshToken',
    headers: { Authorization: refresh1 }
  });
  assert.equal(reuseOldRefresh.status, 401);

  // 4. 旧无 sid 的 Access Token 访问桌面核验返回 401 SESSION_UPGRADE_REQUIRED，旧无 sid Refresh Token 轮换自动升级创建 sid
  const legacyAccess =
    'Bearer ' +
    jwt.sign(
      { id: reg.json.data.user.id, username: 'chery', name: 'chery', type: 'access' },
      'test-access-secret',
      { expiresIn: 600 }
    );
  const legacyIntrospect = await invokeApp(app, {
    method: 'POST',
    url: '/api/internal/desktop-auth/introspect',
    headers: {
      Authorization: legacyAccess,
      'X-Desktop-Service-Key': 'internal-secret-key-01'
    },
    body: {}
  });
  assert.equal(legacyIntrospect.status, 401);
  assert.equal(legacyIntrospect.json.data.code, 'SESSION_UPGRADE_REQUIRED');

  const legacyJti = 'legacy_jti_without_sid_01';
  app.locals.authRepo.saveRefreshToken({
    jti: legacyJti,
    userId: reg.json.data.user.id,
    sessionId: null,
    expiresAt: Date.now() + 3600 * 1000
  });
  const legacyRefresh =
    'Bearer ' +
    jwt.sign(
      { id: reg.json.data.user.id, jti: legacyJti, type: 'refresh' },
      'test-refresh-secret',
      { expiresIn: 3600 }
    );
  const upgradedRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/refreshToken',
    headers: { Authorization: legacyRefresh }
  });
  assert.equal(upgradedRes.status, 200);
  const upgradedPayload = app.locals.tokenService.verifyAccessToken(
    upgradedRes.json.data.accessToken
  );
  assert.ok(upgradedPayload.sid);
  assert.notEqual(upgradedPayload.sid, payloadA1.sid);

  // 5. 退出会话 1（refresh2）：仅撤销 sid1，不影响已升级的另一条会话（upgradedPayload.sid）
  const logoutRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/logout',
    body: { refreshToken: refresh2 }
  });
  assert.equal(logoutRes.status, 200);

  // 退出后即使 access2 未过 JWT exp，requireAuth 和 introspect 均立即拒绝
  const userinfoAfterLogout = await invokeApp(app, {
    method: 'GET',
    url: '/api/userinfo',
    headers: { Authorization: access2 }
  });
  assert.equal(userinfoAfterLogout.status, 401);

  const introspectAfterLogout = await invokeApp(app, {
    method: 'POST',
    url: '/api/internal/desktop-auth/introspect',
    headers: {
      Authorization: access2,
      'X-Desktop-Service-Key': 'internal-secret-key-01'
    },
    body: { expectedSessionId: payloadA1.sid }
  });
  assert.equal(introspectAfterLogout.status, 401);
  assert.equal(introspectAfterLogout.json.data.code, 'SESSION_REVOKED');

  // 另一条会话仍然有效，但不能冒用已撤销的 expectedSessionId
  const otherSessionOk = await invokeApp(app, {
    method: 'POST',
    url: '/api/internal/desktop-auth/introspect',
    headers: {
      Authorization: upgradedRes.json.data.accessToken,
      'X-Desktop-Service-Key': 'internal-secret-key-01'
    },
    body: { expectedSessionId: upgradedPayload.sid }
  });
  assert.equal(otherSessionOk.status, 200);

  const crossSessionHijack = await invokeApp(app, {
    method: 'POST',
    url: '/api/internal/desktop-auth/introspect',
    headers: {
      Authorization: upgradedRes.json.data.accessToken,
      'X-Desktop-Service-Key': 'internal-secret-key-01'
    },
    body: { expectedSessionId: payloadA1.sid }
  });
  assert.equal(crossSessionHijack.status, 401);
  assert.equal(crossSessionHijack.json.data.code, 'SESSION_MISMATCH');
});
