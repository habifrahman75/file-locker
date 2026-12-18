'use strict';

const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const { config } = require('../config/env');
const {
  FRIENDLY_TYPES,
  getExtension,
  isAllowedExtension,
  isBlockedMime,
} = require('../utils/fileValidation');

// Ensure temporary staging directory exists (never used as permanent storage in production)
const stagingDir = config.storage.tempUploadDir;
if (!fs.existsSync(stagingDir)) {
  fs.mkdirSync(stagingDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: stagingDir,
  filename: (_req, file, cb) => {
    // Always generate a server-controlled UUID name — never trust user filenames as paths
    const ext = getExtension(file.originalname);
    const safeExt = isAllowedExtension(file.originalname) ? ext : '';
    cb(null, `${Date.now()}-${uuidv4()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: config.maxFileSizeBytes,
    files: config.maxFilesPerUpload,
    fields: 10,
    fieldSize: 4096,
  },
  fileFilter: (_req, file, cb) => {
    if (!isAllowedExtension(file.originalname)) {
      const err = new Error(
        `Unsupported file type: "${path.basename(file.originalname)}". Allowed: ${FRIENDLY_TYPES}.`
      );
      err.code = 'UNSUPPORTED_FILE_TYPE';
      return cb(err, false);
    }
    if (isBlockedMime(file.mimetype)) {
      const err = new Error(`Disallowed MIME type for "${path.basename(file.originalname)}".`);
      err.code = 'UNSUPPORTED_FILE_TYPE';
      return cb(err, false);
    }
    return cb(null, true);
  },
});

function cleanupStagedFiles(files) {
  if (!Array.isArray(files)) return;
  for (const f of files) {
    if (f && f.path) {
      try { fs.unlinkSync(f.path); } catch (_) {}
    }
  }
}

function handleMultipartUpload(req, res, next) {
  upload.array('files', config.maxFilesPerUpload)(req, res, (err) => {
    if (err) {
      cleanupStagedFiles(req.files);
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          error: `File too large. Maximum allowed size is ${config.maxFileSizeMb} MB.`,
          code: 'LIMIT_FILE_SIZE',
        });
      }
      if (err.code === 'LIMIT_FILE_COUNT') {
        return res.status(400).json({
          error: `Too many files. Maximum is ${config.maxFilesPerUpload} files per upload.`,
          code: 'LIMIT_FILE_COUNT',
        });
      }
      if (err.code === 'UNSUPPORTED_FILE_TYPE') {
        return res.status(400).json({
          error: err.message,
          code: 'UNSUPPORTED_FILE_TYPE',
        });
      }
      if (err.code === 'LIMIT_UNEXPECTED_FILE') {
        return res.status(400).json({
          error: `Unexpected file field or too many files (max ${config.maxFilesPerUpload}).`,
          code: 'LIMIT_UNEXPECTED_FILE',
        });
      }
      return res.status(400).json({
        error: 'Upload failed. Please check your files and try again.',
        code: 'UPLOAD_ERROR',
      });
    }
    return next();
  });
}

module.exports = { handleMultipartUpload, cleanupStagedFiles };
