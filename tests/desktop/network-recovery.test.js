const test = require('node:test');
const assert = require('node:assert/strict');
const { createDesktopDatabase } = require('../../desktop/db/sqlite');
const { createDesktopRepository } = require('../../desktop/db/desktopRepo');

test('network mutation remains unknown and blocks the target after service restart', (t) => {
  const db = createDesktopDatabase(':memory:');
  t.after(() => db.close());
  const repo = createDesktopRepository(db, { taskRetentionMs: 1 });
  const item = repo.createOperation({ ownerUserId: 'u', siteSessionId: 's', desktopId: 'd',
    connectionId: 'c', targetIdentity: 'target', kind: 'network.disconnect', state: 'running' });
  const restarted = createDesktopRepository(db, { taskRetentionMs: 1 });
  assert.equal(restarted.getOperationRaw(item.id).state, 'unknown');
  assert.equal(restarted.findUnresolvedNetworkOperation('target').id, item.id);
  db.prepare('UPDATE operations SET updated_at = 0 WHERE id = ?').run(item.id);
  restarted.listOperations({ ownerUserId: 'u', desktopId: 'd' });
  assert.equal(restarted.findUnresolvedNetworkOperation('target').id, item.id);
  restarted.updateOperation(item.id, { state: 'cancelled' });
  assert.equal(restarted.findUnresolvedNetworkOperation('target'), null);
});
