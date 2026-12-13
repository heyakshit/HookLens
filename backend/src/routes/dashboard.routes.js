import express, { Router } from 'express';
import { clearDashboardSessionCookie, getDashboardCookieValue, setDashboardSessionCookie } from '../lib/dashboard-auth.js';
import { prisma } from '../lib/prisma.js';
import { createDashboardInboxesRouter } from './dashboard-inboxes.routes.js';
import { createReplaysRouter } from './replays.routes.js';
import { dashboardAuth } from '../middleware/dashboard-auth.middleware.js';

const LOGIN_JSON_LIMIT = '4kb';

export function createDashboardRouter({
  auth = dashboardAuth,
  prismaClient = prisma,
  replayAttemptService,
  tokenFactory,
  webhookBaseUrlProvider,
} = {}) {
  const router = Router();

  router.post(
    '/login',
    auth.requireOrigin,
    express.json({ limit: LOGIN_JSON_LIMIT, type: ['application/json', 'application/*+json'] }),
    async (req, res) => {
      if (!auth.configured) {
        return res.status(503).json({
          status: 'error',
          message: 'Dashboard authentication is not configured.',
        });
      }

      const body = req.body;
      if (
        !body
        || typeof body !== 'object'
        || Array.isArray(body)
        || Object.keys(body).length !== 1
        || !Object.hasOwn(body, 'password')
      ) {
        return res.status(400).json({
          status: 'error',
          message: 'Login requires a password field.',
        });
      }

      if (!await auth.passwordVerifier.verify(body.password)) {
        return res.status(401).json({
          status: 'error',
          message: 'Dashboard credentials are invalid.',
        });
      }

      const session = auth.sessionManager.issueSession();
      if (!session) {
        return res.status(503).json({
          status: 'error',
          message: 'Dashboard sessions are unavailable.',
        });
      }

      setDashboardSessionCookie(res, auth.sessionManager, session.value);
      return res.json({ authenticated: true, expiresAt: session.expiresAt });
    },
  );

  router.get('/session', auth.checkOptionalOrigin, auth.requireSession, (req, res) => {
    res.json({ authenticated: true, expiresAt: req.dashboardSession.expiresAt });
  });

  router.post('/logout', auth.requireOrigin, (req, res) => {
    const cookie = getDashboardCookieValue(req, auth.sessionManager.cookieName);
    auth.sessionManager.invalidateSession(cookie);
    clearDashboardSessionCookie(res, auth.sessionManager);
    res.status(204).end();
  });

  router.use('/inboxes', createDashboardInboxesRouter({
    auth,
    prismaClient,
    ...(tokenFactory ? { tokenFactory } : {}),
    ...(webhookBaseUrlProvider ? { webhookBaseUrlProvider } : {}),
  }));

  router.use(createReplaysRouter({
    authenticate: auth.authenticateReplay,
    ...(replayAttemptService ? { replayAttemptService } : {}),
  }));

  return router;
}

export default createDashboardRouter();
