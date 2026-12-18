'use strict';

const { config } = require('../config/env');
const db = require('../services/db');
const storage = require('../services/storage');
const { ALLOWED_EXTENSIONS, FRIENDLY_TYPES } = require('../utils/fileValidation');

async function healthCheck(req, res) {
  const deep = req.query.deep === 'true';
  let dbStatus = 'ok';
  let storageInfo = { driver: config.storage.driver, persistent: config.storage.driver !== 'local', status: 'unknown' };
  let healthy = true;

  try {
    await db.ping();
  } catch (err) {
    dbStatus = 'error';
    healthy = false;
    console.error('[Health] Database ping failed:', err.message);
  }

  try {
    storageInfo = await storage.checkStorageHealth({ deep });
    if (storageInfo.status !== 'ok' && storageInfo.status !== 'configured') {
      healthy = false;
    }
  } catch (err) {
    storageInfo = { driver: config.storage.driver, persistent: config.storage.driver !== 'local', status: 'error' };
    healthy = false;
    console.error('[Health] Storage check failed:', err.message);
  }

  const payload = {
    status: healthy ? 'ok' : 'degraded',
    uptimeSeconds: Math.floor(process.uptime()),
    environment: config.nodeEnv,
    database: {
      client: db.client,
      persistent: db.persistent,
      status: dbStatus,
    },
    storage: storageInfo,
    timestamp: new Date().toISOString(),
  };

  return res.status(healthy ? 200 : 503).json(payload);
}

function getPublicConfig(_req, res) {
  res.json({
    maxFileSizeMb: config.maxFileSizeMb,
    maxFilesPerUpload: config.maxFilesPerUpload,
    allowedExtensions: Array.from(ALLOWED_EXTENSIONS),
    friendlyTypes: FRIENDLY_TYPES,
    expiryOptionsHours: config.expiryOptionsHours,
    downloadLimitOptions: config.downloadLimitOptions,
  });
}

module.exports = { healthCheck, getPublicConfig };
