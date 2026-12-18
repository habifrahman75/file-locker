'use strict';

const cors = require('cors');
const { config } = require('../config/env');

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compile allowed CORS origin patterns into exact matchers or safe subdomain wildcards.
 * Example allowed pattern: "https://file-locker-*.vercel.app"
 * Blind wildcard "*" is rejected in production unless explicitly specified (discouraged).
 */
const originMatchers = config.corsOrigins.map((pattern) => {
  if (pattern === '*') {
    return () => true;
  }
  if (pattern.includes('*')) {
    const regexStr = '^' + pattern.split('*').map(escapeRegex).join('[a-zA-Z0-9-]+') + '$';
    const re = new RegExp(regexStr);
    return (origin) => re.test(origin);
  }
  return (origin) => origin === pattern;
});

function isOriginAllowed(origin) {
  if (!origin) return true; // Non-browser clients, health checks, direct GET /dl navigations
  const normalized = String(origin).replace(/\/+$/, '');
  return originMatchers.some((match) => match(normalized));
}

const corsMiddleware = cors({
  origin(origin, callback) {
    if (isOriginAllowed(origin)) {
      return callback(null, true);
    }
    const err = new Error('Origin not allowed by CORS policy.');
    err.status = 403;
    err.code = 'CORS_NOT_ALLOWED';
    return callback(err);
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Accept'],
  exposedHeaders: [
    'Content-Disposition',
    'RateLimit-Limit',
    'RateLimit-Remaining',
    'RateLimit-Reset',
  ],
  credentials: false,
  maxAge: 86400,
});

module.exports = { corsMiddleware, isOriginAllowed };
