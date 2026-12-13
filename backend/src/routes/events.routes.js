import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { redactSensitiveHeaders } from '../lib/sensitive-headers.js';

const MAX_EVENTS = 500;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toApiEvent(record) {
  const event = { ...record };
  delete event.rawBody;
  event.headers = redactSensitiveHeaders(event.headers);
  event.receivedAt = event.receivedAt.toISOString();
  return event;
}

export function createEventsRouter({ prismaClient = prisma } = {}) {
  const router = Router();

  router.get('/', async (req, res) => {
    const { inboxId } = req.query;
    if (inboxId !== undefined && (
      typeof inboxId !== 'string'
      || !UUID_PATTERN.test(inboxId)
    )) {
      return res.status(400).json({
        status: 'error',
        message: 'inboxId must be a valid UUID.',
      });
    }

    const records = await prismaClient.webhookEvent.findMany({
      ...(inboxId ? { where: { inboxId } } : {}),
      orderBy: { receivedAt: 'desc' },
      take: MAX_EVENTS,
    });
    const events = records.map(toApiEvent);
    res.json({ events, count: events.length });
  });

  router.get('/:id', async (req, res) => {
    if (!UUID_PATTERN.test(req.params.id)) {
      return res.status(404).json({
        status: 'error',
        message: 'Webhook event not found.',
      });
    }

    const record = await prismaClient.webhookEvent.findUnique({
      where: { id: req.params.id },
    });

    if (!record) {
      return res.status(404).json({
        status: 'error',
        message: 'Webhook event not found.',
      });
    }

    res.json({ event: toApiEvent(record) });
  });

  return router;
}

export default createEventsRouter();
