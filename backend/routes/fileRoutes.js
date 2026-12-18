'use strict';

const express = require('express');
const {
  uploadFiles,
  getFilePublicInfo,
  verifyPassword,
  downloadFile,
  getManageInfo,
  deleteFile,
} = require('../controllers/fileController');
const { handleMultipartUpload } = require('../middleware/uploadMiddleware');
const {
  verifyLimiter,
  uploadLimiter,
  manageLimiter,
  downloadLimiter,
} = require('../middleware/rateLimiters');

const router = express.Router();

// Upload (canonical API path + legacy alias)
router.post('/api/upload', uploadLimiter, handleMultipartUpload, uploadFiles);
router.post('/upload', uploadLimiter, handleMultipartUpload, uploadFiles);

// Public metadata for download page
router.get('/api/files/:id', downloadLimiter, getFilePublicInfo);

// Password verification → issues DB-backed one-time download token
router.post('/api/verify/:id', verifyLimiter, verifyPassword);

// One-time token download (canonical + /api alias)
router.get('/dl/:id/:token', downloadLimiter, downloadFile);
router.get('/api/dl/:id/:token', downloadLimiter, downloadFile);

// Private management info (POST body keeps secret token out of access logs)
router.post('/api/manage/:id', manageLimiter, getManageInfo);

// Delete file (requires owner token in POST body)
router.post('/api/delete/:id', manageLimiter, deleteFile);

module.exports = router;
