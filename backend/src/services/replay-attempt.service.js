import { ReplayStatus } from '../generated/prisma/enums.ts';
import { prisma } from '../lib/prisma.js';
import { executePreparedReplay, getPreparedReplayInfo, prepareReplay } from './replay.service.js';

const ATTEMPT_RESPONSE_FIELDS = {
  id: true,
  eventId: true,
  status: true,
  httpStatus: true,
  responseBody: true,
  responseBodyTruncated: true,
  durationMs: true,
  errorCode: true,
  startedAt: true,
  completedAt: true,
};

export class ReplayAttemptPersistenceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReplayAttemptPersistenceError';
    this.code = code;
    this.status = 500;
  }
}

function toApiAttempt(record) {
  return {
    ...record,
    startedAt: record.startedAt.toISOString(),
    completedAt: record.completedAt?.toISOString() ?? null,
  };
}

function unexpectedExecutionResult(startedAt, completedAt) {
  return {
    status: ReplayStatus.TRANSPORT_ERROR,
    httpStatus: null,
    responseBody: null,
    responseBodyTruncated: false,
    durationMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
    errorCode: 'ERR_REPLAY_EXECUTION',
    startedAt: startedAt.toISOString(),
    completedAt: completedAt.toISOString(),
  };
}

/** Coordinates ReplayAttempt persistence without holding a transaction open during delivery. */
export function createReplayAttemptService({
  prismaClient = prisma,
  replayService = { prepareReplay, getPreparedReplayInfo, executePreparedReplay },
  now = () => new Date(),
} = {}) {
  return {
    async executeReplayAttempt(input) {
      const preparedReplay = await replayService.prepareReplay(input);
      const preparedInfo = replayService.getPreparedReplayInfo(preparedReplay);
      const startedAt = new Date(preparedInfo.startedAt);
      let createdAttempt;

      try {
        createdAttempt = await prismaClient.replayAttempt.create({
          data: {
            eventId: preparedInfo.eventId,
            destinationUrl: preparedInfo.destinationUrl,
            status: ReplayStatus.IN_PROGRESS,
            startedAt,
          },
          select: { id: true },
        });
      } catch {
        throw new ReplayAttemptPersistenceError(
          'REPLAY_ATTEMPT_CREATE_FAILED',
          'Replay attempt could not be created.',
        );
      }

      let deliveryResult;
      try {
        deliveryResult = await replayService.executePreparedReplay(preparedReplay);
      } catch {
        // The delivery outcome cannot be trusted after an unexpected throw.
        // Persist a generic transport failure and never disclose exception data.
        deliveryResult = unexpectedExecutionResult(startedAt, now());
      }

      let updatedAttempt;
      try {
        updatedAttempt = await prismaClient.replayAttempt.update({
          where: { id: createdAttempt.id },
          data: {
            status: deliveryResult.status,
            httpStatus: deliveryResult.httpStatus,
            responseBody: deliveryResult.responseBody,
            responseBodyTruncated: deliveryResult.responseBodyTruncated,
            durationMs: deliveryResult.durationMs,
            errorCode: deliveryResult.errorCode,
            completedAt: new Date(deliveryResult.completedAt),
          },
          select: ATTEMPT_RESPONSE_FIELDS,
        });
      } catch {
        throw new ReplayAttemptPersistenceError(
          'REPLAY_ATTEMPT_UPDATE_FAILED',
          'Replay attempt outcome could not be saved.',
        );
      }

      return toApiAttempt(updatedAttempt);
    },
  };
}

const defaultReplayAttemptService = createReplayAttemptService();

export function executeReplayAttempt(input) {
  return defaultReplayAttemptService.executeReplayAttempt(input);
}
