const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const deviceIdPattern = /^esp01-[0-9a-f]{12}$/;
const uint32 = value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
const sessionIdValid = value => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);
const requestIdValid = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,48}$/.test(value);
const errors = new Set(['CONFLICT', 'STALE_SESSION', 'INVALID_PAYLOAD', 'INVALID_ACTION']);

function parseReport(id, topic, payload) {
  if (!payload.length || payload.length > 256) return null;
  if (topic === 'availability') {
    const value = payload.toString();
    return value === 'online' || value === 'offline' ? value : null;
  }
  let data;
  try {
    data = JSON.parse(payload.toString());
  } catch {
    return null;
  }
  if (topic === 'info') {
    if (data?.deviceId !== id || data.protocol !== 1 || data.type !== 'relay' || data.model !== 'ESP-01S' ||
        !Array.isArray(data.capabilities) || !data.capabilities.includes('relay') ||
        typeof data.firmware !== 'string' || !data.firmware.length || data.firmware.length > 48) return null;
    return { deviceId: id, firmware: data.firmware, model: data.model, protocol: 1, type: 'relay', capabilities: ['relay'] };
  }
  if (!sessionIdValid(data?.sessionId) || !uint32(data.seq) || typeof data.relay !== 'boolean') return null;
  const { sessionId, relay, seq, source, rssi, uptime, requestId, ok, error } = data;
  if (topic === 'state' && ['boot', 'button', 'mqtt'].includes(source) && Number.isInteger(rssi) && uint32(uptime)) {
    return { sessionId, relay, seq, source, rssi, uptime };
  }
  if (topic === 'ack' && requestIdValid(requestId) && typeof ok === 'boolean' &&
      (ok ? error === undefined : errors.has(error))) {
    return { sessionId, relay, seq, requestId, ok, error };
  }
  return null;
}

function commandPayload(body) {
  const { action, requestId, sessionId, expectedSeq, relay } = body || {};
  if (!requestIdValid(requestId)) return null;
  if (action === 'get' && Object.keys(body).length === 2) return { action, requestId };
  if (action === 'set' && Object.keys(body).length === 5 && typeof relay === 'boolean' &&
      sessionIdValid(sessionId) && uint32(expectedSeq)) {
    return { action, requestId, sessionId, expectedSeq, relay };
  }
  return null;
}

function createRelayService(db, { ackTimeout = 8000, now = Date.now } = {}) {
  const connections = new Map();
  const getDevice = db.prepare('SELECT * FROM iot_devices WHERE id = ?');
  const list = db.prepare('SELECT * FROM iot_devices WHERE owner = ? ORDER BY rowid');
  const saveInfo = db.prepare('UPDATE iot_devices SET firmware = ? WHERE id = ?');
  const saveState = db.prepare('UPDATE iot_devices SET state = ?, reported_at = ? WHERE id = ?');
  const history = db.prepare(`SELECT command, status, error, created_at AS createdAt FROM iot_commands
    WHERE device_id = ? AND auth_version = ? ORDER BY created_at DESC, rowid DESC LIMIT 10`);
  const lookup = db.prepare('SELECT command, status, auth_version FROM iot_commands WHERE device_id = ? AND request_id = ?');
  const insert = db.prepare(`INSERT INTO iot_commands(device_id,request_id,command,created_at,status,auth_version,actor)
    VALUES (?,?,?,?,'pending',?,?)`);
  const markUncertain = db.prepare('UPDATE iot_devices SET uncertain=1 WHERE id=?');
  const rejected = db.prepare('UPDATE iot_devices SET uncertain=0 WHERE id=?');
  const verified = db.prepare(`UPDATE iot_devices SET uncertain=0,
    tested=CASE WHEN production_status='pending' THEN 1 ELSE tested END WHERE id=?`);
  const complete = db.prepare(`UPDATE iot_commands SET status = ?, error = ?
    WHERE device_id = ? AND request_id = ? AND status = 'pending'`);
  let transport;

  function attach(broker) {
    db.prepare("UPDATE iot_commands SET status = 'unknown', error = 'RESTART' WHERE status = 'pending'").run();
    transport = broker;
  }

  function notify(owner, id, event, data) {
    const row = getDevice.get(id);
    if (owner && (event === 'removed' || row?.owner === owner)) {
      transport?.notify(owner, { deviceId: id, authVersion: row.auth_version, event, data });
    }
  }

  function ready(link) {
    return Boolean(link?.online && link.info && link.state && transport.subscribed(link.client));
  }

  function fresh(link) {
    return ready(link) && link.verified && !link.needsReport && now() - link.reportedAt < 90000;
  }

  function synchronize(link) {
    if (!ready(link) || link.pending || link.probing) return;
    const row = getDevice.get(link.id);
    if (row.production_status !== 'pending' && !row.owner) return;
    link.probing = true;
    link.verified = false;
    send(link.id, { action: 'get', requestId: randomUUID() }, true);
  }

  function ownershipChanged(id) {
    const link = connections.get(id);
    if (!link) return;
    clearTimeout(link.expiry);
    link.verified = link.probing = false;
    link.awaitingState = null;
    synchronize(link);
  }

  function describe(row) {
    const link = connections.get(row.id);
    return {
      deviceId: row.id, name: row.name, model: row.model, authVersion: row.auth_version,
      productionStatus: row.production_status, firmware: row.firmware, online: ready(link), fresh: fresh(link),
      state: JSON.parse(row.state), reportedAt: row.reported_at,
      commands: history.all(row.id, row.auth_version).map(({ command, ...result }) => ({ ...JSON.parse(command), ...result }))
    };
  }

  function finish(link, status, error = null) {
    const pending = link.pending;
    if (!pending) return;
    complete.run(status, error, link.id, pending.requestId);
    clearTimeout(pending.timeout);
    link.pending = null;
    if (status !== 'success') link.needsReport = true;
    if (status === 'unknown') link.verified = false;
    notify(pending.owner, link.id, 'result', { requestId: pending.requestId, status, error });
  }

  function disconnect(id, client) {
    const link = connections.get(id);
    if (!link || (client && link.client !== client)) return;
    connections.delete(id);
    clearTimeout(link.expiry);
    finish(link, 'unknown', 'DISCONNECTED');
    notify(getDevice.get(id)?.owner, id, 'availability', 'offline');
    if (!client) link.client.close();
  }

  function connect(client, row) {
    disconnect(row.id);
    connections.set(row.id, { id: row.id, client, online: false });
  }

  function receive(client, id, topic, data) {
    const link = connections.get(id);
    if (!link || link.client !== client) return;
    const row = getDevice.get(id);
    const owner = row.production_status === 'ready' ? row.owner : null;
    if (topic === 'info') {
      saveInfo.run(data.firmware, id);
      link.info = true;
    } else if (topic === 'availability') {
      link.online = data === 'online';
      if (!link.online) {
        finish(link, 'unknown', 'DISCONNECTED');
        ownershipChanged(id);
      }
    } else if (topic === 'state') {
      const prior = link.state;
      if (prior && (prior.sessionId !== data.sessionId || data.seq < prior.seq ||
          (data.seq === prior.seq && prior.relay !== data.relay))) return;
      // A delayed heartbeat must not re-enable writes between the ACK and its state report.
      const expected = link.awaitingState;
      if (expected && (data.seq < expected.seq || (data.seq === expected.seq && data.relay !== expected.relay))) return;
      const time = now();
      if (link.reportedAt && time - link.reportedAt >= 90000) {
        link.verified = false;
        if (!link.pending && !expected) link.probing = false;
      }
      if (expected && expected.ok && expected.seq === data.seq && expected.relay === data.relay) {
        if (expected.action === 'get') link.verified = true;
        if (link.verified) verified.run(id);
      } else if (expected?.ok) {
        link.verified = link.probing = false;
      }
      if (owner && link.verified) saveState.run(JSON.stringify(data), time, id);
      link.reportedAt = time;
      link.state = data;
      link.needsReport = false;
      link.awaitingState = null;
      clearTimeout(link.expiry);
      link.expiry = setTimeout(() => {
        link.probing = false;
        synchronize(link);
      }, 90000);
      link.expiry.unref();
    } else if (topic === 'ack') {
      const pending = link.pending;
      if (!pending || pending.requestId !== data.requestId || link.state.sessionId !== data.sessionId) return;
      if (data.ok && pending.action === 'set' && (data.relay !== pending.relay || data.seq !== pending.resultSeq)) return;
      if (data.seq < pending.startSeq || (data.seq === link.state.seq && data.relay !== link.state.relay)) return;
      link.awaitingState = { ...data, action: pending.action };
      link.needsReport = true;
      if (!data.ok && pending.action === 'set') rejected.run(id);
      finish(link, data.ok ? 'success' : 'failed', data.error);
    }
    notify(owner, id, topic, data);
    if (!link.verified && !link.awaitingState) synchronize(link);
  }

  function send(id, body, automatic = false) {
    const command = commandPayload(body);
    if (!command) return { error: '无效的 V1 指令或请求 ID', code: 400 };
    const json = JSON.stringify(command);
    const { action, requestId } = command;
    const row = getDevice.get(id);
    const factory = row?.production_status === 'pending' && automatic && action === 'get';
    if (!factory && (!row?.owner || row.production_status !== 'ready')) return { error: '设备未放行', code: 409 };
    const previous = lookup.get(id, requestId);
    if (previous) {
      if (previous.auth_version !== row.auth_version || !isDeepStrictEqual(JSON.parse(previous.command), command)) {
        return { error: '请求 ID 已用于其他指令', code: 409 };
      }
      return { requestId, status: previous.status };
    }
    const link = connections.get(id);
    if (!ready(link)) return { error: '设备离线或尚未就绪', code: 409 };
    if (link.pending) return { error: '上一条指令仍在等待回执', code: 409 };
    if (action === 'set' && (!fresh(link) || command.sessionId !== link.state.sessionId ||
        command.expectedSeq !== link.state.seq)) {
      return { error: '设备状态已变化或过期，请刷新后重新确认', code: 409 };
    }
    if (action === 'set') markUncertain.run(id);
    else {
      if (!fresh(link)) link.verified = false;
      link.awaitingState = null;
    }
    insert.run(id, requestId, json, now(), row.auth_version, factory || automatic ? null : row.owner);
    const timeout = setTimeout(() => {
      if (link.pending?.requestId !== requestId) return;
      finish(link, 'unknown', 'TIMEOUT');
      if (action === 'set' && ready(link)) {
        link.probing = false;
        synchronize(link);
      }
    }, ackTimeout);
    const startSeq = link.state.seq;
    const resultSeq = startSeq + Number(action === 'set' && link.state.relay !== command.relay);
    link.pending = { ...command, timeout, startSeq, resultSeq, owner: factory ? null : row.owner, version: row.auth_version };
    notify(link.pending.owner, id, 'pending', command);
    transport.publish(id, json, err => {
      if (err && link.pending?.requestId === requestId) finish(link, 'unknown', 'PUBLISH_ERROR');
    });
    return { requestId, status: lookup.get(id, requestId).status };
  }

  return {
    attach, connect, disconnect, receive, describe, send, notify, ownershipChanged,
    find: id => getDevice.get(id),
    pending: id => Boolean(connections.get(id)?.pending),
    devices: owner => list.all(owner).map(describe),
    canDeliver(id, client, payload) {
      const link = connections.get(id);
      const row = getDevice.get(id);
      return link?.client === client && ready(link) && row?.production_status !== 'disabled' &&
        link.pending?.version === row.auth_version && link.pending.requestId === JSON.parse(payload).requestId;
    }
  };
}

module.exports = { createRelayService, deviceIdPattern, parseReport };
