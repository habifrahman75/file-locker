'use strict';

/**
 * Optional one-time metadata migration script: SQLite (sql.js) -> PostgreSQL.
 *
 * Usage:
 *   DB_CLIENT=postgres DATABASE_URL=postgresql://... node scripts/migrate-sqlite-to-pg.js /path/to/filelocker.db
 *
 * Note: This migrates metadata rows only. Physical files stored locally must be
 * uploaded separately to your Cloudflare R2 / Supabase Storage bucket under the
 * matching `storage_key` (default: `files/<stored_name>`).
 */

const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const { Pool } = require('pg');
require('dotenv').config();
const { hashToken } = require('../utils/tokens');

async function main() {
  const sqlitePath = process.argv[2] || path.resolve(process.env.DB_PATH || './data/filelocker.db');
  const pgUrl = process.env.DATABASE_URL;

  if (!pgUrl) {
    console.error('Error: DATABASE_URL environment variable is required.');
    process.exit(1);
  }
  if (!fs.existsSync(sqlitePath)) {
    console.error(`Error: SQLite file not found at ${sqlitePath}`);
    process.exit(1);
  }

  const SQL = await initSqlJs();
  const sqlite = new SQL.Database(fs.readFileSync(sqlitePath));
  const result = sqlite.exec('SELECT * FROM files');
  sqlite.close();

  if (!result.length || !result[0].values.length) {
    console.log('No rows found in SQLite files table. Nothing to migrate.');
    return;
  }

  const { columns, values } = result[0];
  const rows = values.map((vals) => {
    const obj = {};
    columns.forEach((col, i) => { obj[col] = vals[i]; });
    return obj;
  });

  const targetDriver = process.env.MIGRATE_STORAGE_DRIVER || process.env.STORAGE_DRIVER || 'r2';
  const keyPrefix = process.env.MIGRATE_KEY_PREFIX || 'files/';
  const ssl = String(process.env.DB_SSL || 'true').toLowerCase() !== 'false';

  const pool = new Pool({
    connectionString: pgUrl,
    ssl: ssl ? { rejectUnauthorized: String(process.env.DB_SSL_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false' } : false,
  });

  try {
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

    let migrated = 0;
    let skipped = 0;

    for (const r of rows) {
      const ownerTokenHash = r.owner_token_hash || (r.owner_token ? hashToken(r.owner_token) : '');
      const storageKey = r.storage_key || `${keyPrefix}${r.stored_name}`;

      const res = await pool.query(
        `INSERT INTO files
          (file_id, original_name, stored_name, storage_driver, storage_key,
           file_size, mime_type, password_hash, owner_token_hash,
           created_at, expires_at, download_count, max_downloads, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (file_id) DO NOTHING`,
        [
          r.file_id,
          r.original_name,
          r.stored_name,
          targetDriver,
          storageKey,
          Number(r.file_size) || 0,
          r.mime_type || '',
          r.password_hash,
          ownerTokenHash,
          new Date(r.created_at).toISOString(),
          new Date(r.expires_at).toISOString(),
          Number(r.download_count) || 0,
          Number(r.max_downloads) || 0,
          r.status || 'active',
        ]
      );

      if (res.rowCount > 0) migrated++;
      else skipped++;
    }

    console.log(`Migration complete: ${migrated} inserted, ${skipped} skipped (already existed).`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
