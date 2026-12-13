import { getServerBinding, getServerPort } from './server-binding.js';

export function getWebhookBaseUrl(env = process.env) {
  const configuredBaseUrl = env.WEBHOOK_BASE_URL?.trim();
  if (configuredBaseUrl) {
    let parsed;
    try {
      parsed = new URL(configuredBaseUrl);
    } catch {
      throw new Error('WEBHOOK_BASE_URL must be a valid HTTP or HTTPS origin.');
    }

    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      || parsed.username
      || parsed.password
      || parsed.pathname !== '/'
      || parsed.search
      || parsed.hash
    ) {
      throw new Error('WEBHOOK_BASE_URL must be an HTTP or HTTPS origin without credentials or a path.');
    }

    return parsed.origin;
  }

  const { host } = getServerBinding(env);
  if (host === '0.0.0.0' || host === '::' || host === '::0') {
    throw new Error('Set WEBHOOK_BASE_URL when the backend binds to a wildcard address.');
  }

  const port = getServerPort(env);
  const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  try {
    return new URL(`http://${urlHost}:${port}`).origin;
  } catch {
    throw new Error('Configure a valid WEBHOOK_BASE_URL for the backend bind address.');
  }
}

export function buildWebhookUrl(token, env = process.env) {
  const baseUrl = getWebhookBaseUrl(env);
  return new URL(`/api/inboxes/${encodeURIComponent(token)}/webhooks`, `${baseUrl}/`).toString();
}
