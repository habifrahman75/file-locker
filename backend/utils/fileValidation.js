'use strict';

const fs = require('fs');
const path = require('path');

const ALLOWED_EXTENSIONS = new Set([
  '.pdf', '.txt', '.doc', '.docx',
  '.xls', '.xlsx', '.ppt', '.pptx',
  '.jpg', '.jpeg', '.png', '.zip',
]);

const FRIENDLY_TYPES = 'PDF, TXT, DOC, DOCX, XLS, XLSX, PPT, PPTX, JPG, PNG, ZIP';

const BLOCKED_MIME_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-elf',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-php',
  'text/x-php',
  'image/svg+xml',
]);

const SAFE_MIME_MAP = {
  '.pdf':  'application/pdf',
  '.txt':  'text/plain; charset=utf-8',
  '.doc':  'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls':  'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt':  'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png':  'image/png',
  '.zip':  'application/zip',
};

function getExtension(filename = '') {
  return path.extname(String(filename)).toLowerCase();
}

function isAllowedExtension(filename) {
  return ALLOWED_EXTENSIONS.has(getExtension(filename));
}

function isBlockedMime(mimetype = '') {
  const normalized = String(mimetype).split(';')[0].trim().toLowerCase();
  return BLOCKED_MIME_TYPES.has(normalized);
}

/**
 * Resolve a safe MIME type from extension rather than blindly trusting client headers.
 */
function resolveSafeMimeType(filename, reportedMime = '') {
  const ext = getExtension(filename);
  if (SAFE_MIME_MAP[ext]) return SAFE_MIME_MAP[ext];
  const clean = String(reportedMime || '').split(';')[0].trim().toLowerCase();
  if (clean && !BLOCKED_MIME_TYPES.has(clean)) return clean;
  return 'application/octet-stream';
}

function startsWithBytes(buf, bytes) {
  if (buf.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buf[i] !== bytes[i]) return false;
  }
  return true;
}

function isZipMagic(buf) {
  return (
    startsWithBytes(buf, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(buf, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(buf, [0x50, 0x4b, 0x07, 0x08])
  );
}

function isExecutableMagic(buf) {
  return (
    startsWithBytes(buf, [0x4d, 0x5a]) ||                   // Windows PE/MZ
    startsWithBytes(buf, [0x7f, 0x45, 0x4c, 0x46]) ||       // Linux ELF
    startsWithBytes(buf, [0xfe, 0xed, 0xfa, 0xce]) ||       // Mach-O 32-bit
    startsWithBytes(buf, [0xfe, 0xed, 0xfa, 0xcf]) ||       // Mach-O 64-bit
    startsWithBytes(buf, [0xcf, 0xfa, 0xed, 0xfe]) ||       // Mach-O 64-bit LE
    startsWithBytes(buf, [0xce, 0xfa, 0xed, 0xfe]) ||       // Mach-O 32-bit LE
    startsWithBytes(buf, [0xca, 0xfe, 0xba, 0xbe]) ||       // Mach-O Fat / Java class
    startsWithBytes(buf, [0x23, 0x21])                      // Shebang #!
  );
}

/**
 * Inspect the leading bytes of a staged file on disk to catch disguised executables
 * and verify basic magic-byte alignment with the declared file extension.
 */
function validateFileSignature(filePath, originalName) {
  const ext = getExtension(originalName);
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return { valid: false, reason: `Unsupported file type. Allowed: ${FRIENDLY_TYPES}.` };
  }

  let fd;
  let buf;
  let size;
  try {
    size = fs.statSync(filePath).size;
    if (size === 0) {
      return { valid: false, reason: 'Empty files cannot be uploaded.' };
    }
    const readLen = Math.min(size, 512);
    buf = Buffer.alloc(readLen);
    fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readLen, 0);
  } catch (_) {
    return { valid: false, reason: 'Could not read uploaded file for validation.' };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }

  if (isExecutableMagic(buf)) {
    return { valid: false, reason: 'Executable or script content is not permitted.' };
  }

  switch (ext) {
    case '.pdf':
      if (!startsWithBytes(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
        return { valid: false, reason: 'File content does not match a valid PDF document.' };
      }
      break;
    case '.png':
      if (!startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
        return { valid: false, reason: 'File content does not match a valid PNG image.' };
      }
      break;
    case '.jpg':
    case '.jpeg':
      if (!startsWithBytes(buf, [0xff, 0xd8, 0xff])) {
        return { valid: false, reason: 'File content does not match a valid JPEG image.' };
      }
      break;
    case '.zip':
    case '.docx':
    case '.xlsx':
    case '.pptx':
      if (!isZipMagic(buf)) {
        return { valid: false, reason: `File content does not match a valid ${ext.slice(1).toUpperCase()} archive/document.` };
      }
      break;
    case '.doc':
    case '.xls':
    case '.ppt': {
      const isOle2 = startsWithBytes(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
      const isRtf = ext === '.doc' && startsWithBytes(buf, [0x7b, 0x5c, 0x72, 0x74, 0x66]);
      if (!isOle2 && !isZipMagic(buf) && !isRtf) {
        return { valid: false, reason: `File content does not match a valid ${ext.slice(1).toUpperCase()} document.` };
      }
      break;
    }
    case '.txt': {
      const isUtf16Bom =
        startsWithBytes(buf, [0xff, 0xfe]) ||
        startsWithBytes(buf, [0xfe, 0xff]);
      if (!isUtf16Bom && buf.includes(0x00)) {
        return { valid: false, reason: 'Binary content is not allowed in TXT files.' };
      }
      break;
    }
    default:
      break;
  }

  return { valid: true };
}

module.exports = {
  ALLOWED_EXTENSIONS,
  FRIENDLY_TYPES,
  getExtension,
  isAllowedExtension,
  isBlockedMime,
  resolveSafeMimeType,
  validateFileSignature,
};
