import {
  createDashboardPasswordVerifier,
  createDashboardSessionManager,
  getDashboardCookieValue,
  normalizeDashboardOrigin,
} from '../lib/dashboard-auth.js';
import { createInternalReplayAuthMiddleware } from './replay-auth.middleware.js';

function readSessionTtl(value) {
  if (value === undefined || value === '') return 8 * 60 * 60;
  if (!/^\d+$/.test(value)) return null;
  return Number(value);
}

function unavailable(res) {
  return res.status(503).json({
    status: 'error',
    message: 'Dashboard authentication is not configured.',
  });
}

function forbiddenOrigin(res) {
  return res.status(403).json({
    status: 'error',
    message: 'Request origin is not allowed.',
  });
}

export function createDashboardAuth({
  password = process.env.DASHBOARD_PASSWORD,
  sessionSecret = process.env.DASHBOARD_SESSION_SECRET,
  sessionTtlSeconds = readSessionTtl(process.env.DASHBOARD_SESSION_TTL_SECONDS),
  dashboardOrigin = process.env.DASHBOARD_ORIGIN,
  production = process.env.NODE_ENV === 'production',
  replayAuth = createInternalReplayAuthMiddleware(),
  now,
} = {}) {
  const passwordVerifier = createDashboardPasswordVerifier(password);
  const sessionManager = createDashboardSessionManager({
    secret: sessionSecret,
    ttlSeconds: sessionTtlSeconds,
    secureCookie: production,
    ...(now ? { now } : {}),
  });
  const allowedOrigin = normalizeDashboardOrigin(dashboardOrigin, { production });

  function requireOrigin(req, res, next) {
    if (!allowedOrigin) return unavailable(res);
    if (req.get('origin') !== allowedOrigin) return forbiddenOrigin(res);
    return next();
  }

  function checkOptionalOrigin(req, res, next) {
    if (!allowedOrigin) return unavailable(res);
    const origin = req.get('origin');
    if (origin !== undefined && origin !== allowedOrigin) return forbiddenOrigin(res);
    return next();
  }

  function requireSession(req, res, next) {
    if (!sessionManager.configured) return unavailable(res);
    const cookie = getDashboardCookieValue(req, sessionManager.cookieName);
    const session = sessionManager.readSession(cookie);
    if (!session) {
      return res.status(401).json({
        status: 'error',
        message: 'A valid dashboard session is required.',
      });
    }
    req.dashboardSession = session;
    return next();
  }

  function authenticateReplay(req, res, next) {
    return requireOrigin(req, res, () => requireSession(req, res, () => replayAuth(req, res, next)));
  }

  return {
    passwordVerifier,
    sessionManager,
    configured: Boolean(allowedOrigin && passwordVerifier.configured && sessionManager.configured),
    requireOrigin,
    checkOptionalOrigin,
    requireSession,
    authenticateReplay,
  };
}

export const dashboardAuth = createDashboardAuth();
