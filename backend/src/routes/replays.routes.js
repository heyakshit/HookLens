import express, { Router } from 'express';
import { requireReplayToken } from '../middleware/replay-auth.middleware.js';
import { validateReplayRequest } from '../middleware/replay-request.middleware.js';
import { executeReplayAttempt } from '../services/replay-attempt.service.js';

const REPLAY_JSON_LIMIT = '8kb';

export function createReplaysRouter({
  authenticate = requireReplayToken,
  replayAttemptService = { executeReplayAttempt },
} = {}) {
  const router = Router();

  router.post(
    '/events/:id/replays',
    authenticate,
    express.json({
      limit: REPLAY_JSON_LIMIT,
      type: ['application/json', 'application/*+json'],
    }),
    validateReplayRequest,
    async (req, res) => {
      const attempt = await replayAttemptService.executeReplayAttempt({
        eventId: req.params.id,
        destinationUrl: req.body.destinationUrl,
        replacementHeaders: req.replacementHeaders,
      });
      res.status(201).json({ attempt });
    },
  );

  return router;
}

export default createReplaysRouter();
