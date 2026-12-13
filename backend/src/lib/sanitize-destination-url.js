import { isValidatedDestination } from './destination-url.js';

const SENSITIVE_NAME = /token|secret|password|passwd|authorization|auth|signature|credential|session|api[-_]?key|access[-_]?key|private[-_]?key/i;
const SENSITIVE_PATH_LABEL = /^(?:token|secret|password|passwd|authorization|auth|signature|credential|session|api[-_]?key|access[-_]?key|private[-_]?key)$/i;
const JWT_SEGMENT = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;
const OPAQUE_SECRET_SEGMENT = /^(?:[A-Fa-f0-9]{24,}|[A-Za-z0-9_-]{32,})$/;
const REDACTED_VALUE = '[REDACTED]';

function decodePathSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function looksLikeSecret(value) {
  const decoded = decodePathSegment(value);
  return /^(?:Bearer|Basic)\s/i.test(decoded)
    || JWT_SEGMENT.test(decoded)
    || OPAQUE_SECRET_SEGMENT.test(decoded);
}

function sanitizePath(pathname) {
  const segments = pathname.split('/');
  let redactNextSegment = false;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const decoded = decodePathSegment(segment);

    if (redactNextSegment) {
      if (segment === '') continue;
      segments[index] = REDACTED_VALUE;
      redactNextSegment = false;
      continue;
    }

    if (SENSITIVE_PATH_LABEL.test(decoded)) {
      redactNextSegment = true;
      continue;
    }

    const keyValueMatch = /^([^=]+)=([^;]*)$/.exec(decoded);
    if (keyValueMatch && SENSITIVE_NAME.test(keyValueMatch[1])) {
      segments[index] = `${keyValueMatch[1]}=${REDACTED_VALUE}`;
      continue;
    }

    if (looksLikeSecret(decoded)) {
      segments[index] = REDACTED_VALUE;
    }
  }

  return segments.join('/');
}

/**
 * Produces a persistence-safe URL from the exact validated destination used
 * by the transport. This is for audit storage only; never use it for delivery.
 */
export function sanitizeDestinationUrl(validatedDestination) {
  if (!isValidatedDestination(validatedDestination)) {
    throw new TypeError('Destination must be returned by validateDestinationUrl().');
  }

  const url = new URL(validatedDestination.url);
  url.username = '';
  url.password = '';
  url.pathname = sanitizePath(url.pathname);

  const sanitizedSearch = new URLSearchParams();
  for (const [name, value] of url.searchParams) {
    const safeValue = SENSITIVE_NAME.test(name) || looksLikeSecret(value)
      ? REDACTED_VALUE
      : value;
    sanitizedSearch.append(name, safeValue);
  }
  url.search = sanitizedSearch.toString();

  return url.toString();
}
