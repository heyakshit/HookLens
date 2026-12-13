import express from 'express';
import dashboardRoutes from './routes/dashboard.routes.js';
import eventsRoutes from './routes/events.routes.js';
import healthRoutes from './routes/health.routes.js';
import replaysRoutes from './routes/replays.routes.js';
import webhooksRoutes from './routes/webhooks.routes.js';

const app = express();

app.use('/api/inboxes/:token/webhooks', express.raw({
  type: () => true,
  limit: '100kb',
}));
app.use('/api/dashboard', dashboardRoutes);
// Replay auth and its smaller JSON parser must run before the general parser.
app.use('/api', replaysRoutes);
app.use(express.json({
  limit: '100kb',
  type: ['application/json', 'application/*+json'],
}));
app.use('/api/health', healthRoutes);
app.use('/api', webhooksRoutes);
app.use('/api/events', eventsRoutes);

app.use((req, res) => {
  res.status(404).json({
    status: 'error',
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  const statusCode = Number(err.status || err.statusCode) || 500;

  if (statusCode >= 500) {
    console.error(err);
  }

  res.status(statusCode).json({
    status: 'error',
    message: statusCode < 500 ? err.message : 'Internal server error',
  });
});

export default app;
