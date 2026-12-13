const LOCAL_BIND_ADDRESS = '127.0.0.1';

export function getServerPort(env = process.env) {
  const port = Number(env.PORT) || 5000;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  return port;
}

export function getServerBinding(env = process.env) {
  const localOnly = env.API_LOCAL_ONLY;
  if (localOnly === undefined) {
    return { host: LOCAL_BIND_ADDRESS };
  }
  if (typeof localOnly !== 'string') {
    throw new Error('API_LOCAL_ONLY must be true or false.');
  }
  if (localOnly.toLowerCase() === 'true') return { host: LOCAL_BIND_ADDRESS };

  if (localOnly.toLowerCase() !== 'false') {
    throw new Error('API_LOCAL_ONLY must be true or false.');
  }
  if (typeof env.API_HOST !== 'string' || env.API_HOST.trim().length === 0) {
    throw new Error('API_HOST must be set when API_LOCAL_ONLY=false.');
  }

  return { host: env.API_HOST.trim() };
}
