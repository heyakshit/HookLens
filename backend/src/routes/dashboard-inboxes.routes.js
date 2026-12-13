import express, { Router } from 'express';
import { generateInboxToken, hashInboxToken } from '../lib/inbox-token.js';
import { prisma } from '../lib/prisma.js';
import { buildWebhookUrl, getWebhookBaseUrl } from '../lib/webhook-url.js';

const INBOX_JSON_LIMIT = '4kb';
const MAX_INBOX_NAME_LENGTH = 120;
const TOKEN_CREATION_ATTEMPTS = 3;

function invalidRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function persistenceFailure() {
  const error = new Error('Inbox could not be saved.');
  error.status = 500;
  return error;
}

async function createInbox({ prismaClient, name, tokenFactory }) {
  for (let attempt = 0; attempt < TOKEN_CREATION_ATTEMPTS; attempt += 1) {
    const token = tokenFactory();
    const tokenHash = hashInboxToken(token);
    try {
      const inbox = await prismaClient.webhookInbox.create({
        data: { tokenHash, name },
        select: { id: true, name: true, createdAt: true },
      });
      return { inbox, token };
    } catch (error) {
      if (error?.code === 'P2002' && attempt < TOKEN_CREATION_ATTEMPTS - 1) continue;
      throw persistenceFailure();
    }
  }

  throw persistenceFailure();
}

export function createDashboardInboxesRouter({
  auth,
  prismaClient = prisma,
  tokenFactory = generateInboxToken,
  webhookUrlBuilder = buildWebhookUrl,
  webhookBaseUrlProvider = getWebhookBaseUrl,
} = {}) {
  const router = Router();

  router.get('/', auth.checkOptionalOrigin, auth.requireSession, async (req, res) => {
    const inboxes = await prismaClient.webhookInbox.findMany({
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, createdAt: true },
    });

    return res.json({
      inboxes: inboxes.map((inbox) => ({
        id: inbox.id,
        name: inbox.name,
        createdAt: inbox.createdAt.toISOString(),
      })),
    });
  });

  router.post(
    '/',
    auth.requireOrigin,
    auth.requireSession,
    express.json({ limit: INBOX_JSON_LIMIT, type: ['application/json', 'application/*+json'] }),
    async (req, res) => {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw invalidRequest('Inbox creation requires a JSON object.');
      }
      if (Object.keys(body).some((field) => field !== 'name')) {
        throw invalidRequest('Inbox creation contains an unsupported field.');
      }
      if (Object.hasOwn(body, 'name') && typeof body.name !== 'string') {
        throw invalidRequest('Inbox name must be text.');
      }

      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length > MAX_INBOX_NAME_LENGTH) {
        throw invalidRequest(`Inbox names must be ${MAX_INBOX_NAME_LENGTH} characters or fewer.`);
      }

      // Resolve and validate the advertised origin before writing so a bad URL
      // configuration cannot create an inbox whose one-time token is lost.
      const webhookBaseUrl = webhookBaseUrlProvider();
      const { inbox, token } = await createInbox({
        prismaClient,
        name: name || null,
        tokenFactory,
      });

      return res.status(201).json({
        inbox: {
          id: inbox.id,
          name: inbox.name,
          createdAt: inbox.createdAt.toISOString(),
          webhookUrl: webhookUrlBuilder(token, { WEBHOOK_BASE_URL: webhookBaseUrl }),
        },
      });
    },
  );

  return router;
}
