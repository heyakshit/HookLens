import { createHash } from 'node:crypto';
import { Router } from 'express';
import { Prisma } from '../generated/prisma/client.ts';
import { prisma } from '../lib/prisma.js';
import { cacheEvent } from '../stores/event.store.js';

const router = Router();
const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
  'x-inbox-token',
  'x-webhook-token',
]);

function redactSensitiveHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      SENSITIVE_HEADERS.has(name.toLowerCase()) ? '[REDACTED]' : value,
    ]),
  );
}

function parseBody(rawBody, contentType) {
  if (rawBody.length === 0) {
    return { databaseBody: Prisma.DbNull, responseBody: null };
  }

  const mediaType = contentType?.split(';', 1)[0].trim().toLowerCase() ?? '';
  const text = rawBody.toString('utf8');

  if (mediaType === 'application/json' || mediaType.endsWith('+json')) {
    try {
      const body = JSON.parse(text);
      return {
        databaseBody: body === null ? Prisma.JsonNull : body,
        responseBody: body,
      };
    } catch {
      const error = new Error('Request body contains invalid JSON.');
      error.status = 400;
      throw error;
    }
  }

  if (mediaType === 'application/x-www-form-urlencoded') {
    const body = Object.create(null);
    for (const [key, value] of new URLSearchParams(text)) {
      if (Object.hasOwn(body, key)) {
        body[key] = Array.isArray(body[key]) ? [...body[key], value] : [body[key], value];
      } else {
        body[key] = value;
      }
    }
    return { databaseBody: body, responseBody: body };
  }

  if (mediaType.startsWith('text/') || mediaType.endsWith('/xml') || mediaType.endsWith('+xml')) {
    return { databaseBody: text, responseBody: text };
  }

  return { databaseBody: Prisma.DbNull, responseBody: null };
}

function toApiEvent(record, responseBody) {
  const { rawBody, receivedAt, ...event } = record;
  return {
    ...event,
    body: responseBody,
    receivedAt: receivedAt.toISOString(),
  };
}

router.post('/inboxes/:token/webhooks', async (req, res) => {
  const tokenHash = createHash('sha256').update(req.params.token, 'utf8').digest('hex');
  const inbox = await prisma.webhookInbox.findUnique({
    where: { tokenHash },
  });

  if (!inbox) {
    return res.status(404).json({
      status: 'error',
      message: 'Webhook inbox not found.',
    });
  }

  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const contentType = req.get('content-type') ?? null;
  const { databaseBody, responseBody } = parseBody(rawBody, contentType);
  const headers = redactSensitiveHeaders(req.headers);

  const savedEvent = await prisma.webhookEvent.create({
    data: {
      inboxId: inbox.id,
      method: req.method,
      path: '/api/inboxes/:token/webhooks',
      contentType,
      headers,
      body: databaseBody,
      rawBody,
    },
  });

  const event = cacheEvent(toApiEvent(savedEvent, responseBody));

  res.status(201).json({
    status: 'ok',
    message: 'Webhook captured successfully.',
    eventId: event.id,
    event,
  });
});

export default router;
