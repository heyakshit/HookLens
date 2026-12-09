import { Router } from 'express';
import { createEvent } from '../stores/event.store.js';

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
]);

function redactSensitiveHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      SENSITIVE_HEADERS.has(name.toLowerCase()) ? '[REDACTED]' : value,
    ]),
  );
}

router.post('/inboxes/:inboxId/webhooks', (req, res) => {
  if (!req.is(['application/json', 'application/*+json'])) {
    return res.status(415).json({
      status: 'error',
      message: 'Content-Type must be application/json.',
    });
  }

  if (req.body === undefined || req.get('content-length') === '0') {
    return res.status(400).json({
      status: 'error',
      message: 'A JSON request body is required.',
    });
  }

  const event = createEvent({
    inboxId: req.params.inboxId,
    method: req.method,
    path: req.originalUrl.split('?')[0],
    headers: redactSensitiveHeaders(req.headers),
    contentType: req.get('content-type') ?? null,
    body: req.body,
  });

  res.status(201).json({
    status: 'ok',
    message: 'Webhook captured successfully.',
    eventId: event.id,
    event,
  });
});

export default router;
