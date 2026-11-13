const test = require('node:test');
const assert = require('node:assert/strict');
const { createDesktopDatabase, initDesktopSchema } = require('../../desktop/db/sqlite');
const { createDesktopRepository } = require('../../desktop/db/desktopRepo');

test('profile trust migration preserves old profiles/trust, defaults true, constrains booleans and is idempotent', (t) => {
  const db = createDesktopDatabase(':memory:');
  t.after(() => db.close());
  // Reconstruct an actual 001 database, not a mock migration reader.
  db.exec(`ALTER TABLE connection_profiles DROP COLUMN remember_host_key;
    DELETE FROM schema_migrations WHERE version = '002_profile_remember_host_key';
    INSERT INTO connection_profiles VALUES ('old', 'owner', 'legacy', 'host', 22, 'u', 1, 2);
    INSERT INTO host_trust VALUES ('trust', 'owner', 'host', 22, 'ssh-ed25519', 'SHA256:old', 3);`);
  initDesktopSchema(db);
  initDesktopSchema(db);
  const repo = createDesktopRepository(db);
  assert.equal(repo.getProfile('owner', 'old').rememberHostKey, true);
  assert.equal(repo.listHostTrust('owner')[0].fingerprint, 'SHA256:old');
  assert.equal(db.prepare('SELECT count(*) AS n FROM schema_migrations').get().n, 2);
  assert.throws(() => db.prepare('UPDATE connection_profiles SET remember_host_key = 2').run(), /CHECK/);
  assert.throws(() => db.prepare('UPDATE connection_profiles SET remember_host_key = NULL').run(), /NOT NULL/);
  const values = { label: 'new', host: 'host', port: 22, username: 'u' };
  const created = repo.createProfile('owner', { ...values, rememberHostKey: false });
  assert.equal(created.rememberHostKey, false);
  assert.equal(repo.updateProfile('owner', created.id, values).rememberHostKey, false);
  assert.equal(repo.getProfile('other', created.id), null);
  assert.equal(repo.updateProfile('owner', created.id, { ...values, rememberHostKey: true }).rememberHostKey, true);
  repo.deleteProfile('owner', created.id);
  assert.equal(repo.listHostTrust('owner').length, 1);
});

for (const userId of ['account', 'guest:one']) test(`${userId}: false compares shared trust without creating/updating it, and reset respects identity scope`, (t) => {
  const db = createDesktopDatabase(':memory:');
  t.after(() => db.close());
  const repo = createDesktopRepository(db);
  const values = { userId, canonicalHost: 'host', port: 22, algorithm: 'ssh-ed25519', fingerprint: 'SHA256:one' };
  assert.equal(repo.saveTrustedHost({ ...values, rememberHostKey: false }).status, 'ephemeral');
  assert.equal(repo.listHostTrust(userId).length, 0);
  assert.equal(repo.saveTrustedHost(values).status, 'created');
  const original = repo.listHostTrust(userId)[0];
  assert.equal(repo.saveTrustedHost({ ...values, rememberHostKey: false }).status, 'matched');
  assert.deepEqual(repo.listHostTrust(userId), [original]);
  assert.equal(repo.saveTrustedHost({ ...values, fingerprint: 'SHA256:changed', rememberHostKey: false }).status, 'conflict');
  assert.equal(repo.saveTrustedHost({ ...values, algorithm: 'ssh-rsa', rememberHostKey: false }).status, 'conflict');
  assert.equal(repo.listHostTrust('other').length, 0);
  assert.equal(repo.deleteHostTrust('other', original.id), false);
  if (userId.startsWith('guest:')) {
    assert.equal(db.prepare('SELECT count(*) AS n FROM host_trust').get().n, 0);
    repo.clearGuestTrust(userId);
    assert.equal(repo.listHostTrust(userId).length, 0);
  } else {
    assert.equal(db.prepare('SELECT count(*) AS n FROM host_trust').get().n, 1);
  }
});
