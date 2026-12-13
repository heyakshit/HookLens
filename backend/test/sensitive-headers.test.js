import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import test from 'node:test';
import { createEventsRouter } from '../src/routes/events.routes.js';
import { createWebhooksRouter } from '../src/routes/webhooks.routes.js';
import { isSensitiveHeader, redactSensitiveHeaders } from '../src/lib/sensitive-headers.js';
import { prepareReplayHeaders, validateReplacementHeaders } from '../src/lib/replay-headers.js';

const EVENT_ID = 'f94c39c2-8f5a-4dcb-96e8-a8292e9f3c14';
const INBOX_ID = 'a94c39c2-8f5a-4dcb-96e8-a8292e9f3c14';
const RECEIVING_TOKEN = 'synthetic-receiver-token';
const SENSITIVE_VALUES = {
  'X-HookLens-Token': 'synthetic-hooklens-token',
  'X-Webhook-Secret': 'synthetic-webhook-secret',
  'X-Partner-API-Key': 'synthetic-api-key',
  'X-Provider-Signature': 'synthetic-signature',
  'X-Session-Token': 'synthetic-session-token',
};
const SAFE_HEADERS = {
  'X-Request-ID': 'request-123',
  'Content-Type': 'application/json',
};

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

function send(server, { method = 'GET', path, headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port: server.address().port,
      method,
      path,
      headers: {
        ...headers,
        ...(body ? { 'content-length': Buffer.byteLength(body) } : {}),
      },
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.once('error', reject);
    request.end(body);
  });
}

function assertRedacted(headers) {
  for (const name of Object.keys(SENSITIVE_VALUES)) {
    const storedName = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    assert.ok(storedName, `${name} should be present`);
    assert.equal(headers[storedName], '[REDACTED]', `${name} should be redacted`);
  }
  const requestIdName = Object.keys(headers).find((candidate) => candidate.toLowerCase() === 'x-request-id');
  assert.equal(headers[requestIdName], SAFE_HEADERS['X-Request-ID']);
}

test('shared policy identifies custom secret, token, API-key, and signature headers', () => {
  for (const name of Object.keys(SENSITIVE_VALUES)) assert.equal(isSensitiveHeader(name), true, name);
  assert.equal(isSensitiveHeader('X-Request-ID'), false);
  assert.deepEqual(redactSensitiveHeaders({ ...SENSITIVE_VALUES, ...SAFE_HEADERS }), {
    ...Object.fromEntries(Object.keys(SENSITIVE_VALUES).map((name) => [name, '[REDACTED]'])),
    ...SAFE_HEADERS,
  });
});

test('incoming capture stores and returns redacted credentials while preserving raw bytes', async () => {
  const rawPayload = Buffer.from('{"event":"created"}');
  let storedEvent;
  const prismaClient = {
    webhookInbox: { findUnique: async () => ({ id: INBOX_ID }) },
    webhookEvent: {
      async create({ data }) {
        storedEvent = data;
        return {
          id: EVENT_ID,
          ...data,
          receivedAt: new Date('2026-12-13T12:00:00.000Z'),
        };
      },
    },
  };
  const app = express();
  app.use(`/api/inboxes/:token/webhooks`, express.raw({ type: () => true, limit: '100kb' }));
  app.use('/api', createWebhooksRouter({ prismaClient }));
  const server = await startApp(app);

  try {
    const response = await send(server, {
      method: 'POST',
      path: `/api/inboxes/${RECEIVING_TOKEN}/webhooks`,
      headers: { ...SENSITIVE_VALUES, ...SAFE_HEADERS },
      body: rawPayload.toString('utf8'),
    });
    assert.equal(response.status, 201);
    assertRedacted(storedEvent.headers);
    assert.deepEqual(storedEvent.rawBody, rawPayload);

    const event = JSON.parse(response.body).event;
    assertRedacted(event.headers);
    assert.equal(Object.hasOwn(event, 'rawBody'), false);
    for (const value of Object.values(SENSITIVE_VALUES)) assert.equal(response.body.includes(value), false);
  } finally {
    await closeServer(server);
  }
});

test('event list and detail serialization redact the same headers and omit raw bytes', async () => {
  const record = {
    id: EVENT_ID,
    inboxId: INBOX_ID,
    method: 'POST',
    path: '/api/inboxes/:token/webhooks',
    contentType: 'application/json',
    headers: { ...SENSITIVE_VALUES, ...SAFE_HEADERS },
    body: { event: 'created' },
    rawBody: Buffer.from('{"event":"created"}'),
    receivedAt: new Date('2026-12-13T12:00:00.000Z'),
  };
  const prismaClient = {
    webhookEvent: {
      findMany: async () => [record],
      findUnique: async () => record,
    },
  };
  const app = express();
  app.use('/api/events', createEventsRouter({ prismaClient }));
  const server = await startApp(app);

  try {
    const listResponse = await send(server, { path: '/api/events' });
    assert.equal(listResponse.status, 200);
    const listEvent = JSON.parse(listResponse.body).events[0];
    assertRedacted(listEvent.headers);
    assert.equal(Object.hasOwn(listEvent, 'rawBody'), false);

    const detailResponse = await send(server, { path: `/api/events/${EVENT_ID}` });
    assert.equal(detailResponse.status, 200);
    const detailEvent = JSON.parse(detailResponse.body).event;
    assertRedacted(detailEvent.headers);
    assert.equal(Object.hasOwn(detailEvent, 'rawBody'), false);
    for (const value of Object.values(SENSITIVE_VALUES)) {
      assert.equal(listResponse.body.includes(value), false);
      assert.equal(detailResponse.body.includes(value), false);
    }
  } finally {
    await closeServer(server);
  }
});

test('outbound replay drops custom credentials and placeholders but preserves safe headers and replacements', () => {
  const originalHeaders = {
    ...SENSITIVE_VALUES,
    ...SAFE_HEADERS,
    'X-Optional-Note': '[REDACTED]',
  };
  const outgoing = prepareReplayHeaders(originalHeaders, {
    Authorization: 'Bearer explicit-replacement',
    'X-API-Key': 'explicit-api-key',
  });

  for (const name of Object.keys(SENSITIVE_VALUES)) assert.equal(Object.hasOwn(outgoing, name.toLowerCase()), false);
  assert.equal(Object.hasOwn(outgoing, 'x-optional-note'), false);
  assert.equal(outgoing['x-request-id'], SAFE_HEADERS['X-Request-ID']);
  assert.equal(outgoing['content-type'], SAFE_HEADERS['Content-Type']);
  assert.equal(outgoing.authorization, 'Bearer explicit-replacement');
  assert.equal(outgoing['x-api-key'], 'explicit-api-key');
  assert.throws(
    () => validateReplacementHeaders({ authorization: '[REDACTED]' }),
    /invalid HTTP characters/,
  );
});
