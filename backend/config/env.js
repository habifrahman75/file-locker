'use strict';

require('dotenv').config();

const os = require('os');
const path = require('path');

const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';

function parsePositiveInt(val, fallback) {
  const n = parseInt(val, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseBool(val, fallback = false) {
  if (val === undefined || val === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(val).trim().toLowerCase());
}

function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/+$/, '');
}

function parseTrustProxy(val) {
  if (val === undefined || val === '') return IS_PRODUCTION ? 1 : false;
  if (val === 'true') return true;
  if (val === 'false') return false;
  const n = parseInt(val, 10);
  return Number.isFinite(n) && n >= 0 ? n : val;
}

const PORT = parsePositiveInt(process.env.PORT, 3000);
const MAX_FILE_SIZE_MB = parsePositiveInt(process.env.MAX_FILE_SIZE_MB, 100);
const MAX_FILES_PER_UPLOAD = Math.min(parsePositiveInt(process.env.MAX_FILES_PER_UPLOAD, 10), 25);
const DOWNLOAD_TOKEN_TTL_SECONDS = parsePositiveInt(process.env.DOWNLOAD_TOKEN_TTL_SECONDS, 60);
const CLEANUP_INTERVAL_MINUTES = parsePositiveInt(process.env.CLEANUP_INTERVAL_MINUTES, 30);

const FRONTEND_URL = normalizeOrigin(
  process.env.FRONTEND_URL || (IS_PRODUCTION ? '' : 'http://localhost:5500')
);

const DEFAULT_DEV_ORIGINS = [
  'http://localhost:5500',
  'http://127.0.0.1:5500',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
];

const configuredOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(normalizeOrigin)
  .filter(Boolean);

const CORS_ORIGINS = Array.from(
  new Set([
    ...configuredOrigins,
    ...(FRONTEND_URL ? [FRONTEND_URL] : []),
    ...(!IS_PRODUCTION && configuredOrigins.length === 0 ? DEFAULT_DEV_ORIGINS : []),
  ])
);

const DB_CLIENT = String(
  process.env.DB_CLIENT || (process.env.DATABASE_URL ? 'postgres' : 'sqlite')
).trim().toLowerCase();

const STORAGE_DRIVER = String(
  process.env.STORAGE_DRIVER ||
  (process.env.R2_BUCKET_NAME || process.env.R2_ACCOUNT_ID ? 'r2' :
    process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY ? 'supabase' : 'local')
).trim().toLowerCase();

const DOWNLOAD_MODE = String(process.env.DOWNLOAD_MODE || 'redirect').trim().toLowerCase();
const ALLOW_EPHEMERAL_FALLBACK = parseBool(process.env.ALLOW_EPHEMERAL_FALLBACK, false);

const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'));
const TEMP_UPLOAD_DIR = path.resolve(
  process.env.TEMP_UPLOAD_DIR || path.join(os.tmpdir(), 'file-locker-staging')
);
const DB_PATH = path.resolve(
  process.env.DB_PATH || path.join(__dirname, '..', 'data', 'filelocker.db')
);

const config = {
  nodeEnv: NODE_ENV,
  isProduction: IS_PRODUCTION,
  port: PORT,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),

  frontendUrl: FRONTEND_URL,
  corsOrigins: CORS_ORIGINS,

  maxFileSizeMb: MAX_FILE_SIZE_MB,
  maxFileSizeBytes: MAX_FILE_SIZE_MB * 1024 * 1024,
  maxFilesPerUpload: MAX_FILES_PER_UPLOAD,
  downloadTokenTtlSeconds: DOWNLOAD_TOKEN_TTL_SECONDS,
  cleanupIntervalMs: CLEANUP_INTERVAL_MINUTES * 60 * 1000,
  cleanupIntervalMinutes: CLEANUP_INTERVAL_MINUTES,

  allowEphemeralFallback: ALLOW_EPHEMERAL_FALLBACK,

  db: {
    client: DB_CLIENT,
    url: process.env.DATABASE_URL || '',
    ssl: parseBool(process.env.DB_SSL, IS_PRODUCTION),
    sslRejectUnauthorized: parseBool(process.env.DB_SSL_REJECT_UNAUTHORIZED, true),
    sqlitePath: DB_PATH,
  },

  storage: {
    driver: STORAGE_DRIVER,
    downloadMode: DOWNLOAD_MODE === 'proxy' ? 'proxy' : 'redirect',
    uploadDir: UPLOAD_DIR,
    tempUploadDir: TEMP_UPLOAD_DIR,
    r2: {
      accountId: process.env.R2_ACCOUNT_ID || '',
      accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
      bucketName: process.env.R2_BUCKET_NAME || '',
      endpoint: process.env.S3_ENDPOINT || '',
      region: process.env.S3_REGION || 'auto',
      forcePathStyle: parseBool(process.env.S3_FORCE_PATH_STYLE, false),
      signedUrlTtlSeconds: parsePositiveInt(process.env.R2_SIGNED_URL_TTL_SECONDS, 60),
    },
    supabase: {
      url: normalizeOrigin(process.env.SUPABASE_URL || ''),
      serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
      bucket: process.env.SUPABASE_STORAGE_BUCKET || 'file-locker-uploads',
      signedUrlTtlSeconds: parsePositiveInt(process.env.SUPABASE_SIGNED_URL_TTL_SECONDS, 60),
    },
  },

  expiryOptionsHours: [24, 72, 168, 720],
  downloadLimitOptions: [0, 1, 5, 10],
};

function validateProductionConfig() {
  const errors = [];

  if (!['postgres', 'sqlite'].includes(config.db.client)) {
    errors.push(`Unsupported DB_CLIENT="${config.db.client}". Expected "postgres" or "sqlite".`);
  }
  if (!['r2', 'supabase', 'local'].includes(config.storage.driver)) {
    errors.push(`Unsupported STORAGE_DRIVER="${config.storage.driver}". Expected "r2", "supabase", or "local".`);
  }

  if (config.db.client === 'postgres' && !config.db.url) {
    errors.push('DATABASE_URL is required when DB_CLIENT=postgres.');
  }

  if (config.storage.driver === 'r2') {
    const r2 = config.storage.r2;
    if (!r2.bucketName) errors.push('R2_BUCKET_NAME is required when STORAGE_DRIVER=r2.');
    if (!r2.accessKeyId) errors.push('R2_ACCESS_KEY_ID is required when STORAGE_DRIVER=r2.');
    if (!r2.secretAccessKey) errors.push('R2_SECRET_ACCESS_KEY is required when STORAGE_DRIVER=r2.');
    if (!r2.endpoint && !r2.accountId) {
      errors.push('Either R2_ACCOUNT_ID or S3_ENDPOINT is required when STORAGE_DRIVER=r2.');
    }
  }

  if (config.storage.driver === 'supabase') {
    const sb = config.storage.supabase;
    if (!sb.url) errors.push('SUPABASE_URL is required when STORAGE_DRIVER=supabase.');
    if (!sb.serviceRoleKey) errors.push('SUPABASE_SERVICE_ROLE_KEY is required when STORAGE_DRIVER=supabase.');
    if (!sb.bucket) errors.push('SUPABASE_STORAGE_BUCKET is required when STORAGE_DRIVER=supabase.');
  }

  if (config.isProduction && !config.allowEphemeralFallback) {
    if (config.db.client === 'sqlite') {
      errors.push(
        'Refusing to start in production with ephemeral SQLite (DB_CLIENT=sqlite). ' +
        'Configure DATABASE_URL with PostgreSQL (Neon/Supabase/Render Postgres), ' +
        'or set ALLOW_EPHEMERAL_FALLBACK=true only for non-persistent testing.'
      );
    }
    if (config.storage.driver === 'local') {
      errors.push(
        'Refusing to start in production with ephemeral local disk storage (STORAGE_DRIVER=local). ' +
        'Configure Cloudflare R2 (STORAGE_DRIVER=r2) or Supabase Storage (STORAGE_DRIVER=supabase), ' +
        'or set ALLOW_EPHEMERAL_FALLBACK=true only for non-persistent testing.'
      );
    }
  }

  if (config.isProduction && config.corsOrigins.length === 0) {
    console.warn(
      '[Config] WARNING: CORS_ORIGINS and FRONTEND_URL are empty in production. ' +
      'Browser requests from Vercel will be blocked by CORS.'
    );
  }

  if (errors.length > 0) {
    const err = new Error('Invalid configuration:\n  - ' + errors.join('\n  - '));
    err.code = 'INVALID_CONFIG';
    throw err;
  }
}

module.exports = { config, validateProductionConfig };
