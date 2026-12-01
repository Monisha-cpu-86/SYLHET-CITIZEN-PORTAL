import { randomUUID } from 'crypto';

const databaseUnavailableCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ER_ACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'PROTOCOL_CONNECTION_LOST',
]);

export default function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const requestId = req.id || randomUUID();
  const isMulterError = err.name === 'MulterError';
  const databaseUnavailable = databaseUnavailableCodes.has(err.code);
  const status = isMulterError ? 400 : err.status || (databaseUnavailable ? 503 : 500);
  console.error(JSON.stringify({
    event: 'api.error',
    requestId,
    method: req.method,
    path: req.originalUrl,
    status,
    stack: err.stack || String(err),
  }));
  if (isMulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'Each image must be 5 MB or smaller.'
      : err.code === 'LIMIT_FILE_COUNT'
        ? 'Upload no more than 3 images.'
        : 'The uploaded files could not be accepted.';
    return res.status(400).json({ message, requestId });
  }
  const message = databaseUnavailable
    ? 'The database is temporarily unavailable.'
    : status >= 500
      ? 'Internal Server Error'
      : err.message || 'Internal Server Error';
  res.status(status).json({ message, requestId });
}
