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

export function isSensitiveHeader(name) {
  return typeof name === 'string' && SENSITIVE_HEADERS.has(name.toLowerCase());
}

export function redactSensitiveHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers ?? {}).map(([name, value]) => [
      name,
      isSensitiveHeader(name) ? '[REDACTED]' : value,
    ]),
  );
}
