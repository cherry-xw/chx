const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const INITIAL_MIGRATION_VERSION = '001_init_multi_user_auth';
const INVITE_AND_SETTINGS_MIGRATION_VERSION = '002_invite_codes_and_settings';
const AUTH_SESSIONS_MIGRATION_VERSION = '003_auth_sessions_for_desktop';
const CHAT_MIGRATION_VERSION = '004_site_chat_history';
const CHAT_REQUEST_MIGRATION_VERSION = '005_site_chat_request_resolution';
const CHAT_THINKING_MIGRATION_VERSION = '006_site_chat_thinking';
const CHAT_METADATA_MIGRATION_VERSION = '007_site_chat_metadata';
const SHARED_CHAT_MIGRATION_VERSION = '008_shared_chat_links';
const IOT_MIGRATION_VERSION = '009_iot_relays';
const BINDING_VERSION = '010_iot_factory_binding';
const TRANSFER_VERSION = '011_transfer_messages';

function initSchema(db) {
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

  if (!selectMigrationStmt.get(INITIAL_MIGRATION_VERSION)) {
    const runInitMigration = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          username TEXT UNIQUE,
          name TEXT NOT NULL,
          email TEXT,
          password_hash TEXT,
          auth_provider TEXT NOT NULL DEFAULT 'local',
          state INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS oidc_identities (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          issuer TEXT NOT NULL,
          subject TEXT NOT NULL,
          email TEXT,
          name TEXT,
          last_login_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(issuer, subject),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_oidc_identities_user_id ON oidc_identities(user_id);

        CREATE TABLE IF NOT EXISTS refresh_tokens (
          jti TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          revoked_at INTEGER,
          replaced_by_jti TEXT,
          created_at INTEGER NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id);

        CREATE TABLE IF NOT EXISTS oidc_transactions (
          state TEXT PRIMARY KEY,
          nonce TEXT NOT NULL,
          code_verifier TEXT NOT NULL,
          return_to TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS oidc_exchange_codes (
          code TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          return_to TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          consumed_at INTEGER,
          created_at INTEGER NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
      `);

      insertMigrationStmt.run(INITIAL_MIGRATION_VERSION, new Date().toISOString());
    });

    runInitMigration();
  }

  if (!selectMigrationStmt.get(INVITE_AND_SETTINGS_MIGRATION_VERSION)) {
    const runSecondMigration = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS invite_codes (
          code TEXT PRIMARY KEY,
          created_by TEXT NOT NULL,
          note TEXT,
          used_by TEXT,
          used_by_username TEXT,
          expires_at INTEGER NOT NULL,
          consumed_at INTEGER,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS oidc_pending_registrations (
          token TEXT PRIMARY KEY,
          issuer TEXT NOT NULL,
          subject TEXT NOT NULL,
          name TEXT NOT NULL,
          preferred_username TEXT,
          email TEXT,
          return_to TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS system_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      insertMigrationStmt.run(INVITE_AND_SETTINGS_MIGRATION_VERSION, new Date().toISOString());
    });

    runSecondMigration();
  }

  if (!selectMigrationStmt.get(AUTH_SESSIONS_MIGRATION_VERSION)) {
    const runThirdMigration = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS auth_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          revoked_at INTEGER,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id ON auth_sessions(user_id);
      `);

      const columns = db.prepare('PRAGMA table_info(refresh_tokens)').all();
      const hasSessionId = columns.some(col => col.name === 'session_id');
      if (!hasSessionId) {
        db.exec(`
          ALTER TABLE refresh_tokens
          ADD COLUMN session_id TEXT REFERENCES auth_sessions(id) ON DELETE CASCADE;
        `);
      }

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_refresh_tokens_session_id ON refresh_tokens(session_id);
      `);

      insertMigrationStmt.run(AUTH_SESSIONS_MIGRATION_VERSION, new Date().toISOString());
    });

    runThirdMigration();
  }

  if (!selectMigrationStmt.get(CHAT_MIGRATION_VERSION)) {
    const migrateChat = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS chat_conversations (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_conversations_user_updated
          ON chat_conversations(user_id, updated_at DESC, id DESC);

        CREATE TABLE IF NOT EXISTS chat_turns (
          seq INTEGER PRIMARY KEY,
          id TEXT NOT NULL UNIQUE,
          conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
          parent_id TEXT,
          question TEXT NOT NULL,
          UNIQUE (conversation_id, id),
          FOREIGN KEY (conversation_id, parent_id) REFERENCES chat_turns(conversation_id, id)
        );
        CREATE INDEX IF NOT EXISTS idx_chat_turns_conversation_seq ON chat_turns(conversation_id, seq);

        CREATE TABLE IF NOT EXISTS chat_attempts (
          seq INTEGER PRIMARY KEY,
          id TEXT NOT NULL UNIQUE,
          conversation_id TEXT NOT NULL,
          turn_id TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          model_id TEXT NOT NULL,
          model_label TEXT NOT NULL,
          thinking_id TEXT,
          search INTEGER NOT NULL CHECK (search IN (0, 1)),
          capability_version TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('running', 'completed', 'failed', 'stopped', 'interrupted')),
          version INTEGER NOT NULL DEFAULT 0,
          answer TEXT NOT NULL DEFAULT '',
          public_steps TEXT NOT NULL DEFAULT '[]',
          FOREIGN KEY (conversation_id, turn_id) REFERENCES chat_turns(conversation_id, id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_chat_attempts_turn_seq ON chat_attempts(turn_id, seq DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_attempts_one_running
          ON chat_attempts(conversation_id) WHERE state = 'running';

        CREATE TABLE IF NOT EXISTS chat_requests (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          attempt_id TEXT REFERENCES chat_attempts(id) ON DELETE SET NULL,
          PRIMARY KEY (user_id, request_id)
        );
        CREATE INDEX IF NOT EXISTS idx_chat_requests_attempt ON chat_requests(attempt_id);
      `);
      insertMigrationStmt.run(CHAT_MIGRATION_VERSION, new Date().toISOString());
    });
    migrateChat.immediate();
  }

  if (!selectMigrationStmt.get(CHAT_REQUEST_MIGRATION_VERSION)) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE chat_attempts ADD COLUMN error_code TEXT;
        ALTER TABLE chat_attempts ADD COLUMN omitted_turns INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE chat_request_outcomes (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          status INTEGER NOT NULL,
          code TEXT NOT NULL,
          PRIMARY KEY (user_id, request_id)
        );
      `);
      insertMigrationStmt.run(CHAT_REQUEST_MIGRATION_VERSION, new Date().toISOString());
    }).immediate();
  }

  if (!selectMigrationStmt.get(CHAT_THINKING_MIGRATION_VERSION)) {
    db.transaction(() => {
      db.exec("ALTER TABLE chat_attempts ADD COLUMN thinking TEXT NOT NULL DEFAULT ''");
      insertMigrationStmt.run(CHAT_THINKING_MIGRATION_VERSION, new Date().toISOString());
    }).immediate();
  }

  if (!selectMigrationStmt.get(CHAT_METADATA_MIGRATION_VERSION)) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE chat_turns ADD COLUMN sent_at INTEGER;
        ALTER TABLE chat_attempts ADD COLUMN context_estimate TEXT;
      `);
      insertMigrationStmt.run(CHAT_METADATA_MIGRATION_VERSION, new Date().toISOString());
    }).immediate();
  }

  if (!selectMigrationStmt.get(SHARED_CHAT_MIGRATION_VERSION)) {
    db.transaction(() => {
      db.exec(`CREATE TABLE site_chat_links (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL UNIQUE
      );
      CREATE INDEX idx_site_chat_links_user ON site_chat_links(user_id);`);
      insertMigrationStmt.run(SHARED_CHAT_MIGRATION_VERSION, new Date().toISOString());
    }).immediate();
  }

  if (!selectMigrationStmt.get(IOT_MIGRATION_VERSION)) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE auth_sessions ADD COLUMN iot_revoked INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE iot_devices (
          id TEXT PRIMARY KEY,
          owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          password_hash BLOB NOT NULL,
          firmware TEXT,
          state TEXT,
          reported_at INTEGER
        );
        CREATE INDEX idx_iot_owner ON iot_devices(owner);
        CREATE TABLE iot_commands (
          device_id TEXT NOT NULL REFERENCES iot_devices(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          command TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending','success','failed','unknown')),
          error TEXT,
          PRIMARY KEY (device_id, request_id)
        );
        CREATE INDEX idx_iot_commands ON iot_commands(device_id, created_at DESC);
        CREATE UNIQUE INDEX idx_iot_pending ON iot_commands(device_id) WHERE status = 'pending';
      `);
      insertMigrationStmt.run(IOT_MIGRATION_VERSION, new Date().toISOString());
    }).immediate();
  }
  if (!selectMigrationStmt.get(BINDING_VERSION)) {
    db.transaction(() => {
      if (selectMigrationStmt.get(BINDING_VERSION)) return;
      db.exec(`
        CREATE TABLE devices_v10 (
          id TEXT PRIMARY KEY, owner TEXT REFERENCES users(id) ON DELETE RESTRICT,
          name TEXT, password_hash BLOB NOT NULL, firmware TEXT, state TEXT, reported_at INTEGER,
          model TEXT NOT NULL DEFAULT 'ESP-01S', credential_version INTEGER NOT NULL DEFAULT 1,
          auth_version INTEGER NOT NULL DEFAULT 1, tested INTEGER NOT NULL DEFAULT 0,
          uncertain INTEGER NOT NULL DEFAULT 0,
          production_status TEXT NOT NULL DEFAULT 'pending' CHECK(production_status IN ('pending','ready','disabled'))
        );
        INSERT INTO devices_v10(id,owner,name,password_hash,firmware,state,reported_at,production_status,uncertain)
          SELECT d.*, 'ready', EXISTS(SELECT 1 FROM iot_commands c WHERE c.device_id=d.id
            AND c.status IN ('pending','unknown') AND json_extract(c.command,'$.action')='set') FROM iot_devices d;
        CREATE TABLE commands_v10 (
          device_id TEXT NOT NULL REFERENCES devices_v10(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL, command TEXT NOT NULL, created_at INTEGER NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('pending','success','failed','unknown')), error TEXT,
          auth_version INTEGER NOT NULL DEFAULT 1, actor TEXT, PRIMARY KEY(device_id,request_id)
        );
        INSERT INTO commands_v10 SELECT c.*,1,d.owner FROM iot_commands c JOIN devices_v10 d ON d.id=c.device_id;
        DROP TABLE iot_commands;
        DROP TABLE iot_devices;
        ALTER TABLE devices_v10 RENAME TO iot_devices;
        ALTER TABLE commands_v10 RENAME TO iot_commands;
        CREATE INDEX idx_iot_owner ON iot_devices(owner);
        CREATE INDEX idx_iot_commands ON iot_commands(device_id,auth_version,created_at DESC);
        CREATE UNIQUE INDEX idx_iot_pending ON iot_commands(device_id) WHERE status='pending';
        CREATE TABLE iot_bind_codes (
          device_id TEXT NOT NULL REFERENCES iot_devices(id) ON DELETE CASCADE,
          digest BLOB PRIMARY KEY, auth_version INTEGER NOT NULL, issued_at INTEGER NOT NULL,
          expires_at INTEGER, used_at INTEGER, revoked_at INTEGER
        );
        CREATE UNIQUE INDEX idx_iot_code ON iot_bind_codes(device_id) WHERE used_at IS NULL AND revoked_at IS NULL;
      `);
      insertMigrationStmt.run(BINDING_VERSION, new Date().toISOString());
    }).immediate();
  }
  if (!selectMigrationStmt.get(TRANSFER_VERSION)) {
    db.transaction(() => {
      db.exec(`CREATE TABLE transfer_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        request_key TEXT NOT NULL, name TEXT NOT NULL, text TEXT, filename TEXT, created INTEGER NOT NULL,
        CHECK ((text IS NULL) != (filename IS NULL)),
        UNIQUE(owner, request_key)
      );
      CREATE INDEX transfer_history ON transfer_messages(owner,id);
      CREATE INDEX transfer_expiry ON transfer_messages(created);`);
      insertMigrationStmt.run(TRANSFER_VERSION, new Date().toISOString());
    }).immediate();
  }
}

function createDatabase(sqlitePath = ':memory:') {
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

  initSchema(db);
  return db;
}

module.exports = {
  createDatabase,
  initSchema
};
