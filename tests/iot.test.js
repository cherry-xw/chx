const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { openClient } = require('./iotClient');
const { createDatabase, initSchema } = require('../db/sqlite');
const { createIotBroker, digest } = require('../utils/iotBroker');
const { createRelayService } = require('../utils/iotRelay');

const id = 'esp01-123456abcdef';
const prefix = `chery/v1/devices/${id}/`;
const state = { relay: false, sessionId: '0000000100000002', seq: 0, source: 'boot', uptime: 1, rssi: -55 };
const set = { requestId: 'on-1', action: 'set', sessionId: state.sessionId, expectedSeq: 0, relay: true };

test('restart restores only last known state and never replays pending commands', t => {
  const db = createDatabase();
  t.after(() => db.close());
  db.exec("INSERT INTO users (id,name,created_at,updated_at) VALUES ('u','user','now','now')");
  db.prepare(`INSERT INTO iot_devices(id,owner,name,password_hash,state,reported_at,production_status)
    VALUES (?,'u','Voron',?,?,?,'ready')`).run(id, digest('test'), JSON.stringify(state), Date.now());
  db.prepare(`INSERT INTO iot_commands(device_id,request_id,command,created_at,status)
    VALUES (?,?,?,?,'pending')`).run(id, set.requestId, JSON.stringify(set), Date.now());
  initSchema(db);
  const relays = createRelayService(db);
  relays.attach({ publish: () => assert.fail('unexpected command replay') });
  const [device] = relays.devices('u');
  assert.equal(device.online, false);
  assert.equal(device.fresh, false);
  assert.deepEqual(device.state, state);
  assert.equal(device.commands[0].error, 'RESTART');
  assert.equal(relays.send(id, set).status, 'unknown');
  assert.equal(relays.send(id, { ...set, requestId: 'new-id' }).code, 409);
});

async function fixture(t, ackTimeout = 3000) {
  const db = createDatabase();
  db.exec("INSERT INTO users (id,name,created_at,updated_at) VALUES ('u','user','now','now')");
  db.prepare("INSERT INTO iot_devices(id,owner,name,password_hash,production_status) VALUES (?,'u','Voron',?,'ready')").run(id, digest('test'));
  let time = Date.now();
  const relays = createRelayService(db, { ackTimeout, now: () => time++ });
  const gateway = await createIotBroker(relays, session => session.owner === 'u');
  t.after(async () => {
    await new Promise(resolve => gateway.broker.close(resolve));
    db.close();
  });
  const open = ticket => openClient(t, gateway.broker, ticket || { deviceId: id, password: 'test' });
  const device = await open();
  const report = (topic, data) => device.publishAsync(prefix + topic,
    typeof data === 'string' ? data : JSON.stringify(data), { qos: 1, retain: topic !== 'ack' });
  await device.subscribeAsync(prefix + 'cmd', { qos: 1 });
  await report('info', { deviceId: id, type: 'relay', model: 'ESP-01S', firmware: '0.3.0', protocol: 1, capabilities: ['relay'] });
  await report('state', state);
  assert.equal(relays.devices('u')[0].online, false);
  const first = once(device, 'message');
  await report('availability', 'online');
  const probe = JSON.parse((await first)[1]);
  assert.equal(probe.action, 'get');
  await report('state', state);
  assert.equal(relays.devices('u')[0].fresh, false);
  await report('ack', { ...state, requestId: probe.requestId, ok: true });
  assert.equal(relays.devices('u')[0].fresh, false);
  await report('state', state);
  return { relays, gateway, open, device, report, snapshot: () => relays.devices('u')[0], age: () => { time += 90001; } };
}

test('ESP-01S V1 over in-memory MQTT: exact command, ACK, physical changes and stale writes', { timeout: 5000 }, async t => {
  const { relays, gateway, open, device, report, snapshot, age } = await fixture(t);
  const ticket = gateway.ticket('u', 'sid');
  const browser = await open(ticket);
  await assert.rejects(open(ticket), /authorized/i);
  await assert.rejects(browser.subscribeAsync('chery/#', { qos: 1 }));
  await browser.subscribeAsync(ticket.topic, { qos: 1 });
  assert.equal(snapshot().fresh, true);
  const message = once(device, 'message');
  const update = once(browser, 'message');
  assert.equal(relays.send(id, set).status, 'pending');
  const [topic, body, packet] = await message;
  assert.equal(topic, prefix + 'cmd');
  assert.deepEqual(JSON.parse(body), set);
  assert.equal(packet.retain, false);
  assert.equal(packet.qos, 1);
  assert.equal(JSON.parse((await update)[1]).event, 'pending');
  assert.equal(relays.send(id, { ...set, requestId: 'concurrent' }).code, 409);
  const ack = { requestId: set.requestId, sessionId: state.sessionId, ok: true, relay: true, seq: 1 };
  await report('ack', { ...ack, requestId: 'unrelated' });
  await report('ack', { ...ack, sessionId: 'aaaaaaaaaaaaaaaa' });
  assert.equal(snapshot().commands[0].status, 'pending');
  await report('ack', ack);
  assert.equal(snapshot().commands[0].status, 'success');
  await report('state', state);
  assert.equal(snapshot().fresh, false);
  await report('state', { ...state, source: 'mqtt', seq: 1, relay: true });
  await report('state', { ...state, source: 'button', seq: 2 });
  await report('ack', ack);
  await report('state', { ...state, source: 'mqtt', seq: 1, relay: true });
  assert.equal(snapshot().state.relay, false);
  assert.equal(snapshot().state.seq, 2);
  assert.equal(relays.send(id, set).status, 'success');
  assert.equal(relays.send(id, { ...set, relay: false }).code, 409);
  assert.equal(relays.send(id, { ...set, requestId: 'stale' }).code, 409);
  assert.equal(relays.send(id, { ...set, action: 'toggle' }).code, 400);
  age();
  assert.equal(relays.send(id, { ...set, requestId: 'expired', expectedSeq: 2 }).code, 409);
  assert.equal(relays.send(id, { requestId: 'read', action: 'get' }).status, 'pending');
  const closed = once(gateway.broker, 'clientDisconnect');
  device.end();
  await closed;
  assert.equal(snapshot().online, false);
  assert.equal(snapshot().commands[0].status, 'unknown');
  assert.equal(relays.send(id, { requestId: 'offline', action: 'get' }).code, 409);
});

test('missing set receipt triggers only a get, never another set', { timeout: 5000 }, async t => {
  const { relays, device, report, snapshot } = await fixture(t, 100);
  const actions = [];
  device.on('message', (_, body) => actions.push(JSON.parse(body).action));
  const first = once(device, 'message');
  relays.send(id, set);
  await first;
  const query = JSON.parse((await once(device, 'message'))[1]);
  assert.deepEqual(actions, ['set', 'get']);
  await report('ack', { ...state, requestId: query.requestId, ok: true });
  await report('state', state);
  assert.deepEqual(snapshot().commands.map(row => row.status), ['success', 'unknown', 'success']);
  assert.equal(snapshot().fresh, true);
});

test('negative receipt and last will invalidate writes; a new connection cannot inherit online state', { timeout: 5000 }, async t => {
  const { relays, gateway, report, snapshot, open, device } = await fixture(t);
  const message = once(device, 'message');
  relays.send(id, set);
  await message;
  await report('ack', { ...state, requestId: set.requestId, ok: false, seq: 2, error: 'CONFLICT' });
  assert.equal(snapshot().commands[0].error, 'CONFLICT');
  assert.equal(snapshot().commands[0].status, 'failed');
  assert.equal(snapshot().fresh, false);
  await report('state', { ...state, seq: 2, source: 'button' });
  assert.equal(snapshot().fresh, true);
  const lost = once(gateway.broker, 'clientDisconnect');
  gateway.broker.clients[`chx_${id}`].conn.destroy();
  await lost;
  assert.equal(snapshot().online, false);
  const replacement = await open();
  await replacement.subscribeAsync(prefix + 'cmd', { qos: 1 });
  assert.equal(snapshot().online, false);
  assert.equal(snapshot().state.seq, 2);
  assert.equal(relays.send(id, { ...set, requestId: 'new-connection', expectedSeq: 2 }).code, 409);
});

test('browser cannot publish commands and devices cannot report for each other', { timeout: 5000 }, async t => {
  const { gateway, open, device, snapshot } = await fixture(t);
  const browser = await open(gateway.ticket('u', 'sid'));
  const denied = once(gateway.broker, 'clientDisconnect');
  browser.publish(prefix + 'cmd', JSON.stringify(set), { qos: 1 });
  await denied;
  assert.equal(snapshot().online, true);
  const closed = once(gateway.broker, 'clientDisconnect');
  device.publish('chery/v1/devices/esp01-123456aaaaaa/state', JSON.stringify(state), { qos: 1, retain: true });
  await closed;
  assert.equal(snapshot().online, false);
});
