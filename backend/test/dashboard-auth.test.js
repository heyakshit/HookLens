import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import test from 'node:test';
import { createDashboardAuth } from '../src/middleware/dashboard-auth.middleware.js';
import { createInternalReplayAuthMiddleware, createReplayAuthMiddleware } from '../src/middleware/replay-auth.middleware.js';
import { createDashboardRouter } from '../src/routes/dashboard.routes.js';
import { createReplaysRouter } from '../src/routes/replays.routes.js';

const DASHBOARD_PASSWORD = 'a-local-test-password-long-enough';
const SESSION_SECRET = 'local-dashboard-session-secret-with-32-bytes-minimum';
const REPLAY_TOKEN = 'local-development-replay-token-0123456789';
const ORIGIN = 'http://localhost:5173';
const EVENT_ID = 'f94c39c2-8f5a-4dcb-96e8-a8292e9f3c14';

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

function request(server, { path, method = 'GET', headers = {}, body } = {}) {
  const address = server.address();
  const payload = body === undefined ? '' : JSON.stringify(body);
  const requestHeaders = { ...headers };
  if (body !== undefined) {
    requestHeaders['content-type'] ??= 'application/json';
    requestHeaders['content-length'] = Buffer.byteLength(payload);
  }

  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: address.port,
      path,
      method,
      headers: requestHeaders,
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

function makeFixture({
  now = () => Date.now(),
  production = false,
  dashboardOrigin = ORIGIN,
  replayAttemptService = { async executeReplayAttempt() { return { id: 'attempt-id' }; } },
} = {}) {
  const auth = createDashboardAuth({
    password: DASHBOARD_PASSWORD,
    sessionSecret: SESSION_SECRET,
    sessionTtlSeconds: 60,
    dashboardOrigin,
    production,
    now,
    replayAuth: createInternalReplayAuthMiddleware({ getExpectedToken: () => REPLAY_TOKEN }),
  });
  const app = express();
  app.use('/api/dashboard', createDashboardRouter({ auth, replayAttemptService }));
  app.use('/api', createReplaysRouter({
    authenticate: createReplayAuthMiddleware({ getExpectedToken: () => REPLAY_TOKEN }),
    replayAttemptService,
  }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({
      status: 'error',
      message: error.status >= 500 ? 'Internal server error' : error.message,
    });
  });
  return { app, auth };
}

async function login(server, { password = DASHBOARD_PASSWORD, origin = ORIGIN } = {}) {
  return request(server, {
    path: '/api/dashboard/login',
    method: 'POST',
    headers: origin ? { origin } : {},
    body: { password },
  });
}

function sessionCookie(response) {
  return response.headers['set-cookie']?.[0]?.split(';', 1)[0];
}

test('dashboard login issues an HttpOnly same-site cookie without exposing credentials', async () => {
  const fixture = makeFixture();
  const server = await startApp(fixture.app);
  try {
    const response = await login(server);
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.body).authenticated, true);
    assert.match(response.headers['set-cookie'][0], /HttpOnly/);
    assert.match(response.headers['set-cookie'][0], /SameSite=Strict/);
    assert.match(response.headers['set-cookie'][0], /Path=\/api\/dashboard/);
    assert.equal(response.headers['set-cookie'][0].includes(REPLAY_TOKEN), false);
    assert.equal(response.body.includes(DASHBOARD_PASSWORD), false);
    assert.equal(response.body.includes(SESSION_SECRET), false);
    assert.equal(JSON.parse(response.body).token, undefined);
  } finally {
    await closeServer(server);
  }
});

test('dashboard login rejects invalid credentials and foreign or missing origins', async () => {
  const fixture = makeFixture();
  const server = await startApp(fixture.app);
  try {
    const invalid = await login(server, { password: 'wrong-password-value' });
    assert.equal(invalid.status, 401);
    assert.equal(invalid.body.includes('wrong-password-value'), false);

    const foreign = await login(server, { origin: 'https://attacker.example' });
    assert.equal(foreign.status, 403);
    const missing = await login(server, { origin: null });
    assert.equal(missing.status, 403);
  } finally {
    await closeServer(server);
  }
});

test('dashboard authentication fails closed when password or session configuration is missing', async () => {
  const auth = createDashboardAuth({
    password: undefined,
    sessionSecret: undefined,
    dashboardOrigin: ORIGIN,
    replayAuth: createInternalReplayAuthMiddleware({ getExpectedToken: () => REPLAY_TOKEN }),
  });
  const app = express();
  app.use('/api/dashboard', createDashboardRouter({ auth }));
  const server = await startApp(app);
  try {
    const loginResponse = await login(server);
    assert.equal(loginResponse.status, 503);
    assert.equal(loginResponse.body.includes(REPLAY_TOKEN), false);

    const sessionResponse = await request(server, { path: '/api/dashboard/session' });
    assert.equal(sessionResponse.status, 503);
  } finally {
    await closeServer(server);
  }
});

test('dashboard session requires a valid cookie and rejects missing authentication', async () => {
  const fixture = makeFixture();
  const server = await startApp(fixture.app);
  try {
    const unauthenticated = await request(server, { path: '/api/dashboard/session' });
    assert.equal(unauthenticated.status, 401);

    const created = await login(server);
    const cookie = sessionCookie(created);
    const authenticated = await request(server, {
      path: '/api/dashboard/session',
      headers: { cookie, origin: ORIGIN },
    });
    assert.equal(authenticated.status, 200);
    assert.deepEqual(JSON.parse(authenticated.body).authenticated, true);
  } finally {
    await closeServer(server);
  }
});

test('dashboard session rejects expired and tampered cookies', async () => {
  let now = 1_800_000_000_000;
  const fixture = makeFixture({ now: () => now });
  const server = await startApp(fixture.app);
  try {
    const created = await login(server);
    const cookie = sessionCookie(created);
    const [name, value] = cookie.split('=');
    const tamperedValue = `${value.slice(0, -1)}${value.endsWith('a') ? 'b' : 'a'}`;
    const tampered = await request(server, {
      path: '/api/dashboard/session',
      headers: { cookie: `${name}=${tamperedValue}`, origin: ORIGIN },
    });
    assert.equal(tampered.status, 401);

    const [cookieName, cookieValue] = cookie.split('=');
    const [sessionId, expiresAt, signature] = cookieValue.split('.');
    const forgedExpiry = await request(server, {
      path: '/api/dashboard/session',
      headers: {
        cookie: `${cookieName}=${sessionId}.${Number(expiresAt) + 3600}.${signature}`,
        origin: ORIGIN,
      },
    });
    assert.equal(forgedExpiry.status, 401);
    const stillValid = await request(server, {
      path: '/api/dashboard/session',
      headers: { cookie, origin: ORIGIN },
    });
    assert.equal(stillValid.status, 200);

    now += 61_000;
    const expired = await request(server, {
      path: '/api/dashboard/session',
      headers: { cookie, origin: ORIGIN },
    });
    assert.equal(expired.status, 401);
  } finally {
    await closeServer(server);
  }
});

test('logout invalidates the server-side session and clears the cookie', async () => {
  const fixture = makeFixture();
  const server = await startApp(fixture.app);
  try {
    const created = await login(server);
    const cookie = sessionCookie(created);
    const loggedOut = await request(server, {
      path: '/api/dashboard/logout',
      method: 'POST',
      headers: { cookie, origin: ORIGIN },
    });
    assert.equal(loggedOut.status, 204);
    assert.match(loggedOut.headers['set-cookie'][0], /Max-Age=0/);

    const afterLogout = await request(server, {
      path: '/api/dashboard/session',
      headers: { cookie, origin: ORIGIN },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await closeServer(server);
  }
});

test('production dashboard cookies are Secure', async () => {
  const productionOrigin = 'https://localhost:5173';
  const fixture = makeFixture({ production: true, dashboardOrigin: productionOrigin });
  const server = await startApp(fixture.app);
  try {
    const response = await login(server, { origin: productionOrigin });
    assert.equal(response.status, 200);
    assert.match(response.headers['set-cookie'][0], /; Secure(?:;|$)/);
  } finally {
    await closeServer(server);
  }
});

test('browser replay requires session and allowed origin, then reuses replay-token auth internally', async () => {
  let serviceCalls = 0;
  let serviceInput;
  const fixture = makeFixture({
    replayAttemptService: {
      async executeReplayAttempt(input) {
        serviceCalls += 1;
        serviceInput = input;
        return { id: 'browser-attempt', eventId: input.eventId, status: 'SUCCEEDED' };
      },
    },
  });
  const server = await startApp(fixture.app);
  const path = `/api/dashboard/events/${EVENT_ID}/replays`;
  const body = { destinationUrl: 'https://example.test/hook' };
  try {
    const noSession = await request(server, {
      path,
      method: 'POST',
      headers: { origin: ORIGIN, authorization: `Bearer ${REPLAY_TOKEN}` },
      body,
    });
    assert.equal(noSession.status, 401);
    assert.equal(serviceCalls, 0);

    const created = await login(server);
    const cookie = sessionCookie(created);
    const foreignOrigin = await request(server, {
      path,
      method: 'POST',
      headers: { cookie, origin: 'https://attacker.example' },
      body,
    });
    assert.equal(foreignOrigin.status, 403);
    assert.equal(serviceCalls, 0);

    const replay = await request(server, {
      path,
      method: 'POST',
      headers: { cookie, origin: ORIGIN },
      body,
    });
    assert.equal(replay.status, 201);
    assert.equal(serviceCalls, 1);
    assert.deepEqual(serviceInput, {
      eventId: EVENT_ID,
      destinationUrl: 'https://example.test/hook',
      replacementHeaders: {},
    });
    assert.equal(replay.body.includes(REPLAY_TOKEN), false);
    assert.equal(replay.headers['set-cookie'], undefined);
  } finally {
    await closeServer(server);
  }
});

test('the existing direct replay endpoint still accepts its backend bearer token', async () => {
  const fixture = makeFixture();
  const server = await startApp(fixture.app);
  try {
    const response = await request(server, {
      path: `/api/events/${EVENT_ID}/replays`,
      method: 'POST',
      headers: { authorization: `Bearer ${REPLAY_TOKEN}` },
      body: { destinationUrl: 'https://example.test/hook' },
    });
    assert.equal(response.status, 201);
    assert.equal(JSON.parse(response.body).attempt.id, 'attempt-id');
  } finally {
    await closeServer(server);
  }
});
