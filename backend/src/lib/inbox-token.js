import { createHash, randomBytes } from 'node:crypto';

export function generateInboxToken() {
  return randomBytes(32).toString('base64url');
}

export function hashInboxToken(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
