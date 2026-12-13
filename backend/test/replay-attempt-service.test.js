import assert from 'node:assert/strict';
import test from 'node:test';
import { ReplayStatus } from '../src/generated/prisma/enums.ts';
import { validateDestinationUrl } from '../src/lib/destination-url.js';
import { createReplayService } from '../src/services/replay.service.js';
import {
  createReplayAttemptService,
  ReplayAttemptPersistenceError,
} from '../src/services/replay-attempt.service.js';

const EVENT_ID = 'f94c39c2-8f5a-4dcb-96e8-a8292e9f3c14';
const STARTED_AT = '2026-12-13T12:00:00.000Z';
const COMPLETED_AT = '2026-12-13T12:00:00.250Z';

function makeReplayService({ result, executeError, prepareError, order = [] } = {}) {
  const prepared = Object.freeze({});
  return {
    async prepareReplay(input) {
      order.push('prepare');
      if (prepareError) throw prepareError;
      assert.equal(input.eventId, EVENT_ID);
      return prepared;
    },
    getPreparedReplayInfo(value) {
      assert.equal(value, prepared);
      return { eventId: EVENT_ID, destinationUrl: 'https://receiver.example/hook', startedAt: STARTED_AT };
    },
    async executePreparedReplay(value) {
      order.push('execute');
      assert.equal(value, prepared);
      if (executeError) throw executeError;
      return result ?? {
        status: ReplayStatus.SUCCEEDED,
        httpStatus: 200,
        responseBody: 'ok',
        responseBodyTruncated: false,
        durationMs: 250,
        errorCode: null,
        startedAt: STARTED_AT,
        completedAt: COMPLETED_AT,
      };
    },
  };
}

function makePrismaClient({ createError, updateError, order = [] } = {}) {
  const created = [];
  const updated = [];
  let nextId = 1;
  return {
    created,
    updated,
    client: {
      replayAttempt: {
        async create({ data, select }) {
          order.push('create');
          if (createError) throw createError;
          const row = { id: `attempt-${nextId++}`, ...data };
          created.push(row);
          assert.deepEqual(select, { id: true });
          return { id: row.id };
        },
        async update({ where, data, select }) {
          order.push('update');
          if (updateError) throw updateError;
          const initial = created.find((row) => row.id === where.id);
          assert.ok(initial);
          const row = { ...initial, ...data };
          updated.push(row);
          const selected = {};
          for (const key of Object.keys(select)) selected[key] = row[key];
          return selected;
        },
      },
      $transaction() {
        assert.fail('Network delivery must not run inside a database transaction.');
      },
    },
  };
}

function validInput(replacementHeaders = {}) {
  return {
    eventId: EVENT_ID,
    destinationUrl: 'https://receiver.example/hook?api_key=never-persist-this',
    replacementHeaders,
  };
}

test('creates IN_PROGRESS before delivery and persists the final attempt fields', async () => {
  const order = [];
  const prisma = makePrismaClient({ order });
  const replay = makeReplayService({ order });
  const service = createReplayAttemptService({
    prismaClient: prisma.client,
    replayService: replay,
  });

  const attempt = await service.executeReplayAttempt(validInput());
  assert.deepEqual(order, ['prepare', 'create', 'execute', 'update']);
  assert.equal(prisma.created.length, 1);
  assert.equal(prisma.created[0].status, ReplayStatus.IN_PROGRESS);
  assert.equal(prisma.created[0].eventId, EVENT_ID);
  assert.equal(prisma.created[0].destinationUrl, 'https://receiver.example/hook');
  assert.equal(prisma.updated[0].status, ReplayStatus.SUCCEEDED);
  assert.equal(prisma.updated[0].httpStatus, 200);
  assert.equal(prisma.updated[0].responseBody, 'ok');
  assert.equal(prisma.updated[0].durationMs, 250);
  assert.equal(prisma.updated[0].startedAt.toISOString(), STARTED_AT);
  assert.equal(prisma.updated[0].completedAt.toISOString(), COMPLETED_AT);
  assert.deepEqual(attempt, {
    id: 'attempt-1',
    eventId: EVENT_ID,
    status: ReplayStatus.SUCCEEDED,
    httpStatus: 200,
    responseBody: 'ok',
    responseBodyTruncated: false,
    durationMs: 250,
    errorCode: null,
    startedAt: STARTED_AT,
    completedAt: COMPLETED_AT,
  });
  assert.equal(Object.hasOwn(attempt, 'destinationUrl'), false);
});

test('persists HTTP errors, connection failures, and timeouts as completed attempts', async () => {
  const cases = [
    { status: ReplayStatus.HTTP_ERROR, httpStatus: 503, errorCode: null },
    { status: ReplayStatus.TRANSPORT_ERROR, httpStatus: null, errorCode: 'ECONNREFUSED' },
    { status: ReplayStatus.TIMED_OUT, httpStatus: 504, errorCode: 'ETIMEDOUT' },
  ];
  for (const expected of cases) {
    const prisma = makePrismaClient();
    const replay = makeReplayService({ result: {
      status: expected.status,
      httpStatus: expected.httpStatus,
      responseBody: 'bounded response',
      responseBodyTruncated: true,
      durationMs: 100,
      errorCode: expected.errorCode,
      startedAt: STARTED_AT,
      completedAt: COMPLETED_AT,
    } });
    const service = createReplayAttemptService({ prismaClient: prisma.client, replayService: replay });

    const attempt = await service.executeReplayAttempt(validInput());
    assert.equal(attempt.status, expected.status);
    assert.equal(attempt.httpStatus, expected.httpStatus);
    assert.equal(attempt.errorCode, expected.errorCode);
    assert.equal(attempt.responseBodyTruncated, true);
    assert.equal(prisma.updated.length, 1);
  }
});

test('persists an unexpected execution error as a sanitized transport failure', async () => {
  const prisma = makePrismaClient();
  const replay = makeReplayService({ executeError: new Error('secret credential must not be returned') });
  const service = createReplayAttemptService({
    prismaClient: prisma.client,
    replayService: replay,
    now: () => new Date(COMPLETED_AT),
  });

  const attempt = await service.executeReplayAttempt(validInput({ authorization: 'credential' }));
  assert.equal(attempt.status, ReplayStatus.TRANSPORT_ERROR);
  assert.equal(attempt.errorCode, 'ERR_REPLAY_EXECUTION');
  assert.equal(JSON.stringify(attempt).includes('secret credential'), false);
  assert.equal(prisma.created.length, 1);
  assert.equal(prisma.updated.length, 1);
});

test('does not create attempts for missing events or failed preparation', async () => {
  const prisma = makePrismaClient();
  const service = createReplayAttemptService({
    prismaClient: prisma.client,
    replayService: makeReplayService({ prepareError: Object.assign(new Error('Webhook event not found.'), { status: 404 }) }),
  });

  await assert.rejects(service.executeReplayAttempt(validInput()), (error) => error.status === 404);
  assert.equal(prisma.created.length, 0);
  assert.equal(prisma.updated.length, 0);
});

test('wraps attempt creation and final update failures without claiming persistence succeeded', async () => {
  const createFailurePrisma = makePrismaClient({ createError: new Error('database details') });
  let executeCalls = 0;
  const replay = makeReplayService();
  const wrappedReplay = {
    prepareReplay: replay.prepareReplay,
    getPreparedReplayInfo: replay.getPreparedReplayInfo,
    async executePreparedReplay(prepared) {
      executeCalls += 1;
      return replay.executePreparedReplay(prepared);
    },
  };
  const createFailure = createReplayAttemptService({ prismaClient: createFailurePrisma.client, replayService: wrappedReplay });
  await assert.rejects(createFailure.executeReplayAttempt(validInput()), (error) => (
    error instanceof ReplayAttemptPersistenceError
    && error.code === 'REPLAY_ATTEMPT_CREATE_FAILED'
    && !error.message.includes('database details')
  ));
  assert.equal(executeCalls, 0);

  const updateFailurePrisma = makePrismaClient({ updateError: new Error('database update details') });
  const updateFailure = createReplayAttemptService({
    prismaClient: updateFailurePrisma.client,
    replayService: makeReplayService(),
  });
  await assert.rejects(updateFailure.executeReplayAttempt(validInput()), (error) => (
    error instanceof ReplayAttemptPersistenceError
    && error.code === 'REPLAY_ATTEMPT_UPDATE_FAILED'
    && !error.message.includes('database update details')
  ));
  assert.equal(updateFailurePrisma.created[0].status, ReplayStatus.IN_PROGRESS);
  assert.equal(updateFailurePrisma.updated.length, 0);
});

test('allows multiple independent attempts for the same event', async () => {
  const prisma = makePrismaClient();
  const service = createReplayAttemptService({
    prismaClient: prisma.client,
    replayService: makeReplayService(),
  });

  const first = await service.executeReplayAttempt(validInput());
  const second = await service.executeReplayAttempt(validInput());
  assert.equal(first.eventId, EVENT_ID);
  assert.equal(second.eventId, EVENT_ID);
  assert.notEqual(first.id, second.id);
  assert.equal(prisma.created.length, 2);
  assert.equal(prisma.updated.length, 2);
});

test('uses the actual validated URL for delivery and persists only its sanitized form', async () => {
  const event = { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.from('payload') };
  const prisma = makePrismaClient();
  const replayService = createReplayService({
    prismaClient: { webhookEvent: { findUnique: async () => event } },
    validateDestination: (url) => validateDestinationUrl(url, {
      env: { NODE_ENV: 'production' },
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    }),
    sendRequest: async (destination, request) => {
      assert.equal(destination.url, 'https://example.test/hook/token/long-path-token-123456789012345678901234567890?api_key=api-secret&ref=api-secret');
      assert.equal(request.headers['x-api-key'], 'api-secret');
      return {
        kind: 'http_response',
        statusCode: 200,
        responseBody: 'echo api-secret',
        responseBodyTruncated: false,
        durationMs: 1,
      };
    },
  });
  const attemptService = createReplayAttemptService({ prismaClient: prisma.client, replayService });

  const attempt = await attemptService.executeReplayAttempt({
    eventId: EVENT_ID,
    destinationUrl: 'https://example.test/hook/token/long-path-token-123456789012345678901234567890?api_key=api-secret&ref=api-secret',
    replacementHeaders: { 'x-api-key': 'api-secret' },
  });
  assert.equal(prisma.created[0].destinationUrl, 'https://example.test/hook/token/[REDACTED]?api_key=%5BREDACTED%5D&ref=%5BREDACTED%5D');
  assert.equal(attempt.destinationUrl, undefined);
  assert.equal(attempt.responseBody, 'echo [REDACTED]');
  assert.equal(JSON.stringify(prisma.created[0]).includes('api-secret'), false);
  assert.equal(JSON.stringify(prisma.created[0]).includes('long-path-token'), false);
});

test('redacts encoded and unencoded replacement credentials from query and path components', async () => {
  const cases = [
    {
      name: 'apostrophe encoded differently by URL and form serializers',
      header: { authorization: "Bearer ab'cd" },
      destinationUrl: "https://example.test/hooks/ab'cd?encoded=ab%27cd&raw=ab'cd&double=ab%2527cd",
      leakedForms: ["ab'cd", 'ab%27cd', 'ab%2527cd'],
    },
    {
      name: 'query and path values with plus, spaces, separators, and Unicode',
      header: { 'x-api-key': 'key+space &equals=slash/ümlaut' },
      destinationUrl: (() => {
        const url = new URL('https://example.test/hooks/');
        url.pathname = `/hooks/key+space &equals=slash/ümlaut`;
        url.search = new URLSearchParams([
          ['encoded', 'key+space &equals=slash/ümlaut'],
          ['unrelated', 'safe'],
        ]).toString();
        return url.toString();
      })(),
      leakedForms: [
        'key+space &equals=slash/ümlaut',
        'key%2Bspace+%26equals%3Dslash%2F%C3%BCmlaut',
      ],
    },
  ];

  for (const scenario of cases) {
    const event = { id: EVENT_ID, method: 'POST', headers: {}, rawBody: Buffer.from('payload') };
    const prisma = makePrismaClient();
    let actualDestination;
    const replayService = createReplayService({
      prismaClient: { webhookEvent: { findUnique: async () => event } },
      validateDestination: (url) => validateDestinationUrl(url, {
        env: { NODE_ENV: 'production' },
        resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      }),
      sendRequest: async (destination) => {
        actualDestination = destination.url;
        return {
          kind: 'http_response',
          statusCode: 200,
          responseBody: 'ok',
          responseBodyTruncated: false,
          durationMs: 1,
        };
      },
    });
    const attemptService = createReplayAttemptService({ prismaClient: prisma.client, replayService });

    await attemptService.executeReplayAttempt({
      eventId: EVENT_ID,
      destinationUrl: scenario.destinationUrl,
      replacementHeaders: scenario.header,
    });

    const persistedUrl = prisma.created[0].destinationUrl;
    assert.equal(actualDestination, new URL(scenario.destinationUrl).toString(), scenario.name);
    for (const leakedForm of scenario.leakedForms) {
      assert.equal(persistedUrl.includes(leakedForm), false, `${scenario.name}: ${leakedForm}`);
    }
    assert.match(persistedUrl, /REDACTED/);
  }
});

