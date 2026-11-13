const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DESKTOP_INIT_MIGRATION = '001_init_desktop_schema';
const PROFILE_TRUST_MIGRATION = '002_profile_remember_host_key';

function initDesktopSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const selectMigrationStmt = db.prepare(
    'SELECT version FROM schema_migrations WHERE version = ?'
  );
  const insertMigrationStmt = db.prepare(
    'INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)'
  );

  if (!selectMigrationStmt.get(DESKTOP_INIT_MIGRATION)) {
    const runInit = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS connection_profiles (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          label TEXT NOT NULL,
          host TEXT NOT NULL,
          port INTEGER NOT NULL CHECK(port >= 1 AND port <= 65535),
          username TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_connection_profiles_user_id
          ON connection_profiles(user_id);

        CREATE TABLE IF NOT EXISTS host_trust (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          canonical_host TEXT NOT NULL,
          port INTEGER NOT NULL CHECK(port >= 1 AND port <= 65535),
          key_algorithm TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          trusted_at INTEGER NOT NULL,
          UNIQUE(user_id, canonical_host, port, key_algorithm)
        );

        CREATE INDEX IF NOT EXISTS idx_host_trust_lookup
          ON host_trust(user_id, canonical_host, port);

        CREATE TABLE IF NOT EXISTS operations (
          id TEXT PRIMARY KEY,
          owner_user_id TEXT NOT NULL,
          site_session_id TEXT NOT NULL,
          desktop_id TEXT NOT NULL,
          connection_id TEXT NOT NULL,
          target_identity TEXT NOT NULL,
          kind TEXT NOT NULL,
          state TEXT NOT NULL,
          seq INTEGER NOT NULL DEFAULT 1,
          cancellable INTEGER NOT NULL DEFAULT 0,
          progress_json TEXT,
          result_json TEXT,
          error_code TEXT,
          error_message TEXT,
          cleanup_pending INTEGER NOT NULL DEFAULT 0,
          metadata_json TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_operations_owner
          ON operations(owner_user_id, desktop_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_operations_connection
          ON operations(connection_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS temporary_files (
          id TEXT PRIMARY KEY,
          operation_id TEXT NOT NULL,
          owner_user_id TEXT NOT NULL,
          target_identity TEXT NOT NULL,
          remote_temp_path TEXT NOT NULL,
          expected_owner TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          cleanup_state TEXT NOT NULL DEFAULT 'pending'
        );

        CREATE INDEX IF NOT EXISTS idx_temporary_files_target
          ON temporary_files(owner_user_id, target_identity, cleanup_state);

        CREATE TABLE IF NOT EXISTS idempotency_records (
          scope_key TEXT PRIMARY KEY,
          owner_user_id TEXT NOT NULL,
          site_session_id TEXT NOT NULL,
          desktop_id TEXT,
          method TEXT NOT NULL,
          route_key TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          payload_digest TEXT NOT NULL,
          http_status INTEGER NOT NULL,
          response_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_idempotency_expires
          ON idempotency_records(expires_at);
      `);

      insertMigrationStmt.run(DESKTOP_INIT_MIGRATION, new Date().toISOString());
    });

    runInit();
  }

  if (!selectMigrationStmt.get(PROFILE_TRUST_MIGRATION)) {
    db.transaction(() => {
      db.exec(`ALTER TABLE connection_profiles ADD COLUMN remember_host_key
        INTEGER NOT NULL DEFAULT 1 CHECK(remember_host_key IN (0,1))`);
      insertMigrationStmt.run(PROFILE_TRUST_MIGRATION, new Date().toISOString());
    })();
  }
}

function createDesktopDatabase(sqlitePath = ':memory:') {
  if (sqlitePath !== ':memory:') {
    const dir = path.dirname(path.resolve(sqlitePath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(sqlitePath);
  if (sqlitePath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  initDesktopSchema(db);
  return db;
}

module.exports = {
  createDesktopDatabase,
  initDesktopSchema
};
