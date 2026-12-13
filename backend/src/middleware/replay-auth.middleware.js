import { createHash, timingSafeEqual } from 'node:crypto';

function tokenDigest(token) {
  return createHash('sha256').update(token, 'utf8').digest();
}

function sendUnauthorized(res) {
  res.set('WWW-Authenticate', 'Bearer');
  return res.status(401).json({
    status: 'error',
    message: 'A valid bearer token is required.',
  });
}

export function createReplayAuthMiddleware({
  getExpectedToken = () => process.env.REPLAY_API_TOKEN,
  getAuthorization = (req) => req.get('authorization') ?? '',
} = {}) {
  return function requireReplayToken(req, res, next) {
    const expectedToken = getExpectedToken(req);
    if (
      typeof expectedToken !== 'string'
      || Buffer.byteLength(expectedToken, 'utf8') < 32
    ) {
      return res.status(503).json({
        status: 'error',
        message: 'Replay authentication is not configured.',
      });
    }

    const authorization = getAuthorization(req);
    const match = /^Bearer\s+([^\s]+)$/i.exec(authorization);
    if (!match || Buffer.byteLength(match[1], 'utf8') > 1024) {
      return sendUnauthorized(res);
    }

    const suppliedDigest = tokenDigest(match[1]);
    const expectedDigest = tokenDigest(expectedToken);
    if (!timingSafeEqual(suppliedDigest, expectedDigest)) {
      return sendUnauthorized(res);
    }

    return next();
  };
}

export const requireReplayToken = createReplayAuthMiddleware();

/** Reuses replay-token validation with a token supplied only by backend code. */
export function createInternalReplayAuthMiddleware({
  getExpectedToken = () => process.env.REPLAY_API_TOKEN,
} = {}) {
  const authenticateInternalToken = createReplayAuthMiddleware({
    getExpectedToken: (req) => req.internalReplayToken,
    getAuthorization: (req) => (
      typeof req.internalReplayToken === 'string'
        ? `Bearer ${req.internalReplayToken}`
        : ''
    ),
  });

  return function requireInternalReplayToken(req, res, next) {
    const internalReq = Object.create(req);
    internalReq.internalReplayToken = getExpectedToken();
    return authenticateInternalToken(internalReq, res, next);
  };
}
