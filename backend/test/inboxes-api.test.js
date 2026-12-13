import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import http from 'node:http';
import test from 'node:test';
import { hashInboxToken, generateInboxToken } from '../src/lib/inbox-token.js';
import { buildWebhookUrl, getWebhookBaseUrl } from '../src/lib/webhook-url.js';
import { createDashboardAuth } from '../src/middleware/dashboard-auth.middleware.js';
import { createInternalReplayAuthMiddleware } from '../src/middleware/replay-auth.middleware.js';
import { createDashboardRouter } from '../src/routes/dashboard.routes.js';
import { createEventsRouter } from '../src/routes/events.routes.js';
import { createWebhooksRouter } from '../src/routes/webhooks.routes.js';

const PASSWORD = 'test-dashboard-password-long-enough';
const SESSION_SECRET = 'test-dashboard-session-secret-with-at-least-32-bytes';
const ORIGIN = 'http://localhost:5173';

async function startServer(app) {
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

function request(server, { method = 'GET', path, headers = {}, body, rawBody } = {}) {
  const payload = rawBody ?? (body === undefined ? '' : JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: server.address().port,
      method,
      path,
      headers: {
        ...headers,
        ...(body === undefined && rawBody === undefined ? {} : {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        }),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.once('error', reject);
    req.end(payload);
  });
}

async function login(server) {
  const response = await request(server, {
    path: '/api/dashboard/login',
    method: 'POST',
    headers: { origin: ORIGIN },
    body: { password: PASSWORD },
  });
  assert.equal(response.status, 200);
  return response.headers['set-cookie'][0].split(';', 1)[0];
}

function makeFixture({ tokenFactory = generateInboxToken } = {}) {
  const inboxRecords = [];
  const eventRecords = [];
  const demoInboxId = randomUUID();
  inboxRecords.push({
    id: demoInboxId,
    name: 'DEMO',
    tokenHash: hashInboxToken('fixture-demo-token'),
    createdAt: new Date('2026-12-12T10:00:00.000Z'),
  });
  eventRecords.push({
    id: randomUUID(),
    inboxId: demoInboxId,
    method: 'POST',
    path: '/api/inboxes/:token/webhooks',
    contentType: 'application/json',
    headers: { 'content-type': 'application/json' },
    body: { event: 'demo.historical' },
    rawBody: Buffer.from('{"event":"demo.historical"}'),
    receivedAt: new Date('2026-12-12T10:01:00.000Z'),
  });
  const prismaClient = {
    webhookInbox: {
      async create({ data }) {
        if (inboxRecords.some((record) => record.tokenHash === data.tokenHash)) {
          throw Object.assign(new Error('unique token hash'), { code: 'P2002' });
        }
        const record = {
          id: randomUUID(),
          name: data.name,
          tokenHash: data.tokenHash,
          createdAt: new Date('2026-12-13T14:00:00.000Z'),
        };
        inboxRecords.push(record);
        return { id: record.id, name: record.name, createdAt: record.createdAt };
      },
      async findMany() {
        return [...inboxRecords].reverse().map(({ id, name, createdAt }) => ({ id, name, createdAt }));
      },
      async findUnique({ where }) {
        return inboxRecords.find((record) => record.tokenHash === where.tokenHash) ?? null;
      },
    },
    webhookEvent: {
      async create({ data }) {
        const record = {
          id: randomUUID(),
          ...data,
          receivedAt: new Date('2026-12-13T14:01:00.000Z'),
        };
        eventRecords.push(record);
        return record;
      },
      async findMany({ where }) {
        return eventRecords.filter((record) => !where?.inboxId || record.inboxId === where.inboxId);
      },
      async findUnique({ where }) {
        return eventRecords.find((record) => record.id === where.id) ?? null;
      },
    },
  };
  const auth = createDashboardAuth({
    password: PASSWORD,
    sessionSecret: SESSION_SECRET,
    dashboardOrigin: ORIGIN,
    replayAuth: createInternalReplayAuthMiddleware({ getExpectedToken: () => 'test-replay-token-0123456789-abcd' }),
  });
  const app = express();
  app.use('/api/inboxes/:token/webhooks', express.raw({ type: () => true, limit: '100kb' }));
  app.use('/api/dashboard', createDashboardRouter({
    auth,
    prismaClient,
    tokenFactory,
    webhookBaseUrlProvider: () => 'http://127.0.0.1:5000',
  }));
  app.use('/api', createWebhooksRouter({ prismaClient }));
  app.use('/api/events', createEventsRouter({ prismaClient }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({
      status: 'error',
      message: error.status >= 500 ? 'Internal server error' : error.message,
    });
  });

  return { app, inboxRecords, eventRecords };
}

test('generated inbox tokens are high-entropy URL-safe values and unique', () => {
  const tokens = new Set(Array.from({ length: 128 }, () => generateInboxToken()));
  assert.equal(tokens.size, 128);
  for (const token of tokens) assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(hashInboxToken('sample-token'), hashInboxToken('sample-token'));
  assert.match(hashInboxToken('sample-token'), /^[a-f0-9]{64}$/);
});

test('webhook URL uses configured backend port, bind address, and deployment override', () => {
  assert.equal(getWebhookBaseUrl({ PORT: '7100' }), 'http://127.0.0.1:7100');
  assert.equal(getWebhookBaseUrl({}), 'http://127.0.0.1:5000');
  assert.equal(
    buildWebhookUrl('generated-token', { PORT: '7100' }),
    'http://127.0.0.1:7100/api/inboxes/generated-token/webhooks',
  );
  assert.equal(
    buildWebhookUrl('token', { WEBHOOK_BASE_URL: 'https://hooks.example.test' }),
    'https://hooks.example.test/api/inboxes/token/webhooks',
  );
  assert.throws(() => getWebhookBaseUrl({ API_LOCAL_ONLY: 'false', API_HOST: '0.0.0.0' }), /WEBHOOK_BASE_URL/);
  assert.throws(() => getWebhookBaseUrl({ WEBHOOK_BASE_URL: 'javascript:alert(1)' }), /HTTP or HTTPS/);
});

test('authenticated inbox creation returns a one-time URL, stores only its hash, and captured events belong to that inbox', async () => {
  const token = generateInboxToken();
  const fixture = makeFixture({ tokenFactory: () => token });
  const server = await startServer(fixture.app);

  try {
    const cookie = await login(server);
    const created = await request(server, {
      path: '/api/dashboard/inboxes',
      method: 'POST',
      headers: { origin: ORIGIN, cookie },
      body: { name: 'Payments' },
    });
    assert.equal(created.status, 201);
    const inbox = JSON.parse(created.body).inbox;
    assert.equal(inbox.name, 'Payments');
    assert.equal(inbox.webhookUrl, `http://127.0.0.1:5000/api/inboxes/${token}/webhooks`);
    assert.equal(Object.hasOwn(inbox, 'token'), false);
    assert.equal(Object.hasOwn(inbox, 'tokenHash'), false);
    const storedInbox = fixture.inboxRecords.find((record) => record.id === inbox.id);
    assert.equal(storedInbox.tokenHash, hashInboxToken(token));
    assert.equal(JSON.stringify(storedInbox).includes(token), false);

    const capture = await request(server, {
      path: `/api/inboxes/${token}/webhooks`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      rawBody: JSON.stringify({ event: 'invoice.paid' }),
    });
    assert.equal(capture.status, 201);
    const event = JSON.parse(capture.body).event;
    assert.equal(event.inboxId, inbox.id);

    const filteredEvents = await request(server, { path: `/api/events?inboxId=${inbox.id}` });
    assert.equal(filteredEvents.status, 200);
    assert.equal(JSON.parse(filteredEvents.body).events[0].inboxId, inbox.id);
    const allEvents = await request(server, { path: '/api/events' });
    const allEventRecords = JSON.parse(allEvents.body).events;
    assert.ok(allEventRecords.some((eventRecord) => eventRecord.inboxId === inbox.id));
    assert.ok(allEventRecords.some((eventRecord) => eventRecord.body.event === 'demo.historical'));

    const listed = await request(server, {
      path: '/api/dashboard/inboxes',
      headers: { origin: ORIGIN, cookie },
    });
    assert.equal(listed.status, 200);
    assert.equal(JSON.stringify(JSON.parse(listed.body)).includes(token), false);
    assert.equal(JSON.stringify(JSON.parse(listed.body)).includes(storedInbox.tokenHash), false);
    assert.equal(JSON.parse(listed.body).inboxes[0].id, inbox.id);
    assert.ok(JSON.parse(listed.body).inboxes.some((existingInbox) => existingInbox.name === 'DEMO'));
  } finally {
    await closeServer(server);
  }
});

test('inbox creation requires authentication and retries token-hash collisions', async () => {
  let createCount = 0;
  const firstToken = 'collision-token';
  const secondToken = 'unique-token';
  const fixture = makeFixture({
    tokenFactory: () => {
      createCount += 1;
      return createCount === 1 ? firstToken : secondToken;
    },
  });
  fixture.inboxRecords.push({
    id: randomUUID(),
    name: 'Existing',
    tokenHash: hashInboxToken(firstToken),
    createdAt: new Date(),
  });
  const inboxCountBeforeRequest = fixture.inboxRecords.length;
  const server = await startServer(fixture.app);

  try {
    const unauthenticated = await request(server, {
      path: '/api/dashboard/inboxes',
      method: 'POST',
      headers: { origin: ORIGIN },
      body: { name: 'Must not be created' },
    });
    assert.equal(unauthenticated.status, 401);
    assert.equal(fixture.inboxRecords.length, inboxCountBeforeRequest);

    const cookie = await login(server);
    const created = await request(server, {
      path: '/api/dashboard/inboxes',
      method: 'POST',
      headers: { origin: ORIGIN, cookie },
      body: { name: 'New inbox' },
    });
    assert.equal(created.status, 201);
    assert.equal(createCount, 2);
    assert.match(JSON.parse(created.body).inbox.webhookUrl, /unique-token\/webhooks$/);
  } finally {
    await closeServer(server);
  }
});

test('event listing rejects invalid inbox filters', async () => {
  const fixture = makeFixture();
  const server = await startServer(fixture.app);
  try {
    const response = await request(server, { path: '/api/events?inboxId=not-a-uuid' });
    assert.equal(response.status, 400);
  } finally {
    await closeServer(server);
  }
});
