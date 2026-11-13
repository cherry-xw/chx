const test = require('node:test');
const assert = require('node:assert/strict');
const { createTaskRegistry } = require('../../desktop/tasks/taskRegistry');

test('pairing challenges require the original session, validate input and accept only once', async (t) => {
  let answer;
  const registry = createTaskRegistry({ desktopRepo: { getOperationRaw: () => ({ dto: { state: 'running' } }) } });
  t.after(() => registry.shutdown());
  const challenge = registry.createChallenge({ operationId: 'op', ownerUserId: 'u', siteSessionId: 's', desktopId: 'd',
    connectionId: 'c', kind: 'request-passkey', deviceId: 'dev', onRespond: (value) => { answer = value; } });
  const request = { operationId: 'op', challengeId: challenge.challengeId, ownerUserId: 'u', siteSessionId: 's', desktopId: 'd', decision: 'accept' };
  await assert.rejects(registry.respondToChallenge({ ...request, siteSessionId: 'other', value: '123456' }), { code: 'RESOURCE_NOT_FOUND' });
  await assert.rejects(registry.respondToChallenge({ ...request, value: '1234567' }), { code: 'INVALID_INPUT' });
  await registry.respondToChallenge({ ...request, value: '001234' });
  assert.deepEqual(answer, { decision: 'accept', value: '001234' });
  await assert.rejects(registry.respondToChallenge({ ...request, value: '001234' }), { code: 'RESOURCE_NOT_FOUND' });
});
