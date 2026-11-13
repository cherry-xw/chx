const test = require('node:test');
const assert = require('node:assert/strict');
const { createConnectionManager } = require('../../desktop/ssh/connectionManager');
const { createDesktopApp } = require('../../desktop/app');

function manager(maxDesktopsPerSession = null) {
  return createConnectionManager({
    config: { sshTargetMode: 'allowlist', maxDesktopsPerUser: 4, wsDeadMs: 60000 },
    desktopRepo: {},
    taskRegistry: {},
    maxDesktopsPerSession
  });
}

function createDesktop(instance, userId, siteSessionId) {
  return instance.createDesktop({ userId, siteSessionId, clientInstanceId: 'client', accessExpiresAt: Date.now() + 60000 });
}

test('optional session limit isolates owner and session and releases on close', () => {
  const instance = manager(1);
  try {
    const first = createDesktop(instance, 'user-a', 'session-a');
    assert.throws(() => createDesktop(instance, 'user-a', 'session-a'), { code: 'LOCAL_DESKTOP_LIMIT', status: 429 });
    createDesktop(instance, 'user-a', 'session-b');
    createDesktop(instance, 'user-b', 'session-a');
    instance.closeDesktop(first.desktopId);
    assert.equal(createDesktop(instance, 'user-a', 'session-a').state, 'open');
  } finally {
    instance.shutdown();
  }
});

test('default preserves per-user cloud limit and rejects invalid session limits', () => {
  const instance = manager();
  try {
    for (let i = 0; i < 4; i += 1) createDesktop(instance, 'user-a', 'session-a');
    assert.throws(() => createDesktop(instance, 'user-a', 'session-a'), { code: 'LIMIT_EXCEEDED', status: 429 });
  } finally {
    instance.shutdown();
  }
  for (const value of [0, -1, 1.5, '1', NaN]) {
    assert.throws(() => manager(value), TypeError);
  }
});

test('local host refuses a missing or short idempotency secret before allocating resources', () => {
  for (const idempotencySecret of [undefined, '', 'short']) {
    assert.throws(() => createDesktopApp({ resolvedConfig: {}, hostPolicy: { kind: 'local' }, idempotencySecret }), /idempotency secret/);
  }
  assert.throws(() => createDesktopApp({
    resolvedConfig: {},
    hostPolicy: { kind: 'local' },
    idempotencySecret: 'a'.repeat(32)
  }), /complete source, route, target, session and identity policies/);
});

test('injected public target policy must expose both checks and requires public mode', () => {
  const base = { config: { sshTargetMode: 'public' }, desktopRepo: {}, taskRegistry: {} };
  assert.throws(() => createConnectionManager({ ...base, targetPolicy: { resolve() {} } }), /targetPolicy/);
  const policy = { resolve() {}, assertAllowed() {} };
  assert.throws(() => createConnectionManager({ ...base, config: { sshTargetMode: 'allowlist' }, targetPolicy: policy }), /public target mode/);
  const instance = createConnectionManager({ ...base, targetPolicy: policy });
  instance.shutdown();
});
