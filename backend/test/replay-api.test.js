import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import test from 'node:test';
import { createReplayAuthMiddleware } from '../src/middleware/replay-auth.middleware.js';
import { validateReplacementHeaders } from '../src/lib/replay-headers.js';
import { getServerBinding } from '../src/lib/server-binding.js';
import { createReplaysRouter } from '../src/routes/replays.routes.js';

const TOKEN = 'local-development-replay-token-0123456789';
const EVENT_ID = 'f94c39c2-8f5a-4dcb-96e8-a8292e9f3c14';

test('server binding defaults to IPv4 loopback and requires explicit deployment settings', () => {
  assert.deepEqual(getServerBinding({}), { host: '127.0.0.1' });
  assert.deepEqual(getServerBinding({ API_LOCAL_ONLY: 'true', API_HOST: '0.0.0.0' }), { host: '127.0.0.1' });
  assert.throws(() => getServerBinding({ API_LOCAL_ONLY: 'false' }), /API_HOST must be set/);
  assert.deepEqual(getServerBinding({ API_LOCAL_ONLY: 'false', API_HOST: '0.0.0.0' }), { host: '0.0.0.0' });
  assert.throws(() => getServerBinding({ API_LOCAL_ONLY: 'sometimes' }), /must be true or false/);
});

async function startApp(app) {
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

async function closeServer(server) {
  await new Promise((resolve) => server.close(resolve));
}

function postJson(server, { path = `/api/events/${EVENT_ID}/replays`, token, body, rawBody } = {}) {
  const address = server.address();
  const payload = rawBody ?? (body === undefined ? '' : JSON.stringify(body));
  const headers = {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  };
  if (token !== undefined) headers.authorization = token;

  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port: address.port,
      path,
      method: 'POST',
      headers,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.once('error', reject);
    request.end(payload);
  });
}

function makeApp({ authenticate, replayAttemptService } = {}) {
  const app = express();
  app.use('/api', createReplaysRouter({ authenticate, replayAttemptService }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({
      status: 'error',
      message: error.status >= 500 ? 'Internal server error' : error.message,
    });
  });
  return app;
}

test('bearer authentication rejects missing and invalid credentials and accepts a valid token', async () => {
  let nextCount = 0;
  const middleware = createReplayAuthMiddleware({ getExpectedToken: () => TOKEN });
  const runMiddleware = async (authorization) => {
    const result = { status: null, body: null, headers: {} };
    const req = { get: () => authorization };
    const res = {
      set(name, value) { result.headers[name.toLowerCase()] = value; return this; },
      status(status) { result.status = status; return this; },
      json(body) { result.body = body; return this; },
    };
    middleware(req, res, () => { nextCount += 1; });
    return result;
  };

  const missing = await runMiddleware(undefined);
  assert.equal(missing.status, 401);
  assert.equal(missing.headers['www-authenticate'], 'Bearer');
  const invalid = await runMiddleware('Bearer wrong-token');
  assert.equal(invalid.status, 401);
  const valid = await runMiddleware(`Bearer ${TOKEN}`);
  assert.equal(valid.status, null);
  assert.equal(nextCount, 1);

  const unconfigured = createReplayAuthMiddleware({ getExpectedToken: () => undefined });
  const unavailable = { status: null, body: null };
  unconfigured({ get: () => `Bearer ${TOKEN}` }, {
    status(status) { unavailable.status = status; return this; },
    json(body) { unavailable.body = body; return this; },
  }, () => assert.fail('unconfigured replay auth must fail closed'));
  assert.equal(unavailable.status, 503);
  assert.equal(JSON.stringify([missing, invalid, unavailable]).includes(TOKEN), false);
});

test('authenticates before request parsing and before replay/event lookup', async () => {
  let serviceCalls = 0;
  const app = makeApp({
    authenticate: createReplayAuthMiddleware({ getExpectedToken: () => TOKEN }),
    replayAttemptService: {
      async executeReplayAttempt(input) {
        serviceCalls += 1;
        validateReplacementHeaders(input.replacementHeaders);
        return {
          id: 'attempt-id',
          eventId: input.eventId,
          status: 'SUCCEEDED',
          httpStatus: 200,
          responseBody: 'ok',
          responseBodyTruncated: false,
          durationMs: 1,
          errorCode: null,
          startedAt: '2026-12-13T10:00:00.000Z',
          completedAt: '2026-12-13T10:00:00.001Z',
        };
      },
    },
  });
  const server = await startApp(app);
  try {
    const deniedMalformedJson = await postJson(server, { rawBody: '{malformed' });
    assert.equal(deniedMalformedJson.status, 401);
    assert.equal(serviceCalls, 0);

    const invalidToken = await postJson(server, {
      token: 'Bearer wrong-token',
      body: { destinationUrl: 'http://example.test/' },
    });
    assert.equal(invalidToken.status, 401);
    assert.equal(serviceCalls, 0);

    const valid = await postJson(server, {
      token: `Bearer ${TOKEN}`,
      body: {
        destinationUrl: 'https://example.test/hook',
        replacementHeaders: { Authorization: 'Bearer temporary-secret' },
      },
    });
    assert.equal(valid.status, 201);
    assert.deepEqual(JSON.parse(valid.body), {
      attempt: {
        id: 'attempt-id',
        eventId: EVENT_ID,
        status: 'SUCCEEDED',
        httpStatus: 200,
        responseBody: 'ok',
        responseBodyTruncated: false,
        durationMs: 1,
        errorCode: null,
        startedAt: '2026-12-13T10:00:00.000Z',
        completedAt: '2026-12-13T10:00:00.001Z',
      },
    });
    assert.equal(valid.body.includes('temporary-secret'), false);
    assert.equal(serviceCalls, 1);
  } finally {
    await closeServer(server);
  }
});

test('rejects missing destination, unknown fields, payload overrides, and invalid replacements', async () => {
  let serviceCalls = 0;
  const app = makeApp({
    authenticate: createReplayAuthMiddleware({ getExpectedToken: () => TOKEN }),
    replayAttemptService: {
      async executeReplayAttempt(input) {
        serviceCalls += 1;
        validateReplacementHeaders(input.replacementHeaders);
        return { id: 'attempt' };
      },
    },
  });
  const server = await startApp(app);
  try {
    const invalidBodies = [
      {},
      { replacementHeaders: {} },
      { destinationUrl: 'https://example.test', unexpected: true },
      { destinationUrl: 'https://example.test', body: 'caller payload' },
      { destinationUrl: 'https://example.test', rawBody: 'caller payload' },
      { destinationUrl: 'https://example.test', replacementHeaders: { cookie: 'secret' } },
      { destinationUrl: 'https://example.test', replacementHeaders: { authorization: 'bad\r\nX-Injected: yes' } },
      { destinationUrl: 'https://example.test', replacementHeaders: null },
    ];

    for (const body of invalidBodies) {
      const response = await postJson(server, { token: `Bearer ${TOKEN}`, body });
      assert.equal(response.status, 400);
    }
    assert.equal(serviceCalls, 0);
  } finally {
    await closeServer(server);
  }
});

test('applies the 8 KB replay-specific JSON limit before the general parser', async () => {
  let serviceCalls = 0;
  const app = makeApp({
    authenticate: createReplayAuthMiddleware({ getExpectedToken: () => TOKEN }),
    replayAttemptService: {
      async executeReplayAttempt() { serviceCalls += 1; return { id: 'attempt' }; },
    },
  });
  const server = await startApp(app);
  try {
    const oversized = JSON.stringify({
      destinationUrl: 'https://example.test/hook',
      note: 'x'.repeat(9_000),
    });
    const response = await postJson(server, {
      token: `Bearer ${TOKEN}`,
      rawBody: oversized,
    });
    assert.equal(response.status, 413);
    assert.equal(serviceCalls, 0);
  } finally {
    await closeServer(server);
  }
});
