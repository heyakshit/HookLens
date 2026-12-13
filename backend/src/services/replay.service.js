import { ReplayStatus } from '../generated/prisma/enums.ts';
import { prisma } from '../lib/prisma.js';
import { validateDestinationUrl } from '../lib/destination-url.js';
import { prepareReplayHeaders, validateReplacementHeaders } from '../lib/replay-headers.js';
import { sendPinnedHttpRequest } from '../lib/pinned-http-transport.js';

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

  return {
    status: classification.status,
    httpStatus: classification.httpStatus,
    responseBody: typeof transportResult?.responseBody === 'string'
      ? redactReplacementValues(transportResult.responseBody, replacements)
      : null,
    responseBodyTruncated: transportResult?.responseBodyTruncated === true,
    durationMs,
    errorCode: failedAtTransport ? sanitizeErrorCode(transportResult?.errorCode, replacements) : null,
    startedAt: startedAt.toISOString(),
    completedAt: completedAt.toISOString(),
  };
}

/**
 * Creates an injectable replay service for tests. Production uses the default
 * Prisma client, destination validator, and pinned transport below.
 */
export function createReplayService({
  prismaClient = prisma,
  validateDestination = validateDestinationUrl,
  sendRequest = sendPinnedHttpRequest,
  now = () => new Date(),
} = {}) {
  return {
    async executeReplay(input) {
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
      let transportResult;

      try {
        transportResult = await sendRequest(destination, {
          method: event.method,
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
  };
}

const defaultReplayService = createReplayService();

export function executeReplay(input) {
  return defaultReplayService.executeReplay(input);
}
