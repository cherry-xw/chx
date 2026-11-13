const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSystemBridge, prepareProtectedNetworkChange } = require('../../desktop/system/systemBridge');

test('system probe retries exited helper and fails closed on invalid capability response', async () => {
  const streams = [];
  let invalid = false;
  const caps = ['system.helper', 'network', 'bluetooth', 'audio'].map((id) => ({ id, state: 'available', readable: true, writable: true }));
  const conn = { state: 'connected', capabilities: new Map(), client: { exec(_command, _opts, cb) {
    const stream = new EventEmitter();
    stream.stderr = new EventEmitter();
    stream.write = (line) => {
      const req = JSON.parse(line);
      const result = req.action === 'hello' ? { protocolVersion: 1, capabilities: caps } : { capabilities: invalid ? [] : caps };
      setImmediate(() => stream.emit('data', Buffer.from(`${JSON.stringify({ v: 1, id: req.id, ok: true, result })}\n`)));
    };
    stream.end = () => {};
    stream.close = () => {};
    streams.push(stream);
    setImmediate(() => cb(null, stream));
  } } };
  const bridge = createSystemBridge({
    config: { helperExecCommand: 'fixed', readTimeoutMs: 1000 },
    connectionManager: {
      ensureSftp: async () => {},
      getConnectionForOwner: () => conn,
      updateCapability: (_conn, id, cap) => conn.capabilities.set(id, { ...conn.capabilities.get(id), ...cap })
    },
    fileService: { reconcilePendingTemporaryFiles: async () => {} },
    taskRegistry: {
      createTask: () => ({ operationId: 'op' }),
      updateTask: (_id, update) => update
    }
  });
  assert.equal((await bridge.triggerProbeOperation('c', {})).state, 'succeeded');
  streams[0].emit('close', 127);
  assert.equal(conn.capabilities.get('network').readable, false);
  assert.equal((await bridge.triggerProbeOperation('c', {})).state, 'succeeded');
  streams[0].emit('close', 127);
  assert.equal(conn.capabilities.get('network').readable, true);
  invalid = true;
  assert.equal((await bridge.triggerProbeOperation('c', {})).state, 'failed');
  assert.equal(conn.capabilities.get('network').readable, false);
  assert.equal(conn.capabilities.get('network').reasonCode, 'HELPER_PROTOCOL_ERROR');
});

test('helper JSON lines preserve split UTF-8 and stream errors fail pending reads without crashing', async () => {
  let stream;
  let broken = false;
  let fallbackCalls = 0;
  const caps = ['system.helper', 'network', 'bluetooth', 'audio'].map((id) => ({ id, readable: true, writable: true }));
  const conn = { state: 'connected', capabilities: new Map(), client: { exec(_cmd, _opts, cb) {
    // The degraded environment snapshot uses a separate, non-JSON SSH exec.
    if (_cmd !== 'fixed-helper') { fallbackCalls++; return cb(new Error('fallback unavailable')); }
    stream = new EventEmitter(); stream.stderr = new EventEmitter(); stream.end = () => {}; stream.close = () => {};
    stream.write = (line) => {
      const req = JSON.parse(line);
      if (broken) return setImmediate(() => stream.emit('error', new Error('transport lost')));
      const result = req.action === 'hello' ? { protocolVersion: 1, capabilities: caps } : { hostname: '中文主机🖥', section: 'environment' };
      const bytes = Buffer.from(JSON.stringify({ v: 1, id: req.id, ok: true, result }) + '\n');
      setImmediate(() => { for (let i = 0; i < bytes.length; i++) stream.emit('data', bytes.subarray(i, i + 1)); });
    };
    cb(null, stream);
  } } };
  const bridge = createSystemBridge({ config: { helperExecCommand: 'fixed-helper', readTimeoutMs: 1000 },
    connectionManager: { getConnectionForOwner: () => conn, updateCapability: (_c, id, cap) => conn.capabilities.set(id, cap) } });
  assert.equal((await bridge.getSystemState('c', {}, 'environment')).hostname, '中文主机🖥');
  broken = true;
  const result = await bridge.getSystemState('c', {}, 'environment');
  assert.equal(result.helperVersion, null);
  assert.equal(fallbackCalls, 1);
  assert.equal(conn.capabilities.get('system.helper').reasonCode, 'HELPER_IO_ERROR');
});

test('helper startup cancellation rejects before exec returns and late channels are closed', async () => {
  let callback;
  const conn = { state: 'connected', capabilities: new Map(), client: { exec(_cmd, _opts, cb) { callback = cb; } } };
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000 },
    connectionManager: { ensureSftp: async () => {}, getConnectionForOwner: () => conn,
      updateCapability: (_c, id, cap) => conn.capabilities.set(id, cap) },
    fileService: { reconcilePendingTemporaryFiles: async () => {} },
    taskRegistry: { createTask: () => ({ operationId: 'op' }), updateTask: (_id, patch) => patch }
  });
  const probing = bridge.triggerProbeOperation('c', {});
  await new Promise((resolve) => setImmediate(resolve));
  conn.helperBridge.close('cancelled');
  assert.equal((await probing).state, 'failed');
  const late = new EventEmitter(); late.stderr = new EventEmitter();
  let closed = false; late.close = () => { closed = true; }; late.end = () => {};
  callback(null, late);
  assert.equal(closed, true);
  assert.doesNotThrow(() => late.emit('error', new Error('late channel error')));
  assert.doesNotThrow(() => late.stderr.emit('error', new Error('late stderr error')));
});

test('manually resolved network operations stay unknown and cannot be confirmed, rolled back or reconciled', async () => {
  let sent = 0;
  let observation = { checkpointGone: false };
  let raw = { kind: 'network.connect', state: 'unknown', target_identity: 'target', metadata: { checkpointPath: '/cp' } };
  const conn = { targetIdentity: 'target', state: 'connected', helperBridge: {
    ensureStarted: async () => ({}), sendRequest: async () => { sent++; return observation; }
  } };
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000 }, connectionManager: { getConnectionForOwner: () => conn },
    taskRegistry: { getTaskForOwner: () => raw, updateTask: (_id, patch) => { raw = { ...raw, ...patch }; return patch; } } });
  const params = { connectionId: 'c', acknowledgeUnknown: true };
  await assert.rejects(bridge.resolveNetworkOperation('op', {}, params), { code: 'CHECKPOINT_STILL_ACTIVE' });
  observation = { checkpointGone: true, requiresManualResolution: true };
  const result = await bridge.resolveNetworkOperation('op', {}, params);
  assert.equal(result.state, 'unknown');
  assert.equal(result.result.manuallyResolved, true);
  for (const method of ['confirmNetworkOperation', 'rollbackNetworkOperation', 'reconcileOperation']) {
    await assert.rejects(bridge[method]('op', {}, params), { code: 'INVALID_STATE' });
  }
  assert.equal(sent, 2);
});

test('network mutation lock is reserved before handshake and is not released by scan', async () => {
  let finishHandshake;
  const handshake = new Promise((resolve) => { finishHandshake = resolve; });
  let finishConnect;
  const connect = new Promise((resolve) => { finishConnect = resolve; });
  const conn = { state: 'connected', targetIdentity: 'target', helperBridge: {
    ensureStarted: () => handshake,
    sendRequest: (action) => action === 'network.prepare' ? Promise.resolve({ checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/7', checkpointOwner: ':1.7', checkpointBootId: '11111111-1111-1111-1111-111111111111', checkpointCreated: 1234 }) : action === 'network.apply' ? connect : Promise.resolve({ networks: [] })
  } };
  let raw = { target_identity: 'target', state: 'running' };
  let nextId = 0;
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000, networkRollbackSeconds: 30 },
    desktopRepo: { getOperationRaw: () => raw },
    connectionManager: { getConnectionForOwner: () => conn },
    taskRegistry: {
      createTask: () => ({ operationId: `op${++nextId}` }),
      updateTask: (id, update) => { if (id === 'op1') raw = { ...raw, ...update }; return update; },
      registerRuntimeHandler: () => {}
    }
  });
  const connectParams = { action: 'network.connect', params: { adapterId: 'a', networkId: 'n' } };
  const first = bridge.executeSystemAction('c', {}, connectParams);
  await assert.rejects(bridge.executeSystemAction('c', {}, connectParams), { code: 'RESOURCE_BUSY' });
  finishHandshake({ capabilities: [{ id: 'network', details: { checkpointTransactionVersion: 1 } }] });
  await bridge.executeSystemAction('c', {}, { action: 'network.scan', params: { adapterId: 'a' } });
  await assert.rejects(bridge.executeSystemAction('c', {}, connectParams), { code: 'RESOURCE_BUSY' });
  finishConnect({ awaitingConfirmation: true, checkpointExpiresAt: Date.now() + 30000 });
  assert.equal((await first).state, 'awaiting-user');
});

test('a timed out device mutation reports unknown, never a definite failure', async () => {
  const conn = { state: 'connected', targetIdentity: 'target', helperBridge: {
    ensureStarted: async () => ({ capabilities: [{ id: 'network', details: { checkpointTransactionVersion: 1 } }] }),
    sendRequest: async (action) => { if (action === 'network.prepare') return { checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/7', checkpointOwner: ':1.7', checkpointBootId: '11111111-1111-1111-1111-111111111111', checkpointCreated: 1234 }; throw Object.assign(new Error('timeout'), { code: 'TIMEOUT' }); }
  } };
  let raw = { target_identity: 'target', state: 'running' };
  const bridge = createSystemBridge({ config: { readTimeoutMs: 10, networkRollbackSeconds: 30 },
    desktopRepo: { getOperationRaw: () => raw },
    connectionManager: { getConnectionForOwner: () => conn },
    taskRegistry: {
      createTask: () => ({ operationId: 'op' }),
      updateTask: (_id, update) => { raw = { ...raw, ...update }; return update; },
      registerRuntimeHandler: () => {}
    }
  });
  const result = await bridge.executeSystemAction('c', {}, { action: 'bluetooth.connect', params: { adapterId: 'a', deviceId: 'd' } });
  assert.equal(result.state, 'unknown');
  assert.equal(result.errorCode, 'SYSTEM_RESULT_UNKNOWN');
});

test('audio readback identity change reports an unknown mutation result', async () => {
  const conn = { state: 'connected', targetIdentity: 'target', helperBridge: {
    ensureStarted: async () => ({}),
    sendRequest: async () => { throw Object.assign(new Error('unconfirmed'), { code: 'AUDIO_RESULT_UNKNOWN' }); }
  } };
  const bridge = createSystemBridge({ config: { readTimeoutMs: 10 }, connectionManager: { getConnectionForOwner: () => conn },
    taskRegistry: { createTask: () => ({ operationId: 'op' }), updateTask: (_id, patch) => patch, registerRuntimeHandler: () => {} } });
  const result = await bridge.executeSystemAction('c', {}, { action: 'audio.set-mute', params: { sinkId: '42', sinkSerial: '1', muted: true } });
  assert.equal(result.state, 'unknown');
  assert.equal(result.errorCode, 'SYSTEM_RESULT_UNKNOWN');
});

test('network mutations never fall back to an unprotected helper', async () => {
  const sent = [];
  const conn = { state: 'connected', targetIdentity: 'target', helperBridge: {
    ensureStarted: async () => ({ capabilities: [] }),
    sendRequest: async (action) => { sent.push(action); return {}; }
  } };
  const bridge = createSystemBridge({ config: {}, connectionManager: { getConnectionForOwner: () => conn }, taskRegistry: {} });
  for (const [action, params] of Object.entries({ 'network.connect': { adapterId: 'a', networkId: 'n' }, 'network.disconnect': { adapterId: 'a' }, 'network.set-enabled': { adapterId: 'a', enabled: false } })) {
    await assert.rejects(bridge.executeSystemAction('c', {}, { action, params }), { code: 'CHECKPOINT_UNAVAILABLE' });
  }
  assert.deepEqual(sent, []);
});

test('network transaction support alone does not authorize global wireless switching', async () => {
  const sent = [];
  const conn = { state: 'connected', targetIdentity: 'target', helperBridge: {
    ensureStarted: async () => ({ capabilities: [{ id: 'network', details: { checkpointTransactionVersion: 1 } }] }),
    sendRequest: async (action) => { sent.push(action); return {}; }
  } };
  const bridge = createSystemBridge({ config: {}, connectionManager: { getConnectionForOwner: () => conn }, taskRegistry: {} });
  await assert.rejects(bridge.executeSystemAction('c', {}, { action: 'network.set-enabled', params: { adapterId: 'a', enabled: false } }), { code: 'CHECKPOINT_UNAVAILABLE' });
  assert.deepEqual(sent, []);
});

test('uncertain network mutation remains locked after disconnect', async () => {
  let runtime;
  let raw = { target_identity: 'target', state: 'running' };
  const conn = { state: 'connected', targetIdentity: 'target', helperBridge: {
    ensureStarted: async () => ({ capabilities: [{ id: 'network', details: { checkpointTransactionVersion: 1 } }] }),
    sendRequest: async (action) => { if (action === 'network.prepare') return { checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/7', checkpointOwner: ':1.7', checkpointBootId: '11111111-1111-1111-1111-111111111111', checkpointCreated: 1234 }; throw Object.assign(new Error('timeout'), { code: 'TIMEOUT' }); }
  } };
  const bridge = createSystemBridge({ config: { readTimeoutMs: 10, networkRollbackSeconds: 30 },
    desktopRepo: { getOperationRaw: () => raw },
    connectionManager: { getConnectionForOwner: () => conn },
    taskRegistry: {
      createTask: () => ({ operationId: 'op' }),
      updateTask: (_id, update) => { raw = { ...raw, ...update }; return update; },
      registerRuntimeHandler: (_id, handler) => { runtime = handler; }
    }
  });
  const action = { action: 'network.disconnect', params: { adapterId: 'a' } };
  assert.equal((await bridge.executeSystemAction('c', {}, action)).state, 'unknown');
  runtime.onDisconnect();
  await assert.rejects(bridge.executeSystemAction('c', {}, action), { code: 'RESOURCE_BUSY' });
});

test('checkpoint preparation persists verified target and service identity without secrets', async () => {
  let raw = { target_identity: 'target', state: 'running', metadata: null };
  let sent;
  const args = {
    helper: { sendRequest: async (action, params) => {
      sent = { action, params };
      return { checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/7', checkpointOwner: ':1.7', checkpointBootId: '11111111-1111-1111-1111-111111111111', checkpointCreated: 1234, checkpointExpiresAt: Date.now() + 20000 };
    } },
    taskRegistry: { updateTask: (_id, patch) => { raw = { ...raw, ...patch }; return {}; } },
    desktopRepo: { getOperationRaw: () => raw },
    op: { operationId: 'op', kind: 'network.connect' }, conn: { targetIdentity: 'target', state: 'connected' },
    adapterId: '/org/freedesktop/NetworkManager/Devices/1', timeoutSeconds: 30
  };
  const metadata = await prepareProtectedNetworkChange(args);
  assert.deepEqual(sent, { action: 'network.prepare', params: { adapterId: args.adapterId, rollbackSeconds: 30 } });
  assert.equal(metadata.checkpointOwner, ':1.7');
  assert.equal(metadata.checkpointCreated, 1234);
  assert.equal(metadata.checkpointBootId, '11111111-1111-1111-1111-111111111111');
  assert.equal(JSON.stringify(metadata).includes('password'), false);
  const validHelper = args.helper;
  args.helper = { sendRequest: async () => ({ checkpointPath: metadata.checkpointPath, checkpointOwner: metadata.checkpointOwner }) };
  await assert.rejects(prepareProtectedNetworkChange(args), { code: 'CHECKPOINT_UNAVAILABLE' });
  args.helper = validHelper;
  args.desktopRepo.getOperationRaw = () => ({ target_identity: 'other', metadata });
  await assert.rejects(prepareProtectedNetworkChange(args), { code: 'CHECKPOINT_PERSIST_FAILED' });
});

test('protected network apply is sent only after checkpoint persistence', async () => {
  const events = [];
  let applyParams;
  const conn = { state: 'connected', targetIdentity: 'target', helperBridge: {
    ensureStarted: async () => ({ capabilities: [{ id: 'network', details: { checkpointTransactionVersion: 1 } }] }),
    sendRequest: async (action, params) => {
      events.push(action);
      if (action === 'network.prepare') return { checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/7', checkpointOwner: ':1.7', checkpointBootId: '11111111-1111-1111-1111-111111111111', checkpointCreated: 1234 };
      if (action === 'network.apply') { applyParams = params; return { awaitingConfirmation: true }; }
      throw new Error('unexpected');
    }
  } };
  let raw = { target_identity: 'target', state: 'running', metadata: null };
  const repo = { findUnresolvedNetworkOperation: () => null, getOperationRaw: () => raw };
  const tasks = {
    createTask: () => ({ operationId: 'op' }),
    updateTask: (_id, patch) => { events.push('persist'); raw = { ...raw, ...patch }; return { ...patch }; },
    registerRuntimeHandler: () => {}
  };
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000, networkRollbackSeconds: 30 }, desktopRepo: repo,
    connectionManager: { getConnectionForOwner: () => conn }, taskRegistry: tasks });
  const result = await bridge.executeSystemAction('c', {}, { action: 'network.connect', params: { adapterId: 'a', networkId: 'n', password: 'secret', remember: true } });
  assert.equal(result.state, 'awaiting-user');
  assert.deepEqual(events.slice(0, 3), ['network.prepare', 'persist', 'network.apply']);
  assert.equal(raw.metadata.remember, true);
  assert.equal(applyParams.checkpointBootId, raw.metadata.checkpointBootId);
  assert.equal(applyParams.checkpointCreated, raw.metadata.checkpointCreated);
  assert.equal(JSON.stringify(raw.metadata).includes('secret'), false);
});

test('late network apply response cannot overwrite a disconnected task as awaiting confirmation', async () => {
  let raw = { target_identity: 'target', state: 'running' };
  const conn = { state: 'connected', targetIdentity: 'target', helperBridge: {
    ensureStarted: async () => ({ capabilities: [{ id: 'network', details: { checkpointTransactionVersion: 1 } }] }),
    sendRequest: async (action) => {
      if (action === 'network.prepare') return { checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/7', checkpointOwner: ':1.7', checkpointBootId: '11111111-1111-1111-1111-111111111111', checkpointCreated: 1234 };
      conn.state = 'offline';
      raw.state = 'unknown';
      return { awaitingConfirmation: true };
    }
  } };
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000, networkRollbackSeconds: 30 },
    desktopRepo: { getOperationRaw: () => raw }, connectionManager: { getConnectionForOwner: () => conn },
    taskRegistry: { createTask: () => ({ operationId: 'op' }),
      updateTask: (_id, patch) => { raw = { ...raw, ...patch }; return patch; }, registerRuntimeHandler: () => {} } });
  const result = await bridge.executeSystemAction('c', {}, { action: 'network.disconnect', params: { adapterId: 'a' } });
  assert.equal(result.state, 'unknown');
  assert.equal(result.errorCode, 'NETWORK_RESULT_UNKNOWN');
});

test('network rollback checks target identity and requires explicit remote confirmation', async () => {
  let result = {};
  let raw = { id: 'op', kind: 'network.disconnect', state: 'unknown', target_identity: 'original',
    metadata: { checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/7', checkpointOwner: ':1.7', checkpointBootId: '11111111-1111-1111-1111-111111111111', checkpointCreated: 1234 } };
  const conn = { targetIdentity: 'other', state: 'connected', helperBridge: {
    ensureStarted: async () => ({}), sendRequest: async () => result
  } };
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000 }, connectionManager: { getConnectionForOwner: () => conn },
    taskRegistry: { getTaskForOwner: () => raw, updateTask: (_id, patch) => { raw = { ...raw, ...patch }; return patch; } } });
  await assert.rejects(bridge.rollbackNetworkOperation('op', {}, { connectionId: 'c' }), { code: 'TARGET_MISMATCH' });
  conn.targetIdentity = 'original';
  await assert.rejects(bridge.rollbackNetworkOperation('op', {}, { connectionId: 'c' }), { code: 'CANCEL_UNCONFIRMED' });
  assert.equal(raw.state, 'unknown');
  result = { rolledBack: true };
  assert.equal((await bridge.rollbackNetworkOperation('op', {}, { connectionId: 'c' })).state, 'cancelled');
});

test('network confirmation and rollback cannot run concurrently', async () => {
  let finish;
  const wait = new Promise((resolve) => { finish = resolve; });
  const raw = { id: 'op', kind: 'network.connect', state: 'awaiting-user', target_identity: 'target',
    metadata: { checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/7', checkpointExpiresAt: Date.now() + 30000 } };
  const conn = { targetIdentity: 'target', state: 'connected', helperBridge: {
    ensureStarted: async () => ({}), sendRequest: async () => wait
  } };
  const bridge = createSystemBridge({ config: { readTimeoutMs: 1000 }, connectionManager: { getConnectionForOwner: () => conn },
    taskRegistry: { getTaskForOwner: () => raw, updateTask: (_id, patch) => patch } });
  const confirming = bridge.confirmNetworkOperation('op', {}, { connectionId: 'c' });
  await assert.rejects(bridge.rollbackNetworkOperation('op', {}, { connectionId: 'c' }), { code: 'RESOURCE_BUSY' });
  finish({ confirmed: true });
  assert.equal((await confirming).state, 'succeeded');
});

test('asynchronous pairing succeeds only after the final paired event', async () => {
  let stream;
  let challenge;
  let raw;
  let finishBeforeReply = false;
  const conn = { state: 'connected', targetIdentity: 'target', connectionId: 'c', desktopId: 'd', userId: 'u', siteSessionId: 's',
    client: { exec(_command, _opts, cb) {
      stream = new EventEmitter(); stream.stderr = new EventEmitter(); stream.end = () => {}; stream.close = () => {};
      stream.write = (line) => {
        const req = JSON.parse(line);
        const result = req.action === 'hello' ? { protocolVersion: 1, capabilities: [] }
          : req.action === 'bluetooth.pair' ? { awaitingChallenge: true } : { accepted: true };
        setImmediate(() => {
          if (req.action === 'challenge.respond' && finishBeforeReply) stream.emit('data', Buffer.from(JSON.stringify({ v: 1, event: 'pairing.finished', operationId: 'op', payload: { paired: true, deviceId: 'dev' } }) + '\n'));
          stream.emit('data', Buffer.from(JSON.stringify({ v: 1, id: req.id, ok: true, result }) + '\n'));
        });
      };
      setImmediate(() => cb(null, stream));
    } } };
  const tasks = {
    createTask: () => { raw = { id: 'op', kind: 'bluetooth.pair', state: 'running', connection_id: 'c', dto: { operationId: 'op', state: 'running' } }; return raw.dto; },
    updateTask: (_id, patch) => { raw = { ...raw, ...patch, dto: { ...raw.dto, ...patch } }; return raw.dto; },
    registerRuntimeHandler: () => {}, createChallenge: (value) => { challenge = value; }
  };
  const bridge = createSystemBridge({ config: { helperExecCommand: 'fixed', readTimeoutMs: 1000, pairTimeoutMs: 1000 },
    desktopRepo: { getOperationRaw: () => raw }, connectionManager: { getConnectionForOwner: () => conn }, taskRegistry: tasks });
  const started = await bridge.executeSystemAction('c', {}, { action: 'bluetooth.pair', params: { adapterId: 'a', deviceId: 'dev' } });
  assert.equal(started.state, 'running');
  const emit = (event, payload) => stream.emit('data', Buffer.from(JSON.stringify({ v: 1, event, operationId: 'op', payload }) + '\n'));
  emit('challenge', { challengeId: 'challenge', kind: 'confirm-passkey', deviceId: 'dev', displayValue: '123456' });
  assert.equal(raw.state, 'awaiting-user');
  await challenge.onRespond({ decision: 'accept' });
  assert.equal(raw.state, 'running');
  emit('challenge', { challengeId: 'second', kind: 'confirm-passkey', deviceId: 'dev', displayValue: '654321' });
  finishBeforeReply = true;
  await challenge.onRespond({ decision: 'accept' });
  assert.equal(raw.state, 'succeeded');
  emit('pairing.finished', { paired: false, errorCode: 'PAIRING_FAILED' });
  assert.equal(raw.state, 'succeeded');
  conn.helperBridge.close();
});

test('environment state falls back to unprivileged SSH exec when helper is not installed', async () => {
  const conn = {
    state: 'connected',
    host: '192.168.1.50',
    capabilities: new Map(),
    client: {
      exec(cmd, _opts, cb) {
        const stream = new EventEmitter();
        stream.stderr = new EventEmitter();
        stream.end = () => {};
        stream.close = () => {};
        if (cmd === 'fixed-helper') {
          setImmediate(() => {
            cb(null, stream);
            setImmediate(() => stream.emit('close', 127));
          });
          return;
        }
        setImmediate(() => {
          cb(null, stream);
          const payload = [
            '===HOST===\nubuntu-edge',
            '===KERNEL===\n6.8.0-51-generic',
            '===ARCH===\nx86_64',
            '===UID===\n1000',
            '===UPTIME===\n3600.42 7000.00',
            '===LOADAVG===\n0.35 0.20 0.15 1/250 1234',
            '===STAT1===\ncpu 100 0 100 800 0 0 0 0',
            '===STAT2===\ncpu 150 0 150 900 0 0 0 0',
            '===MEMINFO===\nMemTotal:        8000000 kB\nMemAvailable:    6000000 kB',
            '===OSRELEASE===\nID=ubuntu\nVERSION_ID="24.04"\nPRETTY_NAME="Ubuntu 24.04.1 LTS"',
            '===END===\n'
          ].join('\n');
          stream.emit('data', Buffer.from(payload, 'utf8'));
          stream.emit('close', 0);
        });
      }
    }
  };
  const bridge = createSystemBridge({
    config: { helperExecCommand: 'fixed-helper', readTimeoutMs: 1000 },
    connectionManager: {
      getConnectionForOwner: () => conn,
      updateCapability: (_c, id, cap) => conn.capabilities.set(id, cap)
    }
  });
  const env = await bridge.getSystemState('c', {}, 'overview');
  assert.equal(env.hostname, 'ubuntu-edge');
  assert.equal(env.kernel, '6.8.0-51-generic');
  assert.equal(env.arch, 'x86_64');
  assert.equal(env.os, 'ubuntu');
  assert.equal(env.versionId, '24.04');
  assert.equal(env.cpuPercent, 50);
  assert.equal(env.memory.usedPercent, 25);
  assert.deepEqual(env.loadAvg, [0.35, 0.2, 0.15]);
  assert.equal(env.uptimeSeconds, 3600);
});
