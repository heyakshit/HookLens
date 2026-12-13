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

// Match credential concepts anywhere in a custom header name so variants
// such as X-Webhook-Secret or X-Partner-Signature receive the same treatment
// as the well-known names above. False positives are safer than forwarding a
// credential-like header during replay.
const SENSITIVE_HEADER_NAME_PATTERN = /authorization|auth|token|secret|api[-_]?key|access[-_]?key|private[-_]?key|signature|credential|password|passwd|cookie|session/i;

export function isSensitiveHeader(name) {
  if (typeof name !== 'string') return false;
  const normalizedName = name.toLowerCase();
  return SENSITIVE_HEADERS.has(normalizedName)
    || SENSITIVE_HEADER_NAME_PATTERN.test(normalizedName);
}

export function redactSensitiveHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers ?? {}).map(([name, value]) => [
      name,
      isSensitiveHeader(name) ? '[REDACTED]' : value,
    ]),
  );
}
