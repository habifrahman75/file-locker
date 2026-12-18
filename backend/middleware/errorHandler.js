'use strict';

function notFoundHandler(req, res) {
  res.status(404).json({
    error: 'Endpoint not found.',
    code: 'NOT_FOUND',
  });
}

function errorHandler(err, req, res, _next) {
  if (res.headersSent) return;

  if (err && err.code === 'CORS_NOT_ALLOWED') {
    return res.status(403).json({
      error: 'Origin not allowed by CORS policy.',
      code: 'CORS_NOT_ALLOWED',
    });
  }

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      error: 'Invalid JSON request body.',
      code: 'INVALID_JSON',
    });
  }

  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Request payload is too large.',
      code: 'PAYLOAD_TOO_LARGE',
    });
  }

  console.error('[Error]', err && err.message ? err.message : err);

  const status = err && Number.isInteger(err.status) && err.status >= 400 && err.status < 600
    ? err.status
    : 500;

  return res.status(status).json({
    error: status < 500 ? err.message : 'An unexpected error occurred.',
    code: status < 500 && err.code ? err.code : 'INTERNAL_ERROR',
  });
}

module.exports = { notFoundHandler, errorHandler };
