import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const SCRYPT_OPTIONS = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DERIVED_KEY_LENGTH = 64;
const COOKIE_NAME = 'hooklens_dashboard_session';

async function derivePassword(password, salt) {
  return scrypt(password, salt, DERIVED_KEY_LENGTH, SCRYPT_OPTIONS);
}

/** Verify the configured server-side password with a salted scrypt verifier. */
export function createDashboardPasswordVerifier(password) {
  const configured = typeof password === 'string'
    && Buffer.byteLength(password, 'utf8') >= 16
    && Buffer.byteLength(password, 'utf8') <= 1024;
  const salt = randomBytes(16);
  const expectedHash = configured ? derivePassword(password, salt) : null;

  return {
    configured,
    async verify(candidate) {
      const validCandidate = typeof candidate === 'string'
        && Buffer.byteLength(candidate, 'utf8') <= 1024;
      const candidateHash = await derivePassword(validCandidate ? candidate : '', salt);
      if (!configured || !validCandidate) return false;
      const expected = await expectedHash;
      return timingSafeEqual(candidateHash, expected);
    },
  };
}

function signature(secret, value) {
  return createHmac('sha256', secret).update(value, 'utf8').digest();
}

function parseCookieValue(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split('.');
  if (
    parts.length !== 3
    || !/^[A-Za-z0-9_-]{43}$/.test(parts[0])
    || !/^\d{1,12}$/.test(parts[1])
    || !/^[A-Za-z0-9_-]{43}$/.test(parts[2])
  ) return null;

  const expiresAt = Number(parts[1]);
  const suppliedSignature = Buffer.from(parts[2], 'base64url');
  if (!Number.isSafeInteger(expiresAt) || suppliedSignature.length !== 32) return null;
  return { id: parts[0], expiresAt, suppliedSignature };
}

export function createDashboardSessionManager({
  secret,
  ttlSeconds = 8 * 60 * 60,
  secureCookie = false,
  now = () => Date.now(),
  maxSessions = 10_000,
} = {}) {
  const configured = typeof secret === 'string'
    && Buffer.byteLength(secret, 'utf8') >= 32
    && Number.isInteger(ttlSeconds)
    && ttlSeconds >= 60
    && ttlSeconds <= 24 * 60 * 60;
  const sessions = new Map();

  function readSession(cookieValue) {
    if (!configured) return null;
    const parsed = parseCookieValue(cookieValue);
    if (!parsed) return null;

    const expectedSignature = signature(secret, `${parsed.id}.${parsed.expiresAt}`);
    if (!timingSafeEqual(parsed.suppliedSignature, expectedSignature)) return null;

    const nowSeconds = Math.floor(now() / 1000);
    if (parsed.expiresAt <= nowSeconds || parsed.expiresAt > nowSeconds + ttlSeconds + 1) {
      sessions.delete(parsed.id);
      return null;
    }

    const storedExpiry = sessions.get(parsed.id);
    if (storedExpiry !== parsed.expiresAt) return null;
    return { expiresAt: new Date(parsed.expiresAt * 1000).toISOString() };
  }

  return {
    configured,
    cookieName: COOKIE_NAME,
    ttlSeconds,
    secureCookie,
    issueSession() {
      if (!configured) return null;

      const nowSeconds = Math.floor(now() / 1000);
      for (const [id, expiry] of sessions) {
        if (expiry <= nowSeconds) sessions.delete(id);
      }
      if (sessions.size >= maxSessions) return null;

      const id = randomBytes(32).toString('base64url');
      const expiresAt = nowSeconds + ttlSeconds;
      sessions.set(id, expiresAt);
      const value = `${id}.${expiresAt}.${signature(secret, `${id}.${expiresAt}`).toString('base64url')}`;
      return { value, expiresAt: new Date(expiresAt * 1000).toISOString() };
    },
    readSession,
    invalidateSession(cookieValue) {
      const parsed = parseCookieValue(cookieValue);
      const session = readSession(cookieValue);
      if (!parsed || !session) return false;
      return sessions.delete(parsed.id);
    },
  };
}

export function getDashboardCookieValue(req, cookieName = COOKIE_NAME) {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return null;

  const matches = header.split(';').map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookieName}=`));
  if (matches.length !== 1) return null;
  return matches[0].slice(cookieName.length + 1);
}

export function setDashboardSessionCookie(res, sessionManager, value) {
  const parts = [
    `${sessionManager.cookieName}=${value}`,
    'Path=/api/dashboard',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${sessionManager.ttlSeconds}`,
  ];
  if (sessionManager.secureCookie) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function clearDashboardSessionCookie(res, sessionManager) {
  const parts = [
    `${sessionManager.cookieName}=`,
    'Path=/api/dashboard',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (sessionManager.secureCookie) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function normalizeDashboardOrigin(value, { production = false } = {}) {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const url = new URL(value);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:')
      || url.origin !== value
      || url.username
      || url.password
      || url.pathname !== '/'
      || url.search
      || url.hash
      || (production && url.protocol !== 'https:')
    ) return null;
    return url.origin;
  } catch {
    return null;
  }
}
