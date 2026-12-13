import { validateReplacementHeaders } from '../lib/replay-headers.js';

const ALLOWED_FIELDS = new Set(['destinationUrl', 'replacementHeaders']);
const MAX_DESTINATION_URL_LENGTH = 4096;

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

export function validateReplayRequest(req, res, next) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return next(badRequest('Replay request must be a JSON object.'));
  }

  if (Object.hasOwn(body, 'body') || Object.hasOwn(body, 'rawBody')) {
    return next(badRequest('Replay request must not include a request payload.'));
  }

  if (Object.keys(body).some((field) => !ALLOWED_FIELDS.has(field))) {
    return next(badRequest('Replay request contains an unsupported field.'));
  }

  if (
    typeof body.destinationUrl !== 'string'
    || body.destinationUrl.length === 0
    || body.destinationUrl.length > MAX_DESTINATION_URL_LENGTH
  ) {
    return next(badRequest('A valid destinationUrl is required.'));
  }

  if (Object.hasOwn(body, 'replacementHeaders') && (
    !body.replacementHeaders
    || typeof body.replacementHeaders !== 'object'
    || Array.isArray(body.replacementHeaders)
  )) {
    return next(badRequest('replacementHeaders must be an object when supplied.'));
  }

  try {
    req.replacementHeaders = validateReplacementHeaders(body.replacementHeaders);
  } catch (error) {
    return next(error);
  }

  return next();
}
