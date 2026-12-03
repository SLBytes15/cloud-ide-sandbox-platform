import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger.js';
import { sendError } from '../utils/apiResponse.js';

function sanitizeErrorMessage(msg: string): string {
  if (!msg || typeof msg !== 'string') return 'An unexpected error occurred';
  return msg
    .replace(/mongodb(\+srv)?:\/\/[^\s]+/gi, 'mongodb://[redacted]')
    .replace(/(password|secret|token|apiKey)=([^&\s]+)/gi, '$1=[redacted]');
}

export function errorHandler(
  err: Error & { statusCode?: number; code?: string; details?: unknown; status?: number; value?: unknown; errors?: unknown },
  _req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction
) {
  // 1. Handle JSON syntax / parse errors from body parser
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    logger.warn('Malformed JSON payload received', { message: err.message });
    return sendError(res, 'Malformed JSON payload in request body', 400, 'MALFORMED_JSON');
  }

  // 2. Handle Mongoose CastError (e.g. invalid ObjectId format)
  if (err.name === 'CastError') {
    logger.warn('Mongoose CastError encountered', { value: err.value });
    return sendError(res, `Invalid ID format: ${String(err.value)}`, 400, 'INVALID_ID_FORMAT');
  }

  // 3. Handle Mongoose schema validation errors
  if (err.name === 'ValidationError') {
    logger.warn('Mongoose ValidationError encountered', { errors: err.errors });
    return sendError(res, err.message, 400, 'VALIDATION_ERROR', err.errors);
  }

  // 4. Handle MongoDB duplicate key errors (code 11000)
  if (err.code === '11000' || (err as any).code === 11000) {
    logger.warn('MongoDB duplicate key error encountered');
    return sendError(res, 'Resource with duplicate key already exists in database', 409, 'CONFLICT');
  }

  // 5. Handle body-parser payload too large (413)
  if (err.status === 413 || err.statusCode === 413) {
    logger.warn('Payload exceeds configured size limit');
    return sendError(res, 'Request payload exceeds maximum allowed size', 413, 'PAYLOAD_TOO_LARGE');
  }

  // 6. Handle MongoDB / Database unavailable connection and network errors
  if (
    err.name === 'MongoServerSelectionError' ||
    err.name === 'MongoNetworkError' ||
    err.name === 'MongooseServerSelectionError'
  ) {
    logger.error('Database connection unavailable', { message: err.message });
    return sendError(res, 'Database service is currently unavailable. Please retry later.', 503, 'DATABASE_UNAVAILABLE');
  }

  // 7. Standard ApiError or generic internal server error
  const statusCode = err.statusCode || 500;
  const errorCode = err.code || 'INTERNAL_SERVER_ERROR';
  const isProduction = process.env.NODE_ENV === 'production';
  const message = (statusCode === 500 || errorCode === 'INTERNAL_SERVER_ERROR') && isProduction
    ? 'An unexpected internal error occurred'
    : sanitizeErrorMessage(err.message || 'An unexpected error occurred');
  const details = (statusCode >= 500 && isProduction)
    ? undefined
    : ('details' in err ? err.details : undefined);

  logger.error('Unhandled request error', {
    message: err.message,
    statusCode,
    errorCode,
    details,
    stack: !isProduction ? err.stack : undefined,
  });

  return sendError(res, message, statusCode, errorCode, details);
}
