'use strict';

const express = require('express');
const helmet = require('helmet');
const { config, validateProductionConfig } = require('./config/env');
const { corsMiddleware } = require('./middleware/cors');
const { apiLimiter } = require('./middleware/rateLimiters');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const healthRoutes = require('./routes/healthRoutes');
const fileRoutes = require('./routes/fileRoutes');
const db = require('./services/db');
const { startCleanup, stopCleanup } = require('./services/cleanup');

const app = express();

// Trust reverse proxy (Render) so express-rate-limit uses the real client IP
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');

// ─── Security & Core Middleware ───────────────────────────────────────────────

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'no-referrer' },
  })
);
app.use(corsMiddleware);
app.use(express.json({ limit: '16kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));
app.use(apiLimiter);

// ─── API Root Info (No HTML pages served from backend) ────────────────────────

app.get('/', (_req, res) => {
  res.json({
    name: 'FiLE LoCKeR API',
    version: '3.0.0',
    status: 'ok',
    health: '/health',
  });
});

// ─── Routes ───────────────────────────────────────────────────────────────────

app.use(healthRoutes);
app.use(fileRoutes);

// ─── 404 & Global Error Handlers ──────────────────────────────────────────────

app.use(notFoundHandler);
app.use(errorHandler);

// ─── Bootstrap & Graceful Shutdown ────────────────────────────────────────────

let server = null;

async function start() {
  validateProductionConfig();
  await db.initDb();
  startCleanup();

  server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`🔐 FiLE LoCKeR API listening on port ${config.port} (${config.nodeEnv})`);
    console.log(`   Database:      ${db.client} (persistent: ${db.persistent})`);
    console.log(`   Storage:       ${config.storage.driver} (download mode: ${config.storage.driver === 'local' ? 'stream' : config.storage.downloadMode})`);
    console.log(`   Max file size: ${config.maxFileSizeMb} MB (max ${config.maxFilesPerUpload} files/upload)`);
    console.log(`   Frontend URL:  ${config.frontendUrl || '(not set)'}`);
    console.log(`   CORS origins:  ${config.corsOrigins.join(', ') || '(none)'}`);
    if (!db.persistent || config.storage.driver === 'local') {
      console.warn('   ⚠️  WARNING: Using local/ephemeral persistence. Do NOT use on Render free tier!');
    }
  });
}

async function shutdown(signal) {
  console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);
  stopCleanup();

  const closeServer = () => new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });

  try {
    await closeServer();
    await db.close();
    console.log('[Server] Shutdown complete.');
    process.exit(0);
  } catch (err) {
    console.error('[Server] Error during shutdown:', err.message);
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

if (require.main === module) {
  start().catch((err) => {
    console.error('[Server] Fatal startup error:', err.message);
    process.exit(1);
  });
}

module.exports = { app, start };
