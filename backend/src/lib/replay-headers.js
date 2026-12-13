import http from 'node:http';
import { isSensitiveHeader } from './sensitive-headers.js';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'accept-encoding',
]);

const REPLACEMENT_HEADER_NAMES = new Set(['authorization', 'x-api-key']);
const REDACTED_PLACEHOLDER = /^\[redacted\]$/i;

export class ReplacementHeadersError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReplacementHeadersError';
    this.code = code;
    this.status = 400;
  }
}

function getConnectionTokens(headers) {
  const values = Object.entries(headers ?? {})
    .filter(([name]) => name.toLowerCase() === 'connection')
    .flatMap(([, value]) => Array.isArray(value) ? value : [value]);
  return new Set(values.flatMap((entry) => (
    typeof entry === 'string'
      ? entry.split(',').map((token) => token.trim().toLowerCase()).filter(Boolean)
      : []
  )));
}

function isHookLensTokenHeader(name) {
  return name.startsWith('x-hooklens-')
    || name === 'hooklens-token'
    || name === 'x-inbox-token'
    || name === 'x-webhook-token';
}

function isRedactedPlaceholder(value) {
  return typeof value === 'string' && REDACTED_PLACEHOLDER.test(value.trim());
}

function isValidOriginalValue(name, value) {
  const values = Array.isArray(value) ? value : [value];
  if (values.length === 0 || values.some((entry) => typeof entry !== 'string' || isRedactedPlaceholder(entry))) {
    return false;
  }

  try {
    for (const entry of values) http.validateHeaderValue(name, entry);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies replayable application headers and drops transport, proxy, and
 * credential headers. Replacement credentials are validated separately.
 */
export function prepareReplayHeaders(originalHeaders, replacementHeaders = {}) {
  if (originalHeaders !== undefined && originalHeaders !== null && (
    typeof originalHeaders !== 'object' || Array.isArray(originalHeaders)
  )) {
    throw new TypeError('Stored webhook headers are not an object.');
  }

  const normalizedReplacements = validateReplacementHeaders(replacementHeaders);
  const connectionTokens = getConnectionTokens(originalHeaders);
  const outgoingHeaders = new Map();

  for (const [originalName, value] of Object.entries(originalHeaders ?? {})) {
    const name = originalName.toLowerCase();
    if (
      HOP_BY_HOP_HEADERS.has(name)
      || name.startsWith('proxy-')
      || connectionTokens.has(name)
      || isSensitiveHeader(name)
      || isHookLensTokenHeader(name)
      || !isValidOriginalValue(name, value)
    ) {
      continue;
    }

    try {
      http.validateHeaderName(name);
    } catch {
      continue;
    }

    const previousValue = outgoingHeaders.get(name);
    outgoingHeaders.set(name, previousValue === undefined
      ? value
      : [...(Array.isArray(previousValue) ? previousValue : [previousValue]), ...(Array.isArray(value) ? value : [value])]);
  }

  for (const [name, value] of Object.entries(normalizedReplacements)) {
    outgoingHeaders.set(name, value);
  }

  return Object.fromEntries(outgoingHeaders);
}

/**
 * Normalize the small credential replacement allowlist without including
 * supplied values in errors. Duplicate names with different casing are denied.
 */
export function validateReplacementHeaders(replacementHeaders) {
  if (replacementHeaders === undefined || replacementHeaders === null) {
    return {};
  }
  if (typeof replacementHeaders !== 'object' || Array.isArray(replacementHeaders)) {
    throw new ReplacementHeadersError(
      'INVALID_REPLACEMENT_HEADERS',
      'Replacement headers must be an object containing approved header values.',
    );
  }

  const normalized = {};
  for (const [originalName, value] of Object.entries(replacementHeaders)) {
    const name = originalName.toLowerCase();
    if (!REPLACEMENT_HEADER_NAMES.has(name)) {
      throw new ReplacementHeadersError(
        'UNSUPPORTED_REPLACEMENT_HEADER',
        'Only Authorization and X-API-Key may be replaced.',
      );
    }
    if (Object.hasOwn(normalized, name)) {
      throw new ReplacementHeadersError(
        'DUPLICATE_REPLACEMENT_HEADER',
        'A replacement header must be supplied only once.',
      );
    }
    if (typeof value !== 'string') {
      throw new ReplacementHeadersError(
        'INVALID_REPLACEMENT_HEADER_VALUE',
        'Replacement header values must be strings without invalid HTTP characters.',
      );
    }

    try {
      http.validateHeaderName(name);
      http.validateHeaderValue(name, value);
      if (isRedactedPlaceholder(value)) throw new TypeError('Redacted values cannot be sent.');
    } catch {
      throw new ReplacementHeadersError(
        'INVALID_REPLACEMENT_HEADER_VALUE',
        'Replacement header values must be strings without invalid HTTP characters.',
      );
    }

    normalized[name] = value;
  }

  return normalized;
}
