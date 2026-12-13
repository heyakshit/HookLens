import { ReplayStatus } from '../generated/prisma/enums.ts';
import { prisma } from '../lib/prisma.js';
import { validateDestinationUrl } from '../lib/destination-url.js';
import { prepareReplayHeaders, validateReplacementHeaders } from '../lib/replay-headers.js';
import { MAX_RESPONSE_BODY_BYTES, sendPinnedHttpRequest } from '../lib/pinned-http-transport.js';
import { sanitizeDestinationUrl } from '../lib/sanitize-destination-url.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_CODE_PATTERN = /^[A-Z0-9_]{2,64}$/;

export class ReplayServiceError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'ReplayServiceError';
    this.code = code;
    this.status = status;
  }
}

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ReplayServiceError('INVALID_REPLAY_INPUT', 'Replay input is invalid.', 400);
  }
  if (Object.hasOwn(input, 'body') || Object.hasOwn(input, 'rawBody')) {
    throw new ReplayServiceError(
      'INVALID_REPLAY_INPUT',
      'Replay input must not include a request payload.',
      400,
    );
  }
  if (typeof input.eventId !== 'string' || !UUID_PATTERN.test(input.eventId)) {
    throw new ReplayServiceError('WEBHOOK_EVENT_NOT_FOUND', 'Webhook event not found.', 404);
  }
  if (typeof input.destinationUrl !== 'string' || input.destinationUrl.length === 0) {
    throw new ReplayServiceError('INVALID_DESTINATION', 'Destination URL is invalid or not allowed.', 400);
  }
}

function safeStatusCode(statusCode) {
  return Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599
    ? statusCode
    : null;
}

function addEncodedSecretVariants(variants, secret) {
  if (!secret) return;
  variants.add(secret);
  variants.add(JSON.stringify(secret).slice(1, -1));
  variants.add(JSON.stringify(secret).slice(1, -1).replace(/\//g, '\\/'));
  variants.add(secret.split('').map((unit) => {
    const codeUnit = unit.charCodeAt(0);
    return codeUnit > 0x7f ? `\\u${codeUnit.toString(16).padStart(4, '0')}` : unit;
  }).join(''));
  try {
    const urlEncoded = encodeURIComponent(secret);
    variants.add(urlEncoded);
    variants.add(urlEncoded.replace(/%20/g, '+'));
    variants.add(urlEncoded.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()));
  } catch {
    // Some lone-surrogate strings cannot be URI encoded. Other variants remain.
  }
  variants.add(Buffer.from(secret, 'utf8').toString('base64'));
  variants.add(Buffer.from(secret, 'utf8').toString('base64url'));
  variants.add(secret
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;'));
}

function getCredentialVariants(name, credential) {
  const variants = new Set();
  addEncodedSecretVariants(variants, credential);

  if (name === 'authorization') {
    const tokenPart = /^\S+\s+(.+)$/.exec(credential)?.[1];
    addEncodedSecretVariants(variants, tokenPart);

    const basicMatch = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(credential);
    if (basicMatch) {
      const decoded = Buffer.from(basicMatch[1], 'base64').toString('utf8');
      const [username, ...passwordParts] = decoded.split(':');
      addEncodedSecretVariants(variants, decoded);
      addEncodedSecretVariants(variants, username);
      addEncodedSecretVariants(variants, passwordParts.join(':'));
    }
  }

  return [...variants].filter(Boolean).sort((left, right) => right.length - left.length);
}

function fullyDecodeComponent(value) {
  let current = value;

  // URLs may contain credentials encoded more than once by an upstream
  // integration. Decode only for comparison; never use these forms for the
  // outbound request or replace URL parsing/validation.
  for (let depth = 0; depth <= value.length; depth += 1) {
    if (!/%[0-9a-f]{2}/i.test(current)) break;
    let decoded;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      // WHATWG URL parsing is forgiving of malformed UTF-8 percent escapes.
      // Use form decoding as a tolerant comparison fallback while protecting
      // literal component delimiters from becoming parameter boundaries.
      const protectedValue = current
        .replace(/&/g, '%26')
        .replace(/=/g, '%3D')
        .replace(/\+/g, '%2B');
      decoded = new URLSearchParams(`value=${protectedValue}`).get('value') ?? current;
    }
    if (decoded === current) break;
    current = decoded;
  }

  return current;
}

function containsReplacementCredential(value, replacements) {
  if (typeof value !== 'string') return false;
  const candidate = fullyDecodeComponent(value);

  for (const [name, credential] of Object.entries(replacements)) {
    for (const variant of getCredentialVariants(name, credential)) {
      const secret = fullyDecodeComponent(variant);
      if (secret && candidate.includes(secret)) return true;
    }
  }

  return false;
}

function redactDestinationComponents(destinationUrl, replacements) {
  const url = new URL(destinationUrl);
  const pathSegments = url.pathname.split('/');

  // A credential containing a slash may span multiple path segments. If it
  // occurs anywhere in the decoded path, redact the path as one value.
  if (containsReplacementCredential(url.pathname, replacements)) {
    url.pathname = '/[REDACTED]';
  } else {
    url.pathname = pathSegments.map((segment) => (
      containsReplacementCredential(segment, replacements) ? '[REDACTED]' : segment
    )).join('/');
  }

  const sanitizedSearch = new URLSearchParams();
  for (const [name, value] of url.searchParams) {
    const redactName = containsReplacementCredential(name, replacements);
    const redactValue = containsReplacementCredential(value, replacements);
    sanitizedSearch.append(
      redactName ? '[REDACTED]' : name,
      redactName || redactValue ? '[REDACTED]' : value,
    );
  }
  url.search = sanitizedSearch.toString();

  // This final scrub also catches serializer spellings that do not survive
  // URL component decoding in the same form as the submitted credential.
  return redactReplacementValues(url.toString(), replacements);
}

function redactReplacementValues(value, replacements) {
  if (typeof value !== 'string') return value;
  let sanitized = value;
  for (const [name, credential] of Object.entries(replacements)) {
    for (const secret of getCredentialVariants(name, credential)) {
      sanitized = sanitized.split(secret).join('[REDACTED]');
    }
  }
  return sanitized;
}

function sanitizeErrorCode(errorCode, replacements) {
  const candidate = typeof errorCode === 'string' && ERROR_CODE_PATTERN.test(errorCode)
    ? errorCode
    : 'ERR_OUTBOUND_TRANSPORT';
  return redactReplacementValues(candidate, replacements);
}

function classifyTransportResult(transportResult) {
  if (transportResult?.kind === 'http_response') {
    const httpStatus = safeStatusCode(transportResult.statusCode);
    return {
      status: httpStatus !== null && httpStatus >= 200 && httpStatus < 300
        ? ReplayStatus.SUCCEEDED
        : ReplayStatus.HTTP_ERROR,
      httpStatus,
    };
  }

  if (transportResult?.kind === 'timeout') {
    return {
      status: ReplayStatus.TIMED_OUT,
      httpStatus: safeStatusCode(transportResult.statusCode),
    };
  }

  return {
    status: ReplayStatus.TRANSPORT_ERROR,
    httpStatus: safeStatusCode(transportResult?.statusCode),
  };
}

function makeDeliveryResult(transportResult, replacements, startedAt, completedAt) {
  const classification = classifyTransportResult(transportResult);
  const failedAtTransport = classification.status === ReplayStatus.TRANSPORT_ERROR
    || classification.status === ReplayStatus.TIMED_OUT;
  const measuredDuration = transportResult?.durationMs;
  const durationMs = Number.isSafeInteger(measuredDuration) && measuredDuration >= 0
    ? measuredDuration
    : Math.max(0, completedAt.getTime() - startedAt.getTime());
  const sanitizedResponseBody = typeof transportResult?.responseBody === 'string'
    ? redactReplacementValues(transportResult.responseBody, replacements)
    : null;
  const responseCharacters = sanitizedResponseBody === null ? [] : [...sanitizedResponseBody];
  const responseBodyTruncated = transportResult?.responseBodyTruncated === true
    || responseCharacters.length > MAX_RESPONSE_BODY_BYTES;

  return {
    status: classification.status,
    httpStatus: classification.httpStatus,
    responseBody: sanitizedResponseBody === null
      ? null
      : responseCharacters.slice(0, MAX_RESPONSE_BODY_BYTES).join(''),
    responseBodyTruncated,
    durationMs,
    errorCode: failedAtTransport ? sanitizeErrorCode(transportResult?.errorCode, replacements) : null,
    startedAt: startedAt.toISOString(),
    completedAt: completedAt.toISOString(),
  };
}

/** Creates an injectable replay service for tests and the persistence service. */
export function createReplayService({
  prismaClient = prisma,
  validateDestination = validateDestinationUrl,
  sanitizeDestination = sanitizeDestinationUrl,
  sendRequest = sendPinnedHttpRequest,
  now = () => new Date(),
} = {}) {
  const preparedReplayState = new WeakMap();

  function getPreparedState(preparedReplay) {
    const state = preparedReplayState.get(preparedReplay);
    if (!state) {
      throw new TypeError('Prepared replay must be returned by prepareReplay().');
    }
    return state;
  }

  const service = {
    async prepareReplay(input) {
      validateInput(input);
      const replacementHeaders = validateReplacementHeaders(input.replacementHeaders);

      const event = await prismaClient.webhookEvent.findUnique({
        where: { id: input.eventId },
        select: {
          id: true,
          method: true,
          headers: true,
          rawBody: true,
        },
      });

      if (!event) {
        throw new ReplayServiceError('WEBHOOK_EVENT_NOT_FOUND', 'Webhook event not found.', 404);
      }
      if (!Buffer.isBuffer(event.rawBody) && !(event.rawBody instanceof Uint8Array)) {
        throw new Error('Stored webhook request bytes are unavailable.');
      }

      let destination;
      try {
        destination = await validateDestination(input.destinationUrl);
      } catch {
        throw new ReplayServiceError('INVALID_DESTINATION', 'Destination URL is invalid or not allowed.', 400);
      }

      const headers = prepareReplayHeaders(event.headers, replacementHeaders);
      const rawBody = Buffer.from(event.rawBody);
      const startedAt = now();
      const sanitizedDestinationUrl = redactDestinationComponents(
        sanitizeDestination(destination),
        replacementHeaders,
      );

      const preparedReplay = Object.freeze({
        eventId: event.id,
        destinationUrl: sanitizedDestinationUrl,
        startedAt: startedAt.toISOString(),
      });
      preparedReplayState.set(preparedReplay, {
        destination,
        method: event.method,
        headers,
        rawBody,
        replacementHeaders,
        startedAt,
      });
      return preparedReplay;
    },

    getPreparedReplayInfo(preparedReplay) {
      const { eventId, destinationUrl, startedAt } = preparedReplay;
      getPreparedState(preparedReplay);
      return { eventId, destinationUrl, startedAt };
    },

    async executePreparedReplay(preparedReplay) {
      const {
        destination,
        method,
        headers,
        rawBody,
        replacementHeaders,
        startedAt,
      } = getPreparedState(preparedReplay);
      let transportResult;

      try {
        transportResult = await sendRequest(destination, {
          method,
          headers,
          body: rawBody,
        });
      } catch {
        // The pinned transport represents delivery failures as structured
        // results. A thrown exception is an internal invocation failure, not
        // evidence of a completed transport attempt; hide its message and stack.
        throw new ReplayServiceError(
          'REPLAY_TRANSPORT_FAILED',
          'Replay transport could not be started.',
          500,
        );
      }

      const completedAt = now();
      return makeDeliveryResult(transportResult, replacementHeaders, startedAt, completedAt);
    },

    async executeReplay(input) {
      const preparedReplay = await service.prepareReplay(input);
      return service.executePreparedReplay(preparedReplay);
    },
  };

  return service;
}

const defaultReplayService = createReplayService();

export function prepareReplay(input) {
  return defaultReplayService.prepareReplay(input);
}

export function getPreparedReplayInfo(preparedReplay) {
  return defaultReplayService.getPreparedReplayInfo(preparedReplay);
}

export function executePreparedReplay(preparedReplay) {
  return defaultReplayService.executePreparedReplay(preparedReplay);
}

export function executeReplay(input) {
  return defaultReplayService.executeReplay(input);
}
