import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import tls from 'node:tls';
import { TextDecoder } from 'node:util';
import ipaddr from 'ipaddr.js';
import { isValidatedDestination } from './destination-url.js';

export const MAX_RESPONSE_BODY_BYTES = 16_384;
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'content-length',
  'keep-alive',
  'host',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function transportError(code) {
  const error = new Error('Pinned outbound request failed.');
  error.code = code;
  return error;
}

function getUrlParts(destination) {
  if (!isValidatedDestination(destination)) {
    throw new TypeError('Destination must be returned by validateDestinationUrl().');
  }

  const url = new URL(destination.url);
  if (
    url.protocol !== destination.protocol
    || url.protocol !== 'http:' && url.protocol !== 'https:'
    || url.hostname.replace(/^\[|\]$/g, '').toLowerCase() !== destination.hostname
    || !Number.isInteger(destination.port)
    || destination.port < 1
    || destination.port > 65535
    || (url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80)) !== destination.port
    || destination.addresses.length === 0
  ) {
    throw new TypeError('Validated destination data is inconsistent.');
  }

  return url;
}

function chooseCandidate(candidates, family = 0) {
  const eligible = family === 0
    ? candidates
    : candidates.filter((candidate) => candidate.connectFamily === family);
  if (eligible.length === 0) {
    throw transportError('ERR_NO_VALIDATED_ADDRESS_FOR_FAMILY');
  }
  return eligible[0];
}

function createPinnedLookup(destination) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }

    if (typeof callback !== 'function') {
      throw new TypeError('Node DNS lookup callback is required.');
    }

    if (String(hostname).toLowerCase() !== destination.hostname) {
      callback(transportError('ERR_UNEXPECTED_LOOKUP_HOST'));
      return;
    }

    try {
      const candidates = options?.family
        ? destination.addresses.filter((candidate) => candidate.connectFamily === options.family)
        : destination.addresses;
      if (candidates.length === 0) {
        callback(transportError('ERR_NO_VALIDATED_ADDRESS_FOR_FAMILY'));
        return;
      }

      const addresses = candidates.map((candidate) => ({
        address: candidate.connectAddress,
        family: candidate.connectFamily,
      }));
      if (options?.all) {
        callback(null, addresses);
      } else {
        callback(null, addresses[0].address, addresses[0].family);
      }
    } catch {
      callback(transportError('ERR_PINNED_LOOKUP_FAILED'));
    }
  };
}

function getExpectedHostHeader(destination) {
  const hostname = isIP(destination.hostname) === 6
    ? `[${destination.hostname}]`
    : destination.hostname;
  const defaultPort = destination.protocol === 'https:' ? 443 : 80;
  return destination.port === defaultPort ? hostname : `${hostname}:${destination.port}`;
}

function normalizeBody(body) {
  if (body === undefined || body === null) {
    return Buffer.alloc(0);
  }
  if (typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array) {
    return Buffer.from(body);
  }
  throw new TypeError('Request body must be a string or byte array.');
}

function normalizeHeaders(inputHeaders, bodyLength, destination) {
  if (inputHeaders !== undefined && inputHeaders !== null && (
    typeof inputHeaders !== 'object' || Array.isArray(inputHeaders)
  )) {
    throw new TypeError('Request headers must be an object.');
  }

  const entries = Object.entries(inputHeaders ?? {});
  const connectionTokens = new Set();
  for (const [name, value] of entries) {
    if (name.toLowerCase() === 'connection') {
      for (const token of String(value).split(',')) {
        const normalizedToken = token.trim().toLowerCase();
        if (normalizedToken) connectionTokens.add(normalizedToken);
      }
    }
  }

  const headers = {};
  for (const [name, value] of entries) {
    const lowerName = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lowerName) || connectionTokens.has(lowerName)) {
      continue;
    }
    http.validateHeaderName(name);
    if (Array.isArray(value)) {
      for (const item of value) http.validateHeaderValue(name, String(item));
      headers[name] = value.map(String);
    } else if (value !== undefined && value !== null) {
      http.validateHeaderValue(name, String(value));
      headers[name] = String(value);
    }
  }

  headers.host = getExpectedHostHeader(destination);
  headers.connection = 'close';
  headers['content-length'] = String(bodyLength);
  // We do not decompress response encodings; request identity explicitly so
  // the recorded size and body represent the bytes we retain.
  headers['accept-encoding'] = 'identity';
  return headers;
}

function normalizePeerAddress(address) {
  if (typeof address !== 'string' || !ipaddr.isValid(address)) {
    return null;
  }
  return ipaddr.process(address).toString();
}

function getResponseCharset(response) {
  const contentType = response.headers['content-type'];
  const value = Array.isArray(contentType) ? contentType[0] : contentType;
  const charset = typeof value === 'string'
    ? /(?:^|;)\s*charset\s*=\s*["']?([^;"'\s]+)/i.exec(value)?.[1]
    : undefined;
  return charset || 'utf-8';
}

function decodeBody(bytes, response) {
  try {
    return new TextDecoder(getResponseCharset(response)).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function safeErrorCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]{2,64}$/.test(error.code)
    ? error.code
    : 'ERR_OUTBOUND_TRANSPORT';
}

function validateRequestDetails(requestDetails) {
  if (!requestDetails || typeof requestDetails !== 'object') {
    throw new TypeError('Request details are required.');
  }
  const method = requestDetails.method;
  if (typeof method !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(method)) {
    throw new TypeError('Request method must be a valid HTTP token.');
  }
}

/**
 * Sends one request to the first selected, validated address (or to the
 * validated subset matching Node's requested address family). The custom
 * lookup never calls DNS. No retry or redirect is performed.
 */
export function sendPinnedHttpRequest(destination, requestDetails, {
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  maxResponseBytes = MAX_RESPONSE_BODY_BYTES,
  httpRequest = http.request,
  httpsRequest = https.request,
} = {}) {
  const url = getUrlParts(destination);
  validateRequestDetails(requestDetails);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError('timeoutMs must be a positive safe integer.');
  }
  if (
    !Number.isSafeInteger(maxResponseBytes)
    || maxResponseBytes < 0
    || maxResponseBytes > MAX_RESPONSE_BODY_BYTES
  ) {
    throw new TypeError(`maxResponseBytes must be between 0 and ${MAX_RESPONSE_BODY_BYTES}.`);
  }

  const requestBody = normalizeBody(requestDetails.body);
  const headers = normalizeHeaders(requestDetails.headers, requestBody.length, destination);
  const isTls = destination.protocol === 'https:';
  const isIpLiteral = isIP(destination.hostname) !== 0;
  const pinnedLookup = createPinnedLookup(destination);
  const initialCandidate = chooseCandidate(destination.addresses);
  const requestHostname = isIpLiteral ? initialCandidate.connectAddress : destination.hostname;
  const approvedPeers = new Set(destination.addresses.map(
    (candidate) => normalizePeerAddress(candidate.connectAddress),
  ));

  const options = {
    protocol: destination.protocol,
    hostname: requestHostname,
    port: destination.port,
    method: requestDetails.method,
    path: `${url.pathname}${url.search}`,
    headers,
    agent: false,
    lookup: pinnedLookup,
    maxHeaderSize: 16 * 1024,
  };

  if (isTls) {
    options.rejectUnauthorized = true;
    options.checkServerIdentity = (_servername, certificate) => (
      tls.checkServerIdentity(destination.hostname, certificate)
    );
    if (!isIpLiteral) {
      options.servername = destination.hostname;
    }
  }

  return new Promise((resolve) => {
    const startedAt = performance.now();
    let request;
    let response;
    let timer;
    let settled = false;
    let timedOut = false;
    const retainedChunks = [];
    let retainedBytes = 0;
    let responseBytesReceived = 0;
    let responseBodyTruncated = false;

    const responseFields = () => ({
      statusCode: response?.statusCode ?? null,
      responseBody: response ? decodeBody(Buffer.concat(retainedChunks, retainedBytes), response) : null,
      responseBytesReceived,
      responseBodyTruncated,
    });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, durationMs: Math.max(0, Math.round(performance.now() - startedAt)) });
    };

    const handleError = (error) => {
      if (timedOut) {
        finish({
          kind: 'timeout',
          ...responseFields(),
          errorCode: 'ETIMEDOUT',
        });
        return;
      }
      finish({
        kind: 'transport_error',
        ...responseFields(),
        errorCode: safeErrorCode(error),
      });
    };

    const handleResponse = (incomingResponse) => {
      response = incomingResponse;
      response.on('data', (chunk) => {
        if (settled) return;
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        responseBytesReceived = Math.min(
          Number.MAX_SAFE_INTEGER,
          responseBytesReceived + bytes.length,
        );
        const remaining = maxResponseBytes - retainedBytes;
        const keepLength = Math.max(0, Math.min(remaining, bytes.length));
        if (keepLength > 0) {
          // Copy only the retained prefix; subarray alone could retain the full
          // much-larger socket chunk in memory.
          retainedChunks.push(Buffer.from(bytes.subarray(0, keepLength)));
          retainedBytes += keepLength;
        }
        if (keepLength < bytes.length) {
          responseBodyTruncated = true;
        }
      });

      response.once('aborted', () => handleError(transportError('ECONNRESET')));
      response.once('error', handleError);
      response.once('end', () => {
        finish({
          kind: 'http_response',
          ...responseFields(),
          errorCode: null,
        });
      });
      // The data listener drains the response while retaining at most the cap.
    };

    timer = setTimeout(() => {
      timedOut = true;
      request?.destroy(transportError('ETIMEDOUT'));
      finish({
        kind: 'timeout',
        ...responseFields(),
        errorCode: 'ETIMEDOUT',
      });
    }, timeoutMs);

    try {
      request = (isTls ? httpsRequest : httpRequest)(options, handleResponse);
      request.once('error', handleError);
      request.once('socket', (socket) => {
        const readyEvent = isTls ? 'secureConnect' : 'connect';
        const alreadyReady = isTls
          ? !socket.secureConnecting && socket.authorized !== undefined
          : !socket.connecting;

        const verifyPeerAndSend = () => {
          if (settled) return;
          const peerAddress = normalizePeerAddress(socket.remoteAddress);
          if (!peerAddress || !approvedPeers.has(peerAddress) || (isTls && socket.authorized !== true)) {
            const error = transportError('ERR_UNAPPROVED_PEER');
            request.destroy(error);
            finish({
              kind: 'transport_error',
              statusCode: null,
              responseBody: null,
              responseBodyTruncated: false,
              errorCode: error.code,
            });
            return;
          }

          request.end(requestBody);
        };

        if (alreadyReady) {
          queueMicrotask(verifyPeerAndSend);
        } else {
          socket.once(readyEvent, verifyPeerAndSend);
        }
      });
    } catch (error) {
      finish({
        kind: 'transport_error',
        ...responseFields(),
        errorCode: safeErrorCode(error),
      });
    }
  });
}
