'use strict';

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { config } = require('../config/env');
const { buildContentDisposition } = require('../utils/format');

// Note: local uploadDir is created lazily inside uploadFromFile() only when STORAGE_DRIVER=local is actively used.

// ─── S3 / Cloudflare R2 Client ────────────────────────────────────────────────

let s3Client = null;

function getS3Client() {
  if (s3Client) return s3Client;
  const r2 = config.storage.r2;
  const endpoint = r2.endpoint || `https://${r2.accountId}.r2.cloudflarestorage.com`;
  s3Client = new S3Client({
    region: r2.region || 'auto',
    endpoint,
    forcePathStyle: r2.forcePathStyle,
    credentials: {
      accessKeyId: r2.accessKeyId,
      secretAccessKey: r2.secretAccessKey,
    },
  });
  return s3Client;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function assertSafeKey(storageKey) {
  if (!storageKey || typeof storageKey !== 'string') {
    throw new Error('Invalid storage key.');
  }
  const normalized = storageKey.replace(/\\/g, '/');
  if (normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\0')) {
    throw new Error('Unsafe storage key rejected.');
  }
  return normalized;
}

function encodeStoragePath(key) {
  return assertSafeKey(key)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function resolveLocalPath(storageKey) {
  const safeKey = assertSafeKey(storageKey);
  const baseDir = path.resolve(config.storage.uploadDir);
  const resolved = path.resolve(baseDir, safeKey);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Path traversal attempt blocked.');
  }
  return resolved;
}

// ─── Upload ───────────────────────────────────────────────────────────────────

/**
 * Streams a staged local file into the configured storage backend.
 * Returns { driver, key }.
 */
async function uploadFromFile({ localFilePath, storageKey, contentType, size }) {
  const safeKey = assertSafeKey(storageKey);
  const driver = config.storage.driver;

  if (driver === 'r2') {
    const client = getS3Client();
    const stream = fs.createReadStream(localFilePath);
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: config.storage.r2.bucketName,
          Key: safeKey,
          Body: stream,
          ContentType: contentType || 'application/octet-stream',
          ContentLength: size,
        })
      );
    } finally {
      stream.destroy();
    }
    return { driver: 'r2', key: safeKey };
  }

  if (driver === 'supabase') {
    const sb = config.storage.supabase;
    const url = `${sb.url}/storage/v1/object/${encodeURIComponent(sb.bucket)}/${encodeStoragePath(safeKey)}`;
    const nodeStream = fs.createReadStream(localFilePath);
    const webStream = Readable.toWeb(nodeStream);

    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sb.serviceRoleKey}`,
          apikey: sb.serviceRoleKey,
          'Content-Type': contentType || 'application/octet-stream',
          'Content-Length': String(size),
          'x-upsert': 'false',
        },
        body: webStream,
        duplex: 'half',
      });

      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(`Supabase Storage upload failed (${resp.status}): ${text.slice(0, 200)}`);
      }
    } finally {
      nodeStream.destroy();
    }
    return { driver: 'supabase', key: safeKey };
  }

  if (driver === 'local') {
    const dest = resolveLocalPath(safeKey);
    const destDir = path.dirname(dest);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    try {
      fs.renameSync(localFilePath, dest);
    } catch (err) {
      if (err.code === 'EXDEV') {
        fs.copyFileSync(localFilePath, dest);
        try { fs.unlinkSync(localFilePath); } catch (_) {}
      } else {
        throw err;
      }
    }
    return { driver: 'local', key: safeKey };
  }

  throw new Error(`Unsupported storage driver: ${driver}`);
}

// ─── Download ─────────────────────────────────────────────────────────────────

/**
 * Prepares a download response for the given file record.
 * Returns either:
 *   { mode: 'redirect', url }
 *   { mode: 'stream', stream, contentLength, contentType, contentDisposition }
 */
async function getDownload(file) {
  const driver = file.storage_driver || config.storage.driver;
  const safeKey = assertSafeKey(file.storage_key || file.stored_name);
  const contentDisposition = buildContentDisposition(file.original_name);
  const contentType = file.mime_type || 'application/octet-stream';

  if (driver === 'r2') {
    const client = getS3Client();
    const bucket = config.storage.r2.bucketName;

    if (config.storage.downloadMode === 'proxy') {
      const resp = await client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: safeKey,
          ResponseContentDisposition: contentDisposition,
        })
      );
      return {
        mode: 'stream',
        stream: resp.Body,
        contentLength: resp.ContentLength || file.file_size,
        contentType: resp.ContentType || contentType,
        contentDisposition,
      };
    }

    const signedUrl = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: bucket,
        Key: safeKey,
        ResponseContentDisposition: contentDisposition,
        ResponseContentType: contentType,
      }),
      { expiresIn: config.storage.r2.signedUrlTtlSeconds }
    );
    return { mode: 'redirect', url: signedUrl };
  }

  if (driver === 'supabase') {
    const sb = config.storage.supabase;
    const encodedBucket = encodeURIComponent(sb.bucket);
    const encodedKey = encodeStoragePath(safeKey);

    if (config.storage.downloadMode === 'proxy') {
      const url = `${sb.url}/storage/v1/object/authenticated/${encodedBucket}/${encodedKey}`;
      const resp = await fetch(url, {
        headers: {
          Authorization: `Bearer ${sb.serviceRoleKey}`,
          apikey: sb.serviceRoleKey,
        },
      });
      if (resp.status === 404) {
        const err = new Error('File missing in storage.');
        err.code = 'STORAGE_NOT_FOUND';
        throw err;
      }
      if (!resp.ok || !resp.body) {
        throw new Error(`Supabase Storage download failed (${resp.status}).`);
      }
      return {
        mode: 'stream',
        stream: Readable.fromWeb(resp.body),
        contentLength: Number(resp.headers.get('content-length')) || file.file_size,
        contentType,
        contentDisposition,
      };
    }

    const signEndpoint = `${sb.url}/storage/v1/object/sign/${encodedBucket}/${encodedKey}`;
    const resp = await fetch(signEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sb.serviceRoleKey}`,
        apikey: sb.serviceRoleKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ expiresIn: sb.signedUrlTtlSeconds }),
    });

    if (resp.status === 404) {
      const err = new Error('File missing in storage.');
      err.code = 'STORAGE_NOT_FOUND';
      throw err;
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`Supabase Storage signing failed (${resp.status}): ${text.slice(0, 200)}`);
    }

    const data = await resp.json();
    if (!data || !data.signedURL) {
      throw new Error('Supabase Storage did not return a signed URL.');
    }
    const baseSigned = data.signedURL.startsWith('http')
      ? data.signedURL
      : `${sb.url}/storage/v1${data.signedURL}`;
    const sep = baseSigned.includes('?') ? '&' : '?';
    const downloadUrl = `${baseSigned}${sep}download=${encodeURIComponent(file.original_name)}`;
    return { mode: 'redirect', url: downloadUrl };
  }

  if (driver === 'local') {
    const filePath = resolveLocalPath(safeKey);
    if (!fs.existsSync(filePath)) {
      const err = new Error('File missing on local storage.');
      err.code = 'STORAGE_NOT_FOUND';
      throw err;
    }
    const stat = fs.statSync(filePath);
    return {
      mode: 'stream',
      stream: fs.createReadStream(filePath),
      contentLength: stat.size,
      contentType,
      contentDisposition,
    };
  }

  throw new Error(`Unsupported storage driver: ${driver}`);
}

// ─── Delete ───────────────────────────────────────────────────────────────────

async function deleteObject(storageKey, storageDriver) {
  const driver = storageDriver || config.storage.driver;
  const safeKey = assertSafeKey(storageKey);

  if (driver === 'r2') {
    const client = getS3Client();
    await client.send(
      new DeleteObjectCommand({
        Bucket: config.storage.r2.bucketName,
        Key: safeKey,
      })
    );
    return;
  }

  if (driver === 'supabase') {
    const sb = config.storage.supabase;
    const url = `${sb.url}/storage/v1/object/${encodeURIComponent(sb.bucket)}`;
    const resp = await fetch(url, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${sb.serviceRoleKey}`,
        apikey: sb.serviceRoleKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prefixes: [safeKey] }),
    });
    if (!resp.ok && resp.status !== 404) {
      const text = await resp.text().catch(() => '');
      throw new Error(`Supabase Storage delete failed (${resp.status}): ${text.slice(0, 200)}`);
    }
    return;
  }

  if (driver === 'local') {
    const filePath = resolveLocalPath(safeKey);
    try {
      fs.unlinkSync(filePath);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    return;
  }

  throw new Error(`Unsupported storage driver: ${driver}`);
}

// ─── Health Check ─────────────────────────────────────────────────────────────

async function checkStorageHealth({ deep = false } = {}) {
  const driver = config.storage.driver;
  if (!deep) {
    return {
      driver,
      persistent: driver !== 'local',
      downloadMode: driver === 'local' ? 'stream' : config.storage.downloadMode,
      status: 'configured',
    };
  }

  if (driver === 'r2') {
    await getS3Client().send(new HeadBucketCommand({ Bucket: config.storage.r2.bucketName }));
    return { driver, persistent: true, status: 'ok' };
  }

  if (driver === 'supabase') {
    const sb = config.storage.supabase;
    const resp = await fetch(`${sb.url}/storage/v1/bucket/${encodeURIComponent(sb.bucket)}`, {
      headers: {
        Authorization: `Bearer ${sb.serviceRoleKey}`,
        apikey: sb.serviceRoleKey,
      },
    });
    if (!resp.ok) throw new Error(`Supabase bucket check returned ${resp.status}`);
    return { driver, persistent: true, status: 'ok' };
  }

  if (!fs.existsSync(config.storage.uploadDir)) {
    fs.mkdirSync(config.storage.uploadDir, { recursive: true });
  }
  return { driver: 'local', persistent: false, status: 'ok' };
}

module.exports = {
  uploadFromFile,
  getDownload,
  deleteObject,
  checkStorageHealth,
  assertSafeKey,
};
