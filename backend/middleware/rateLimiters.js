'use strict';

const rateLimit = require('express-rate-limit');

/** Protects password verification against brute force (10 attempts / 15 min / IP). */
const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Too many attempts. Please wait 15 minutes before trying again.',
      code: 'RATE_LIMITED',
    });
  },
});

/** Prevents upload spam (20 upload requests / hour / IP). */
const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Too many uploads. Please try again in 1 hour.',
      code: 'RATE_LIMITED',
    });
  },
});

/** Protects management metadata & deletion endpoints against token brute force. */
const manageLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Too many management requests. Please wait 15 minutes before trying again.',
      code: 'RATE_LIMITED',
    });
  },
});

/** Protects public file metadata and download endpoints against abuse. */
const downloadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Too many requests. Please slow down and try again shortly.',
      code: 'RATE_LIMITED',
    });
  },
});

/** Broad API limiter for general protection. */
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === '/health' || req.path === '/api/health',
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Too many requests. Please try again later.',
      code: 'RATE_LIMITED',
    });
  },
});

module.exports = {
  verifyLimiter,
  uploadLimiter,
  manageLimiter,
  downloadLimiter,
  apiLimiter,
};
