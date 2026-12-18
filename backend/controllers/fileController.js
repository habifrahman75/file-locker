'use strict';

const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const { config } = require('../config/env');
const db = require('../services/db');
const storage = require('../services/storage');
const { cleanupStagedFiles } = require('../middleware/uploadMiddleware');
const {
  getExtension,
  resolveSafeMimeType,
  validateFileSignature,
} = require('../utils/fileValidation');
const {
  isValidUuid,
  isValidHexToken,
  sanitizeOriginalName,
  getFileStatus,
} = require('../utils/format');
const {
  generateToken,
  hashToken,
  verifyHashedToken,
  verifyPlainToken,
} = require('../utils/tokens');

function verifyOwnerToken(providedToken, file) {
  if (!isValidHexToken(providedToken)) return false;
  if (file.owner_token_hash) {
    return verifyHashedToken(providedToken, file.owner_token_hash);
  }
  if (file.owner_token) {
    return verifyPlainToken(providedToken, file.owner_token);
  }
  return false;
}

function sendDownloadError(req, res, status, fileId, code, message) {
  const acceptsHtml = String(req.headers.accept || '').includes('text/html');
  if (acceptsHtml && config.frontendUrl && isValidUuid(fileId)) {
    const redirectUrl = `${config.frontendUrl}/download-page/${encodeURIComponent(fileId)}?dlError=${encodeURIComponent(code)}`;
    return res.redirect(302, redirectUrl);
  }
  return res.status(status).json({ error: message, code });
}

// ─── POST /api/upload (and alias POST /upload) ────────────────────────────────

async function uploadFiles(req, res) {
  const uploadedRecords = [];

  try {
    const { password, expiry, maxDownloads } = req.body || {};

    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (password.length > 128) {
      return res.status(400).json({ error: 'Password must not exceed 128 characters.' });
    }

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'Please select at least one file.' });
    }

    // Strict expiry validation against allowed windows (24h, 3d, 7d, 30d)
    const expiryHours = expiry === undefined || expiry === '' ? 24 : Number(expiry);
    if (!Number.isInteger(expiryHours) || !config.expiryOptionsHours.includes(expiryHours)) {
      return res.status(400).json({
        error: `Invalid expiry option. Allowed values (hours): ${config.expiryOptionsHours.join(', ')}.`,
      });
    }

    // Strict download limit validation (0 = unlimited, or 1..1000)
    const maxDl = maxDownloads === undefined || maxDownloads === '' ? 0 : Number(maxDownloads);
    if (!Number.isInteger(maxDl) || maxDl < 0 || maxDl > 1000) {
      return res.status(400).json({
        error: 'Invalid download limit. Must be 0 (unlimited) or an integer between 1 and 1000.',
      });
    }

    // Magic-byte signature inspection on every staged file before persisting anything
    for (const f of req.files) {
      const check = validateFileSignature(f.path, f.originalname);
      if (!check.valid) {
        return res.status(400).json({
          error: `"${sanitizeOriginalName(f.originalname)}": ${check.reason}`,
          code: 'INVALID_FILE_CONTENT',
        });
      }
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + expiryHours * 3_600_000).toISOString();
    const responseFiles = [];

    for (const f of req.files) {
      const fileId = uuidv4();
      const rawOwnerToken = generateToken(32); // 256-bit random management token
      const ownerTokenHash = hashToken(rawOwnerToken);
      const originalName = sanitizeOriginalName(f.originalname);
      const ext = getExtension(originalName);
      const storedName = `${Date.now()}-${uuidv4()}${ext}`;
      const storageKey = `files/${storedName}`;
      const safeMime = resolveSafeMimeType(originalName, f.mimetype);

      // Stream file from temp staging directory into persistent object storage (or local dev dir)
      const stored = await storage.uploadFromFile({
        localFilePath: f.path,
        storageKey,
        contentType: safeMime,
        size: f.size,
      });
      uploadedRecords.push({ fileId, storageKey: stored.key, storageDriver: stored.driver, dbInserted: false });

      await db.insertFile({
        file_id: fileId,
        original_name: originalName,
        stored_name: storedName,
        storage_driver: stored.driver,
        storage_key: stored.key,
        file_size: f.size,
        mime_type: safeMime,
        password_hash: passwordHash,
        owner_token_hash: ownerTokenHash,
        created_at: createdAt,
        expires_at: expiresAt,
        download_count: 0,
        max_downloads: maxDl,
        status: 'active',
      });
      uploadedRecords[uploadedRecords.length - 1].dbInserted = true;

      const sharePath = `/download-page/${fileId}`;
      const managePath = `/manage/${fileId}?token=${rawOwnerToken}`;

      responseFiles.push({
        fileId,
        name: originalName,
        size: f.size,
        expiresAt,
        maxDownloads: maxDl,
        shareLink: sharePath,
        manageLink: managePath,
        shareUrl: config.frontendUrl ? `${config.frontendUrl}${sharePath}` : sharePath,
        manageUrl: config.frontendUrl ? `${config.frontendUrl}${managePath}` : managePath,
      });
    }

    return res.status(201).json({ success: true, files: responseFiles });
  } catch (err) {
    console.error('[Upload] Error:', err.message);

    // Best-effort rollback for any files already uploaded during this batch
    for (const item of uploadedRecords) {
      if (item.dbInserted) {
        try { await db.deleteFile(item.fileId); } catch (_) {}
      }
      try { await storage.deleteObject(item.storageKey, item.storageDriver); } catch (_) {}
    }

    return res.status(500).json({ error: 'Upload failed. Please try again.' });
  } finally {
    // Always remove temporary staged files (no-op if already moved in local mode)
    cleanupStagedFiles(req.files);
  }
}

// ─── GET /api/files/:id (Public metadata for download page) ───────────────────

async function getFilePublicInfo(req, res) {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({ error: 'Invalid file identifier.', code: 'INVALID_ID' });
    }

    const file = await db.getFileById(id);
    if (!file) {
      return res.status(404).json({
        error: 'This file does not exist or has been removed.',
        code: 'NOT_FOUND',
      });
    }

    const now = new Date();
    const expiresAt = new Date(file.expires_at);
    if (expiresAt < now) {
      return res.status(410).json({
        error: 'This file has expired and is no longer available for download.',
        code: 'EXPIRED',
      });
    }

    if (file.max_downloads > 0 && file.download_count >= file.max_downloads) {
      return res.status(410).json({
        error: 'This file has reached its maximum number of downloads.',
        code: 'LIMIT_REACHED',
      });
    }

    const hoursLeft = Math.max(0, Math.floor((expiresAt - now) / 3_600_000));
    const downloadsLeft = file.max_downloads > 0
      ? Math.max(0, file.max_downloads - file.download_count)
      : null;

    return res.json({
      fileId: file.file_id,
      originalName: file.original_name,
      fileSize: file.file_size,
      expiresAt: file.expires_at,
      hoursLeft,
      downloadsLeft,
      maxDownloads: file.max_downloads,
    });
  } catch (err) {
    console.error('[FileInfo] Error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

// ─── POST /api/verify/:id ─────────────────────────────────────────────────────

async function verifyPassword(req, res) {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({ error: 'Invalid file identifier.', code: 'INVALID_ID' });
    }

    const file = await db.getFileById(id);
    if (!file) {
      return res.status(404).json({ error: 'File not found.', code: 'NOT_FOUND' });
    }

    if (new Date(file.expires_at) < new Date()) {
      return res.status(410).json({ error: 'This file has expired.', code: 'EXPIRED' });
    }
    if (file.max_downloads > 0 && file.download_count >= file.max_downloads) {
      return res.status(410).json({
        error: 'This file has reached its download limit.',
        code: 'LIMIT_REACHED',
      });
    }

    const { password } = req.body || {};
    if (typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Password is required.' });
    }
    if (password.length > 128) {
      return res.status(403).json({ error: 'Incorrect password. Please try again.' });
    }

    const ok = await bcrypt.compare(password, file.password_hash);
    if (!ok) {
      return res.status(403).json({ error: 'Incorrect password. Please try again.' });
    }

    // Persist hashed one-time token so single-use works across restarts & multiple instances
    const rawToken = generateToken(24);
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + config.downloadTokenTtlSeconds * 1000).toISOString();
    await db.createDownloadToken(tokenHash, file.file_id, expiresAt);

    return res.json({
      success: true,
      downloadToken: rawToken,
      downloadPath: `/dl/${file.file_id}/${rawToken}`,
      expiresInSeconds: config.downloadTokenTtlSeconds,
    });
  } catch (err) {
    console.error('[Verify] Error:', err.message);
    return res.status(500).json({ error: 'Verification failed. Please try again.' });
  }
}

// ─── GET /dl/:id/:token (and alias GET /api/dl/:id/:token) ───────────────────

async function downloadFile(req, res) {
  const { id, token } = req.params;

  try {
    if (!isValidUuid(id) || !isValidHexToken(token)) {
      return sendDownloadError(
        req, res, 403, id, 'INVALID_TOKEN',
        'This download link is invalid or has expired. Please go back and verify your password again.'
      );
    }

    const tokenHash = hashToken(token);
    const consumed = await db.consumeDownloadToken(tokenHash, id);
    if (!consumed) {
      return sendDownloadError(
        req, res, 403, id, 'INVALID_TOKEN',
        'This download link is invalid or has expired. Please go back and verify your password again.'
      );
    }

    const existing = await db.getFileById(id);
    if (!existing) {
      return sendDownloadError(req, res, 404, id, 'NOT_FOUND', 'File not found.');
    }

    if (new Date(existing.expires_at) < new Date()) {
      return sendDownloadError(req, res, 410, id, 'EXPIRED', 'This file has expired.');
    }

    // Atomically enforce max_downloads & increment BEFORE serving bytes (prevents race condition)
    const claimed = await db.claimDownload(id);
    if (!claimed) {
      return sendDownloadError(
        req, res, 410, id, 'LIMIT_REACHED',
        'This file has reached its download limit or expired.'
      );
    }

    let dl;
    try {
      dl = await storage.getDownload(claimed);
    } catch (storageErr) {
      if (storageErr.code === 'STORAGE_NOT_FOUND') {
        return sendDownloadError(
          req, res, 404, id, 'FILE_MISSING',
          'The file could not be found in storage.'
        );
      }
      throw storageErr;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (dl.mode === 'redirect') {
      return res.redirect(302, dl.url);
    }

    res.setHeader('Content-Type', dl.contentType);
    res.setHeader('Content-Disposition', dl.contentDisposition);
    if (dl.contentLength) {
      res.setHeader('Content-Length', String(dl.contentLength));
    }

    dl.stream.on('error', (streamErr) => {
      console.error('[Download] Stream error:', streamErr.message);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Download stream failed.' });
      } else {
        res.destroy(streamErr);
      }
    });

    req.on('close', () => {
      if (dl.stream && typeof dl.stream.destroy === 'function' && !res.writableEnded) {
        dl.stream.destroy();
      }
    });

    return dl.stream.pipe(res);
  } catch (err) {
    console.error('[Download] Error:', err.message);
    return sendDownloadError(
      req, res, 500, id, 'DOWNLOAD_FAILED',
      'Download failed. Please try again.'
    );
  }
}

// ─── POST /api/manage/:id (Token sent in POST body, never backend query logs) ──

async function getManageInfo(req, res) {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({ error: 'Invalid file identifier.', code: 'INVALID_ID' });
    }

    const token = req.body && req.body.token;
    if (!isValidHexToken(token)) {
      return res.status(403).json({
        error: 'Invalid management token. Only the uploader can access this page.',
        code: 'ACCESS_DENIED',
      });
    }

    const file = await db.getFileById(id);
    if (!file) {
      return res.status(404).json({
        error: 'This management link is invalid or the file has been deleted.',
        code: 'NOT_FOUND',
      });
    }

    if (!verifyOwnerToken(token, file)) {
      return res.status(403).json({
        error: 'Invalid management token. Only the uploader can access this page.',
        code: 'ACCESS_DENIED',
      });
    }

    const status = getFileStatus(file);
    const sharePath = `/download-page/${file.file_id}`;
    const managePath = `/manage/${file.file_id}?token=${token}`;

    return res.json({
      fileId: file.file_id,
      originalName: file.original_name,
      fileSize: file.file_size,
      createdAt: file.created_at,
      expiresAt: file.expires_at,
      downloadCount: file.download_count,
      maxDownloads: file.max_downloads,
      status,
      shareLink: sharePath,
      manageLink: managePath,
      shareUrl: config.frontendUrl ? `${config.frontendUrl}${sharePath}` : sharePath,
      manageUrl: config.frontendUrl ? `${config.frontendUrl}${managePath}` : managePath,
    });
  } catch (err) {
    console.error('[Manage] Error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

// ─── POST /api/delete/:id ─────────────────────────────────────────────────────

async function deleteFile(req, res) {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({ error: 'Invalid file identifier.', code: 'INVALID_ID' });
    }

    const token = req.body && req.body.token;
    if (!isValidHexToken(token)) {
      return res.status(403).json({ error: 'Invalid management token.', code: 'ACCESS_DENIED' });
    }

    const file = await db.getFileById(id);
    if (!file) {
      return res.status(404).json({ error: 'File not found.', code: 'NOT_FOUND' });
    }

    if (!verifyOwnerToken(token, file)) {
      return res.status(403).json({ error: 'Invalid management token.', code: 'ACCESS_DENIED' });
    }

    const storageKey = file.storage_key || file.stored_name;
    const storageDriver = file.storage_driver || config.storage.driver;

    // Delete physical object FIRST so transient storage failures don't orphan objects
    if (storageKey) {
      await storage.deleteObject(storageKey, storageDriver);
    }

    await db.deleteFile(file.file_id);
    return res.json({ success: true });
  } catch (err) {
    console.error('[Delete] Error:', err.message);
    return res.status(500).json({ error: 'Delete failed. Please try again.' });
  }
}

module.exports = {
  uploadFiles,
  getFilePublicInfo,
  verifyPassword,
  downloadFile,
  getManageInfo,
  deleteFile,
};
