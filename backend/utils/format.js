'use strict';

const path = require('path');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX_TOKEN_REGEX = /^[0-9a-f]{32,128}$/i;

function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function isValidHexToken(value) {
  return typeof value === 'string' && HEX_TOKEN_REGEX.test(value);
}

/**
 * Strip path traversal segments, control characters, and cap length for display/metadata.
 */
function sanitizeOriginalName(name = '') {
  const base = path.basename(String(name).replace(/\\/g, '/'));
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'download';
  return cleaned.length > 255 ? cleaned.slice(0, 255) : cleaned;
}

/**
 * Build a safe RFC 5987 Content-Disposition attachment header preventing CRLF/quote injection.
 */
function buildContentDisposition(filename) {
  const safe = sanitizeOriginalName(filename);
  const asciiFallback = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_');
  const encoded = encodeURIComponent(safe)
    .replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function getFileStatus(file) {
  if (new Date(file.expires_at) < new Date()) {
    return { key: 'expired', label: 'Expired', cls: 'status-expired' };
  }
  if (file.max_downloads > 0 && file.download_count >= file.max_downloads) {
    return { key: 'limit_reached', label: 'Limit Reached', cls: 'status-limit' };
  }
  return { key: 'active', label: 'Active', cls: 'status-active' };
}

module.exports = {
  isValidUuid,
  isValidHexToken,
  sanitizeOriginalName,
  buildContentDisposition,
  getFileStatus,
};
