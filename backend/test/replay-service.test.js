import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { ReplayStatus } from '../src/generated/prisma/enums.ts';
import { validateDestinationUrl } from '../src/lib/destination-url.js';
import { prepareReplayHeaders, validateReplacementHeaders } from '../src/lib/replay-headers.js';
import { sendPinnedHttpRequest } from '../src/lib/pinned-http-transport.js';
import { sanitizeDestinationUrl } from '../src/lib/sanitize-destination-url.js';
import { createReplayService, ReplayServiceError } from '../src/services/replay.service.js';

const EVENT_ID = 'f94c39c2-8f5a-4dcb-96e8-a8292e9f3c14';
const OTHER_EVENT_ID = 'a94c39c2-8f5a-4dcb-96e8-a8292e9f3c14';
const LOCAL_ENV = { NODE_ENV: 'development', ALLOW_LOCAL_REPLAY: 'true' };

function createService({ event, findEvent, validateDestination, sanitizeDestination, sendRequest, now } = {}) {
  const queries = [];
  const service = createReplayService({
    prismaClient: {
      webhookEvent: {
        async findUnique(query) {
          queries.push(query);
          return findEvent ? findEvent(query) : event;
        },
      },
    },
    validateDestination: validateDestination ?? (async () => ({ url: 'validated destination' })),
    sanitizeDestination: sanitizeDestination ?? (() => 'http://receiver.example/hook'),
    sendRequest: sendRequest ?? (async () => ({
      kind: 'http_response',
      statusCode: 200,
      responseBody: 'ok',
      responseBodyTruncated: false,
      durationMs: 1,
      errorCode: null,
    })),
    now: now ?? (() => new Date('2026-12-12T10:00:00.000Z')),
  });
  return { service, queries };
}

function validInput(overrides = {}) {
  return {
    eventId: EVENT_ID,
    destinationUrl: 'http://receiver.example/hook',
    ...overrides,
  };
}

test('loads only the authoritative event fields and passes the stored raw bytes to transport', async () => {
  const rawBody = Buffer.from([0x00, 0x80, 0xff, 0x7b, 0x7d]);
  const event = {
    id: EVENT_ID,
    method: 'PATCH',
    headers: { 'content-type': 'application/octet-stream' },
    rawBody,
    body: { parsed: 'must not be used' },
  };
  let sentRequest;
  let validatedUrl;
  const validatedDestination = Object.freeze({ marker: 'validated' });
  const { service, queries } = createService({
    event,
    validateDestination: async (url) => {
      validatedUrl = url;
      return validatedDestination;
    },
    sendRequest: async (destination, request) => {
      assert.equal(destination, validatedDestination);
      sentRequest = request;
      return { kind: 'http_response', statusCode: 201, responseBody: 'created', durationMs: 4 };
    },
  });

  const result = await service.executeReplay(validInput());
  assert.equal(validatedUrl, 'http://receiver.example/hook');
  assert.deepEqual(queries, [{
    where: { id: EVENT_ID },
    select: { id: true, method: true, headers: true, rawBody: true },
  }]);
  assert.equal(sentRequest.method, 'PATCH');
  assert.equal(sentRequest.headers['content-type'], 'application/octet-stream');
  assert.ok(Buffer.isBuffer(sentRequest.body));
  assert.deepEqual(sentRequest.body, rawBody);
  assert.notEqual(sentRequest.body, rawBody);
  assert.equal(result.status, ReplayStatus.SUCCEEDED);
  assert.equal(result.httpStatus, 201);
  assert.equal(Object.hasOwn(result, 'rawBody'), false);
  assert.equal(Object.hasOwn(result, 'requestBody'), false);
});

test('rejects caller-supplied body and rawBody fields before querying the database', async () => {
  const { service, queries } = createService({ event: { id: EVENT_ID, method: 'POST', rawBody: Buffer.alloc(0), headers: {} } });
  for (const key of ['body', 'rawBody']) {
    await assert.rejects(
      service.executeReplay(validInput({ [key]: Buffer.from('attacker supplied') })),
      (error) => error instanceof ReplayServiceError && error.status === 400,
    );
  }
  assert.equal(queries.length, 0);
});

test('returns the established not-found response for malformed and unknown event IDs', async () => {
  let queryCount = 0;
  const { service } = createService({
    findEvent: async () => {
      queryCount += 1;
      return null;
    },
  });
  await assert.rejects(
    service.executeReplay(validInput({ eventId: 'not-a-uuid' })),
    (error) => error.code === 'WEBHOOK_EVENT_NOT_FOUND' && error.status === 404,
  );
  assert.equal(queryCount, 0);
  await assert.rejects(
    service.executeReplay(validInput({ eventId: OTHER_EVENT_ID })),
    (error) => error.code === 'WEBHOOK_EVENT_NOT_FOUND' && error.status === 404,
  );
  assert.equal(queryCount, 1);
});

test('preserves original JSON, text, empty, and binary request bytes and methods', async () => {
  const cases = [
    { method: 'POST', rawBody: Buffer.from('{"hello":"world"}'), type: 'application/json' },
    { method: 'PUT', rawBody: Buffer.from('plain text'), type: 'text/plain' },
    { method: 'PATCH', rawBody: Buffer.alloc(0), type: 'application/json' },
    { method: 'DELETE', rawBody: Buffer.from([0x00, 0xfe, 0x80, 0x41]), type: 'application/octet-stream' },
  ];
  const received = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      received.push({
        method: request.method,
        rawBody: Buffer.concat(chunks),
        contentType: request.headers['content-type'],
      });
      response.writeHead(204);
      response.end();
    });
  });
  const address = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address()));
  });

  try {
    for (let index = 0; index < cases.length; index += 1) {
      const replayEvent = {
        id: EVENT_ID,
        method: cases[index].method,
        headers: { 'content-type': cases[index].type, accept: 'application/json' },
        rawBody: cases[index].rawBody,
        body: { parsed: 'not authoritative' },
      };
      const { service } = createService({
        event: replayEvent,
        validateDestination: (url) => validateDestinationUrl(url, { env: LOCAL_ENV }),
        sendRequest: sendPinnedHttpRequest,
      });
      const result = await service.executeReplay({
        eventId: EVENT_ID,
        destinationUrl: `http://127.0.0.1:${address.port}/replay`,
      });
      assert.equal(result.status, ReplayStatus.SUCCEEDED);
      assert.equal(result.httpStatus, 204);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  assert.deepEqual(received.map(({ method }) => method), ['POST', 'PUT', 'PATCH', 'DELETE']);
  assert.deepEqual(received.map(({ rawBody }) => rawBody), cases.map(({ rawBody }) => rawBody));
  assert.deepEqual(received.map(({ contentType }) => contentType), cases.map(({ type }) => type));
});

test('prepares once and reuses the same validated destination without a second DNS lookup', async () => {
  let dnsCalls = 0;
  let validatedDestination;
  let receivedHost;
  const server = createServer((request, response) => {
    receivedHost = request.headers.host;
    response.end('ok');
  });
  const address = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address()));
  });

  try {
    const service = createReplayService({
      prismaClient: {
        webhookEvent: {
          findUnique: async () => ({
            id: EVENT_ID,
            method: 'POST',
            headers: {},
            rawBody: Buffer.from('payload'),
          }),
        },
      },
      validateDestination: async (url) => {
        dnsCalls += 1;
        validatedDestination = await validateDestinationUrl(url, {
          env: LOCAL_ENV,
          resolveHost: async () => [{ address: '127.0.0.1', family: 4 }],
        });
        return validatedDestination;
      },
      sendRequest: (destination, request) => {
        assert.equal(destination, validatedDestination);
        return sendPinnedHttpRequest(destination, request);
      },
    });
    const prepared = await service.prepareReplay({
      eventId: EVENT_ID,
      destinationUrl: `http://localhost:${address.port}/hook`,
    });
    const preparedInfo = service.getPreparedReplayInfo(prepared);
    assert.equal(preparedInfo.destinationUrl, `http://localhost:${address.port}/hook`);
    const result = await service.executePreparedReplay(prepared);

    assert.equal(result.status, ReplayStatus.SUCCEEDED);
    assert.equal(dnsCalls, 1);
    assert.equal(receivedHost, `localhost:${address.port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('sanitizes sensitive query values and credential-like path segments for storage', async () => {
  const destination = await validateDestinationUrl(
    'https://example.test/hooks/token/path-token-value?api_key=api-secret&format=json&signature=sig-secret',
    {
      env: { NODE_ENV: 'production' },
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    },
  );
  const sanitized = sanitizeDestinationUrl(destination);

  assert.equal(sanitized, 'https://example.test/hooks/token/[REDACTED]?api_key=%5BREDACTED%5D&format=json&signature=%5BREDACTED%5D');
  assert.equal(sanitized.includes('path-token-value'), false);
  assert.equal(sanitized.includes('api-secret'), false);
  assert.equal(sanitized.includes('sig-secret'), false);
  assert.throws(() => sanitizeDestinationUrl({ url: destination.url }), /returned by validateDestinationUrl/);
});

test('filters unsafe original headers and preserves safe application headers', () => {
  const headers = prepareReplayHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'HookLens-test',
    Authorization: 'Bearer should-not-forward',
    Cookie: 'session=should-not-forward',
    'X-API-Key': '[REDACTED]',
    'X-Inbox-Token': 'receiving-token',
    'X-HookLens-Token': 'receiving-token',
    Host: 'attacker.example',
    'Content-Length': '999',
    Connection: 'keep-alive, x-private-hop',
    'Keep-Alive': 'timeout=5',
    'X-Private-Hop': 'nominated by Connection',
    'Proxy-Authorization': 'Basic proxy-secret',
    'Proxy-Example': 'no proxy headers',
    TE: 'trailers',
    Trailer: 'X-Final',
    'Transfer-Encoding': 'chunked',
    Upgrade: 'websocket',
    Expect: '100-continue',
    'Accept-Encoding': 'gzip',
    'X-Redacted-Value': '[REDACTED]',
    'X-App-Header': 'preserved',
  }, {});

  assert.deepEqual(headers, {
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'HookLens-test',
    'x-app-header': 'preserved',
  });
});

test('validates replacement names case-insensitively and overrides credentials once', () => {
  const replacementHeaders = validateReplacementHeaders({
    Authorization: 'Bearer new-secret',
    'X-API-Key': 'new-api-secret',
  });
  assert.deepEqual(replacementHeaders, {
    authorization: 'Bearer new-secret',
    'x-api-key': 'new-api-secret',
  });

  const result = prepareReplayHeaders({
    authorization: '[REDACTED]',
    'x-api-key': '[REDACTED]',
    Accept: 'application/json',
  }, replacementHeaders);
  assert.deepEqual(result, {
    accept: 'application/json',
    authorization: 'Bearer new-secret',
    'x-api-key': 'new-api-secret',
  });
  assert.equal(Object.keys(result).filter((name) => name === 'authorization').length, 1);
});

test('rejects unsupported, duplicate, and invalid replacement headers without echoing values', () => {
  const unsafeValue = 'do-not-show\r\nX-Injected: yes';
  const cases = [
    { headers: { cookie: 'secret-value' }, code: 'UNSUPPORTED_REPLACEMENT_HEADER', value: 'secret-value' },
    { headers: { Authorization: 'first', authorization: 'second-secret' }, code: 'DUPLICATE_REPLACEMENT_HEADER', value: 'second-secret' },
    { headers: { authorization: unsafeValue }, code: 'INVALID_REPLACEMENT_HEADER_VALUE', value: 'X-Injected' },
    { headers: { 'x-api-key': 42 }, code: 'INVALID_REPLACEMENT_HEADER_VALUE', value: '42' },
  ];
  for (const { headers, code, value } of cases) {
    assert.throws(() => validateReplacementHeaders(headers), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.message.includes(value), false);
      return true;
    });
  }
});

test('maps destination validation errors to a safe service error', async () => {
  const event = { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.from('x') };
  const { service } = createService({
    event,
    validateDestination: async () => {
      throw new Error('DNS lookup for secret.example failed with internal details');
    },
    sendRequest: async () => assert.fail('transport must not be called'),
  });
  await assert.rejects(service.executeReplay(validInput()), (error) => {
    assert.equal(error.code, 'INVALID_DESTINATION');
    assert.equal(error.message, 'Destination URL is invalid or not allowed.');
    assert.equal(error.message.includes('secret.example'), false);
    return true;
  });
});

test('uses the existing validator rules for malformed, private, and localhost destinations', async () => {
  const event = { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.alloc(0) };
  const cases = [
    {
      url: 'file:///etc/passwd',
      validate: (url) => validateDestinationUrl(url, { env: { NODE_ENV: 'production' } }),
    },
    {
      url: 'http://private.example/hook',
      validate: (url) => validateDestinationUrl(url, {
        env: { NODE_ENV: 'production' },
        resolveHost: async () => [{ address: '10.0.0.5', family: 4 }],
      }),
    },
    {
      url: 'http://127.0.0.1:6000/inspect',
      validate: (url) => validateDestinationUrl(url, { env: { NODE_ENV: 'production', ALLOW_LOCAL_REPLAY: 'true' } }),
    },
  ];
  for (const { url, validate } of cases) {
    const { service } = createService({
      event,
      validateDestination: validate,
      sendRequest: async () => assert.fail('invalid destination must not be sent'),
    });
    await assert.rejects(service.executeReplay(validInput({ destinationUrl: url })), (error) => (
      error instanceof ReplayServiceError
      && error.code === 'INVALID_DESTINATION'
      && !error.message.includes('private.example')
    ));
  }

  const enabledLocalDestination = await validateDestinationUrl('http://127.0.0.1:6000/inspect', { env: LOCAL_ENV });
  assert.equal(enabledLocalDestination.hostname, '127.0.0.1');
});

test('classifies HTTP statuses, transport failures, and timeouts with stable result fields', async () => {
  const event = { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.alloc(0) };
  const cases = [
    { transport: { kind: 'http_response', statusCode: 200 }, expected: ReplayStatus.SUCCEEDED },
    { transport: { kind: 'http_response', statusCode: 201 }, expected: ReplayStatus.SUCCEEDED },
    { transport: { kind: 'http_response', statusCode: 204 }, expected: ReplayStatus.SUCCEEDED },
    { transport: { kind: 'http_response', statusCode: 400 }, expected: ReplayStatus.HTTP_ERROR },
    { transport: { kind: 'http_response', statusCode: 401 }, expected: ReplayStatus.HTTP_ERROR },
    { transport: { kind: 'http_response', statusCode: 404 }, expected: ReplayStatus.HTTP_ERROR },
    { transport: { kind: 'http_response', statusCode: 500 }, expected: ReplayStatus.HTTP_ERROR },
    { transport: { kind: 'transport_error', errorCode: 'ECONNREFUSED' }, expected: ReplayStatus.TRANSPORT_ERROR },
    { transport: { kind: 'timeout', errorCode: 'ETIMEDOUT' }, expected: ReplayStatus.TIMED_OUT },
  ];

  for (const { transport, expected } of cases) {
    const { service } = createService({ event, sendRequest: async () => transport });
    const result = await service.executeReplay(validInput());
    assert.equal(result.status, expected);
    assert.equal(result.httpStatus, transport.statusCode ?? null);
    assert.equal(result.startedAt, '2026-12-12T10:00:00.000Z');
    assert.equal(result.completedAt, '2026-12-12T10:00:00.000Z');
    assert.equal(Object.hasOwn(result, 'stack'), false);
    assert.equal(Object.hasOwn(result, 'destination'), false);
    assert.equal(Object.hasOwn(result, 'headers'), false);
  }
});

test('classifies a real local connection failure and timeout from the pinned transport', async () => {
  const event = { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.alloc(0) };
  const probe = createServer();
  const closedAddress = await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => resolve(probe.address()));
  });
  await new Promise((resolve) => probe.close(resolve));

  const connectionFailureService = createReplayService({
    prismaClient: { webhookEvent: { findUnique: async () => event } },
    validateDestination: (url) => validateDestinationUrl(url, { env: LOCAL_ENV }),
    sendRequest: sendPinnedHttpRequest,
  });
  const connectionFailure = await connectionFailureService.executeReplay({
    eventId: EVENT_ID,
    destinationUrl: `http://127.0.0.1:${closedAddress.port}/closed`,
  });
  assert.equal(connectionFailure.status, ReplayStatus.TRANSPORT_ERROR);
  assert.equal(connectionFailure.httpStatus, null);

  const slowServer = createServer((_request, response) => {
    response.writeHead(200);
    response.write('waiting');
    response.on('close', () => {});
  });
  const slowAddress = await new Promise((resolve, reject) => {
    slowServer.once('error', reject);
    slowServer.listen(0, '127.0.0.1', () => resolve(slowServer.address()));
  });
  try {
    const timeoutService = createReplayService({
      prismaClient: { webhookEvent: { findUnique: async () => event } },
      validateDestination: (url) => validateDestinationUrl(url, { env: LOCAL_ENV }),
      sendRequest: (destination, request) => sendPinnedHttpRequest(destination, request, { timeoutMs: 80 }),
    });
    const timeout = await timeoutService.executeReplay({
      eventId: EVENT_ID,
      destinationUrl: `http://127.0.0.1:${slowAddress.port}/slow`,
    });
    assert.equal(timeout.status, ReplayStatus.TIMED_OUT);
    assert.equal(timeout.httpStatus, 200);
  } finally {
    await new Promise((resolve) => slowServer.close(resolve));
  }
});

test('preserves truncation metadata and removes replacement credentials from results', async () => {
  const event = { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.from('private request') };
  const { service } = createService({
    event,
    sendRequest: async () => ({
      kind: 'http_response',
      statusCode: 401,
      responseBody: 'Echoed Bearer very-secret-token; and very-secret-api-key',
      responseBodyTruncated: true,
      durationMs: 12,
    }),
  });
  const result = await service.executeReplay(validInput({
    replacementHeaders: {
      authorization: 'Bearer very-secret-token',
      'x-api-key': 'very-secret-api-key',
    },
  }));

  assert.equal(result.status, ReplayStatus.HTTP_ERROR);
  assert.equal(result.responseBody, 'Echoed [REDACTED]; and [REDACTED]');
  assert.equal(result.responseBodyTruncated, true);
  assert.equal(result.durationMs, 12);
  assert.equal(JSON.stringify(result).includes('very-secret-token'), false);
  assert.equal(JSON.stringify(result).includes('very-secret-api-key'), false);
  assert.equal(JSON.stringify(result).includes('private request'), false);
  assert.equal(Object.hasOwn(result, 'rawBody'), false);
});

test('keeps sanitized response text within the persisted character limit', async () => {
  const { service } = createService({
    event: { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.alloc(0) },
    sendRequest: async () => ({
      kind: 'http_response',
      statusCode: 200,
      responseBody: 'a'.repeat(16_384),
      responseBodyTruncated: false,
      durationMs: 1,
    }),
  });
  const result = await service.executeReplay(validInput({
    replacementHeaders: { 'x-api-key': 'a' },
  }));

  assert.equal([...result.responseBody].length, 16_384);
  assert.equal(result.responseBodyTruncated, true);
});

test('redacts JSON-escaped, encoded, and decoded Basic-auth credential echoes', async () => {
  const authorization = 'Bearer quote"token';
  const apiKey = 'api/key-secret';
  const basicAuth = `Basic ${Buffer.from('alice:password-secret').toString('base64')}`;
  const echoedBody = JSON.stringify({
    authorization,
    authorizationToken: 'quote"token',
    apiKey: Buffer.from(apiKey).toString('base64'),
    basicUser: 'alice',
    basicPassword: 'password-secret',
  }).replace(apiKey, 'api\\/key-secret');
  const { service } = createService({
    event: { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.alloc(0) },
    sendRequest: async () => ({
      kind: 'http_response',
      statusCode: 200,
      responseBody: echoedBody,
      responseBodyTruncated: false,
      durationMs: 1,
    }),
  });
  const result = await service.executeReplay(validInput({
    replacementHeaders: {
      authorization,
      'x-api-key': apiKey,
    },
  }));

  assert.equal(result.responseBody.includes(authorization), false);
  assert.equal(result.responseBody.includes('quote\\"token'), false);
  assert.equal(result.responseBody.includes(Buffer.from(apiKey).toString('base64')), false);
  assert.equal(result.responseBody.includes('api\\/key-secret'), false);

  // Basic auth uses the same replacement interface, and its decoded pieces
  // must not appear if the downstream response echoes them independently.
  const basicService = createService({
    event: { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.alloc(0) },
    sendRequest: async () => ({ kind: 'http_response', statusCode: 200, responseBody: echoedBody }),
  }).service;
  const basicResult = await basicService.executeReplay(validInput({
    replacementHeaders: { Authorization: basicAuth },
  }));
  assert.equal(basicResult.responseBody.includes(basicAuth), false);
  assert.equal(basicResult.responseBody.includes('alice'), false);
  assert.equal(basicResult.responseBody.includes('password-secret'), false);
});

test('wraps unexpected transport exceptions without exposing their messages', async () => {
  const { service } = createService({
    event: { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.alloc(0) },
    sendRequest: async () => { throw new Error('transport saw Bearer secret-value'); },
  });
  await assert.rejects(service.executeReplay(validInput({
    replacementHeaders: { authorization: 'Bearer secret-value' },
  })), (error) => {
    assert.equal(error.code, 'REPLAY_TRANSPORT_FAILED');
    assert.equal(error.status, 500);
    assert.equal(error.message, 'Replay transport could not be started.');
    assert.equal(error.message.includes('secret-value'), false);
    assert.equal(error.message.includes('transport saw'), false);
    return true;
  });
});

