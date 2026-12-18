'use strict';

const crypto = require('crypto');

function generateToken(byteLength = 32) {
  return crypto.randomBytes(byteLength).toString('hex');
}

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

/**
 * Constant-time comparison between a raw token and a stored SHA-256 hex digest.
 */
function verifyHashedToken(rawToken, storedHash) {
  if (typeof rawToken !== 'string' || typeof storedHash !== 'string') return false;
  if (!rawToken || !storedHash) return false;
  const candidate = Buffer.from(hashToken(rawToken), 'hex');
  let expected;
  try {
    expected = Buffer.from(storedHash, 'hex');
  } catch (_) {
    return false;
  }
  if (candidate.length !== expected.length || candidate.length === 0) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

/**
 * Constant-time comparison for legacy plaintext owner_token rows (migrated SQLite DBs).
 */
function verifyPlainToken(rawToken, storedToken) {
  if (typeof rawToken !== 'string' || typeof storedToken !== 'string') return false;
  if (!rawToken || !storedToken) return false;
  const a = Buffer.from(hashToken(rawToken), 'hex');
  const b = Buffer.from(hashToken(storedToken), 'hex');
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  generateToken,
  hashToken,
  verifyHashedToken,
  verifyPlainToken,
};
