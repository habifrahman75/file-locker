'use strict';

/**
 * Unified async database service.
 *
 * Production: PostgreSQL via `pg` (Neon, Supabase Postgres, or Render Postgres).
 * Local dev:  SQLite via `sql.js` (pure JS, persisted atomically to disk).
 */

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const initSqlJs = require('sql.js');
const { config } = require('../config/env');
const { hashToken } = require('../utils/tokens');

let backend = null;

// ─── PostgreSQL Adapter ───────────────────────────────────────────────────────

function createPostgresAdapter() {
  const pool = new Pool({
    connectionString: config.db.url,
    ssl: config.db.ssl
      ? { rejectUnauthorized: config.db.sslRejectUnauthorized }
      : false,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  async function init() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS files (
        id               BIGSERIAL PRIMARY KEY,
        file_id          TEXT      UNIQUE NOT NULL,
        original_name    TEXT      NOT NULL,
        stored_name      TEXT      NOT NULL,
        storage_driver   TEXT      NOT NULL DEFAULT 'r2',
        storage_key      TEXT      NOT NULL,
        file_size        BIGINT    NOT NULL DEFAULT 0,
        mime_type        TEXT      NOT NULL DEFAULT '',
        password_hash    TEXT      NOT NULL,
        owner_token_hash TEXT      NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL,
        expires_at       TIMESTAMPTZ NOT NULL,
        download_count   INTEGER   NOT NULL DEFAULT 0,
        max_downloads    INTEGER   NOT NULL DEFAULT 0,
        status           TEXT      NOT NULL DEFAULT 'active'
      )
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_files_expires_at ON files (expires_at)
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_files_status ON files (status)
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS download_tokens (
        token_hash TEXT        PRIMARY KEY,
        file_id    TEXT        NOT NULL REFERENCES files (file_id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL
      )
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_download_tokens_expires_at ON download_tokens (expires_at)
    `);
  }

  function normalizeRow(row) {
    if (!row) return null;
    return {
      ...row,
      file_size: Number(row.file_size),
      download_count: Number(row.download_count),
      max_downloads: Number(row.max_downloads),
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      expires_at: row.expires_at instanceof Date ? row.expires_at.toISOString() : row.expires_at,
    };
  }

  return {
    client: 'postgres',
    persistent: true,
    init,

    async ping() {
      await pool.query('SELECT 1');
    },

    async insertFile(data) {
      await pool.query(
        `INSERT INTO files
          (file_id, original_name, stored_name, storage_driver, storage_key,
           file_size, mime_type, password_hash, owner_token_hash,
           created_at, expires_at, download_count, max_downloads, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          data.file_id,
          data.original_name,
          data.stored_name,
          data.storage_driver,
          data.storage_key,
          data.file_size,
          data.mime_type,
          data.password_hash,
          data.owner_token_hash,
          data.created_at,
          data.expires_at,
          data.download_count,
          data.max_downloads,
          data.status,
        ]
      );
    },

    async getFileById(fileId) {
      const res = await pool.query('SELECT * FROM files WHERE file_id = $1', [fileId]);
      return normalizeRow(res.rows[0]);
    },

    async createDownloadToken(tokenHash, fileId, expiresAt) {
      await pool.query(
        'INSERT INTO download_tokens (token_hash, file_id, expires_at) VALUES ($1, $2, $3)',
        [tokenHash, fileId, expiresAt]
      );
    },

    async consumeDownloadToken(tokenHash, fileId) {
      const res = await pool.query(
        `DELETE FROM download_tokens
         WHERE token_hash = $1 AND file_id = $2 AND expires_at > $3
         RETURNING token_hash`,
        [tokenHash, fileId, new Date().toISOString()]
      );
      return res.rowCount > 0;
    },

    async deleteExpiredTokens() {
      const res = await pool.query(
        'DELETE FROM download_tokens WHERE expires_at <= $1',
        [new Date().toISOString()]
      );
      return res.rowCount || 0;
    },

    async claimDownload(fileId) {
      const now = new Date().toISOString();
      const res = await pool.query(
        `UPDATE files
         SET download_count = download_count + 1,
             status = CASE
               WHEN max_downloads > 0 AND download_count + 1 >= max_downloads THEN 'limit_reached'
               ELSE status
             END
         WHERE file_id = $1
           AND expires_at > $2
           AND (max_downloads = 0 OR download_count < max_downloads)
         RETURNING *`,
        [fileId, now]
      );
      return normalizeRow(res.rows[0]);
    },

    async updateStatus(fileId, status) {
      await pool.query('UPDATE files SET status = $1 WHERE file_id = $2', [status, fileId]);
    },

    async deleteFile(fileId) {
      await pool.query('DELETE FROM files WHERE file_id = $1', [fileId]);
    },

    async getExpiredFiles() {
      const res = await pool.query(
        `SELECT * FROM files
         WHERE expires_at < $1 AND status NOT IN ('deleted', 'cleaned')`,
        [new Date().toISOString()]
      );
      return res.rows.map(normalizeRow);
    },

    async getLimitReachedFiles() {
      const res = await pool.query(
        `SELECT * FROM files
         WHERE max_downloads > 0 AND download_count >= max_downloads AND status = 'active'`
      );
      return res.rows.map(normalizeRow);
    },

    async close() {
      await pool.end();
    },
  };
}

// ─── SQLite (sql.js) Adapter — Local Development Fallback ─────────────────────

function createSqliteAdapter() {
  const dbPath = config.db.sqlitePath;
  const dbDir = path.dirname(dbPath);
  let _db = null;

  function save() {
    if (!_db) return;
    const buf = Buffer.from(_db.export());
    const tmpPath = `${dbPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, dbPath);
  }

  function query(sql, params = []) {
    const stmt = _db.prepare(sql);
    try {
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  function queryOne(sql, params = []) {
    return query(sql, params)[0] || null;
  }

  function run(sql, params = []) {
    _db.run(sql, params);
    const changes = _db.getRowsModified();
    save();
    return changes;
  }

  function migrateLegacyColumns() {
    const cols = query('PRAGMA table_info(files)').map((c) => c.name);
    if (!cols.includes('storage_driver')) {
      _db.run("ALTER TABLE files ADD COLUMN storage_driver TEXT NOT NULL DEFAULT 'local'");
    }
    if (!cols.includes('storage_key')) {
      _db.run("ALTER TABLE files ADD COLUMN storage_key TEXT NOT NULL DEFAULT ''");
      if (cols.includes('stored_name')) {
        _db.run("UPDATE files SET storage_key = stored_name WHERE storage_key = ''");
      }
    }
    if (!cols.includes('owner_token_hash')) {
      _db.run("ALTER TABLE files ADD COLUMN owner_token_hash TEXT NOT NULL DEFAULT ''");
    }
    if (cols.includes('owner_token')) {
      const rows = query(
        "SELECT file_id, owner_token FROM files WHERE owner_token_hash = '' AND owner_token IS NOT NULL AND owner_token != ''"
      );
      for (const r of rows) {
        _db.run('UPDATE files SET owner_token_hash = ? WHERE file_id = ?', [
          hashToken(r.owner_token),
          r.file_id,
        ]);
      }
    }
  }

  async function init() {
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }
    const SQL = await initSqlJs();
    if (fs.existsSync(dbPath)) {
      _db = new SQL.Database(fs.readFileSync(dbPath));
    } else {
      _db = new SQL.Database();
    }

    _db.run('PRAGMA foreign_keys = ON');

    _db.run(`
      CREATE TABLE IF NOT EXISTS files (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id          TEXT    UNIQUE NOT NULL,
        original_name    TEXT    NOT NULL,
        stored_name      TEXT    NOT NULL,
        storage_driver   TEXT    NOT NULL DEFAULT 'local',
        storage_key      TEXT    NOT NULL DEFAULT '',
        file_path        TEXT    NOT NULL DEFAULT '',
        file_size        INTEGER NOT NULL DEFAULT 0,
        mime_type        TEXT    NOT NULL DEFAULT '',
        password_hash    TEXT    NOT NULL,
        owner_token_hash TEXT    NOT NULL DEFAULT '',
        created_at       TEXT    NOT NULL,
        expires_at       TEXT    NOT NULL,
        download_count   INTEGER NOT NULL DEFAULT 0,
        max_downloads    INTEGER NOT NULL DEFAULT 0,
        status           TEXT    NOT NULL DEFAULT 'active'
      )
    `);

    migrateLegacyColumns();

    _db.run(`
      CREATE TABLE IF NOT EXISTS download_tokens (
        token_hash TEXT PRIMARY KEY,
        file_id    TEXT NOT NULL REFERENCES files (file_id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL
      )
    `);

    _db.run('CREATE INDEX IF NOT EXISTS idx_files_expires_at ON files (expires_at)');
    _db.run('CREATE INDEX IF NOT EXISTS idx_download_tokens_expires_at ON download_tokens (expires_at)');

    save();
  }

  return {
    client: 'sqlite',
    persistent: false,
    init,

    async ping() {
      queryOne('SELECT 1 AS ok');
    },

    async insertFile(data) {
      run(
        `INSERT INTO files
          (file_id, original_name, stored_name, storage_driver, storage_key, file_path,
           file_size, mime_type, password_hash, owner_token_hash,
           created_at, expires_at, download_count, max_downloads, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          data.file_id,
          data.original_name,
          data.stored_name,
          data.storage_driver,
          data.storage_key,
          data.storage_key,
          data.file_size,
          data.mime_type,
          data.password_hash,
          data.owner_token_hash,
          data.created_at,
          data.expires_at,
          data.download_count,
          data.max_downloads,
          data.status,
        ]
      );
    },

    async getFileById(fileId) {
      return queryOne('SELECT * FROM files WHERE file_id = ?', [fileId]);
    },

    async createDownloadToken(tokenHash, fileId, expiresAt) {
      run(
        'INSERT INTO download_tokens (token_hash, file_id, expires_at) VALUES (?, ?, ?)',
        [tokenHash, fileId, expiresAt]
      );
    },

    async consumeDownloadToken(tokenHash, fileId) {
      const now = new Date().toISOString();
      const row = queryOne(
        'SELECT token_hash FROM download_tokens WHERE token_hash = ? AND file_id = ? AND expires_at > ?',
        [tokenHash, fileId, now]
      );
      if (!row) return false;
      const changes = run(
        'DELETE FROM download_tokens WHERE token_hash = ? AND file_id = ?',
        [tokenHash, fileId]
      );
      return changes > 0;
    },

    async deleteExpiredTokens() {
      return run('DELETE FROM download_tokens WHERE expires_at <= ?', [new Date().toISOString()]);
    },

    async claimDownload(fileId) {
      const now = new Date().toISOString();
      const changes = run(
        `UPDATE files
         SET download_count = download_count + 1,
             status = CASE
               WHEN max_downloads > 0 AND download_count + 1 >= max_downloads THEN 'limit_reached'
               ELSE status
             END
         WHERE file_id = ?
           AND expires_at > ?
           AND (max_downloads = 0 OR download_count < max_downloads)`,
        [fileId, now]
      );
      if (changes === 0) return null;
      return queryOne('SELECT * FROM files WHERE file_id = ?', [fileId]);
    },

    async updateStatus(fileId, status) {
      run('UPDATE files SET status = ? WHERE file_id = ?', [status, fileId]);
    },

    async deleteFile(fileId) {
      run('DELETE FROM download_tokens WHERE file_id = ?', [fileId]);
      run('DELETE FROM files WHERE file_id = ?', [fileId]);
    },

    async getExpiredFiles() {
      return query(
        `SELECT * FROM files
         WHERE expires_at < ? AND status NOT IN ('deleted', 'cleaned')`,
        [new Date().toISOString()]
      );
    },

    async getLimitReachedFiles() {
      return query(
        `SELECT * FROM files
         WHERE max_downloads > 0 AND download_count >= max_downloads AND status = 'active'`
      );
    },

    async close() {
      if (_db) {
        save();
        _db.close();
        _db = null;
      }
    },
  };
}

// ─── Public Module Interface ──────────────────────────────────────────────────

async function initDb() {
  if (backend) return backend;
  backend = config.db.client === 'postgres'
    ? createPostgresAdapter()
    : createSqliteAdapter();
  await backend.init();
  return backend;
}

function getDb() {
  if (!backend) {
    throw new Error('Database has not been initialized. Call initDb() first.');
  }
  return backend;
}

module.exports = {
  initDb,
  get client() { return backend ? backend.client : config.db.client; },
  get persistent() { return backend ? backend.persistent : config.db.client === 'postgres'; },
  ping: () => getDb().ping(),
  insertFile: (data) => getDb().insertFile(data),
  getFileById: (fileId) => getDb().getFileById(fileId),
  createDownloadToken: (tokenHash, fileId, expiresAt) => getDb().createDownloadToken(tokenHash, fileId, expiresAt),
  consumeDownloadToken: (tokenHash, fileId) => getDb().consumeDownloadToken(tokenHash, fileId),
  deleteExpiredTokens: () => getDb().deleteExpiredTokens(),
  claimDownload: (fileId) => getDb().claimDownload(fileId),
  updateStatus: (fileId, status) => getDb().updateStatus(fileId, status),
  deleteFile: (fileId) => getDb().deleteFile(fileId),
  getExpiredFiles: () => getDb().getExpiredFiles(),
  getLimitReachedFiles: () => getDb().getLimitReachedFiles(),
  close: () => (backend ? backend.close() : Promise.resolve()),
};
