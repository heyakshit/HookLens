import express from 'express';

const app = express();
const PORT = 6000;
const HOST = '127.0.0.1';
const BODY_LIMIT = '1mb';

app.use(express.raw({
  type: () => true,
  limit: BODY_LIMIT,
}));

app.use((req, res, next) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const contentType = req.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';

  if (rawBody.length === 0) {
    req.receivedBody = null;
    return next();
  }

  if (contentType === 'application/json' || contentType.endsWith('+json')) {
    try {
      req.receivedBody = JSON.parse(rawBody.toString('utf8'));
      return next();
    } catch {
      const error = new Error('Request body contains malformed JSON.');
      error.status = 400;
      return next(error);
    }
  }

  if (contentType.startsWith('text/')) {
    req.receivedBody = rawBody.toString('utf8');
    return next();
  }

  const error = new Error('Unsupported content type. Send JSON or text.');
  error.status = 415;
  return next(error);
});

function respondWithStatus(statusCode, endpoint, message) {
  return (req, res) => {
    res.status(statusCode).json({
      status: statusCode < 400 ? 'ok' : 'error',
      endpoint,
      message,
    });
  };
}

app.post('/success', respondWithStatus(200, 'success', 'Receiver returned HTTP 200.'));
app.post('/created', respondWithStatus(201, 'created', 'Receiver returned HTTP 201.'));
app.post('/bad-request', respondWithStatus(400, 'bad-request', 'Receiver returned HTTP 400.'));
app.post('/unauthorized', respondWithStatus(401, 'unauthorized', 'Receiver returned HTTP 401.'));
app.post('/server-error', respondWithStatus(500, 'server-error', 'Receiver returned HTTP 500.'));

app.post('/slow', (req, res) => {
  setTimeout(() => {
    if (!res.destroyed) {
      res.status(200).json({ status: 'ok', endpoint: 'slow', message: 'Response delayed by approximately 5 seconds.' });
    }
  }, 5000);
});

app.post('/timeout', (req, res) => {
  setTimeout(() => {
    if (!res.destroyed) {
      res.status(200).json({ status: 'ok', endpoint: 'timeout', message: 'Response delayed by approximately 30 seconds.' });
    }
  }, 30000);
});

app.post('/inspect', (req, res) => {
  res.status(200).json({
    status: 'ok',
    endpoint: 'inspect',
    message: 'Received request details.',
    request: {
      method: req.method,
      headers: req.headers,
      body: req.receivedBody,
    },
  });
});

app.use((req, res) => {
  res.status(404).json({
    status: 'error',
    message: `No receiver endpoint for ${req.method} ${req.path}.`,
  });
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  const statusCode = Number(error.status || error.statusCode) || 500;
  res.status(statusCode).json({
    status: 'error',
    message: statusCode < 500 ? error.message : 'Receiver could not process the request.',
  });
});

app.listen(PORT, HOST, () => {
  console.log(`HookLens test receiver listening at http://${HOST}:${PORT}`);
});
