'use strict';

const express = require('express');
const { healthCheck, getPublicConfig } = require('../controllers/healthController');

const router = express.Router();

router.get('/health', healthCheck);
router.get('/api/health', healthCheck);
router.get('/api/config', getPublicConfig);

module.exports = router;
