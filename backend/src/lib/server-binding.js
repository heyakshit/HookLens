const LOCAL_BIND_ADDRESS = '127.0.0.1';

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
