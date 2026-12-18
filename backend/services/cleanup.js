'use strict';

const { config } = require('../config/env');
const db = require('./db');
const storage = require('./storage');

let timer = null;
let isRunning = false;

/**
 * Deletes expired objects from object storage and their metadata rows from the DB.
 * Also removes expired one-time download tokens and marks download-limit-reached files.
 */
async function runCleanup() {
  if (isRunning) return { skipped: true };
  isRunning = true;

  let removedFiles = 0;
  let failedFiles = 0;
  let removedTokens = 0;
  let updatedLimits = 0;

  try {
    // 1. Delete expired objects from storage FIRST, then remove DB record
    //    If storage deletion fails transiently, leave DB row so next cycle retries.
    const expired = await db.getExpiredFiles();
    for (const file of expired) {
      const storageKey = file.storage_key || file.stored_name;
      const storageDriver = file.storage_driver || config.storage.driver;

      try {
        if (storageKey) {
          await storage.deleteObject(storageKey, storageDriver);
        }
        await db.deleteFile(file.file_id);
        removedFiles++;
      } catch (err) {
        failedFiles++;
        console.error(
          `[Cleanup] Failed to remove expired file ${file.file_id} (${storageDriver}:${storageKey}):`,
          err.message
        );
      }
    }

    // 2. Purge expired one-time download tokens
    removedTokens = await db.deleteExpiredTokens();

    // 3. Mark download-limit-reached files (keep DB record for owner management view)
    const limitReached = await db.getLimitReachedFiles();
    for (const file of limitReached) {
      await db.updateStatus(file.file_id, 'limit_reached');
      updatedLimits++;
    }

    if (removedFiles > 0 || failedFiles > 0 || removedTokens > 0 || updatedLimits > 0) {
      console.log(
        `[Cleanup] Expired files removed: ${removedFiles}, failed: ${failedFiles}, ` +
        `expired tokens purged: ${removedTokens}, limit-reached updated: ${updatedLimits}.`
      );
    }

    return { removedFiles, failedFiles, removedTokens, updatedLimits };
  } catch (err) {
    console.error('[Cleanup] Error during cleanup:', err.message);
    return { error: err.message };
  } finally {
    isRunning = false;
  }
}

function startCleanup() {
  if (timer) return;

  // Run once on startup (non-blocking error handling)
  runCleanup().catch((err) => {
    console.error('[Cleanup] Initial run failed:', err.message);
  });

  timer = setInterval(() => {
    runCleanup().catch((err) => {
      console.error('[Cleanup] Scheduled run failed:', err.message);
    });
  }, config.cleanupIntervalMs);

  // Do not keep event loop open solely for the cleanup timer on shutdown
  if (typeof timer.unref === 'function') timer.unref();

  console.log(`[Cleanup] Service started — runs every ${config.cleanupIntervalMinutes} minutes.`);
}

function stopCleanup() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { startCleanup, stopCleanup, runCleanup };
