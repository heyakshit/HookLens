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
} = {}) {
  return function requireReplayToken(req, res, next) {
    const expectedToken = getExpectedToken();
    if (
      typeof expectedToken !== 'string'
      || Buffer.byteLength(expectedToken, 'utf8') < 32
    ) {
      return res.status(503).json({
        status: 'error',
        message: 'Replay authentication is not configured.',
      });
    }

    const authorization = req.get('authorization') ?? '';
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
