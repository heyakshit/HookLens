import express from 'express';
import healthRoutes from './routes/health.routes.js';

const app = express();

app.use(express.json());
app.use('/api/health', healthRoutes);

app.use((req, res) => {
  res.status(404).json({
    status: 'error',
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

app.use((err, req, res, next) => {
  console.error(err);

  if (res.headersSent) {
    return next(err);
  }

  res.status(err.status || 500).json({
    status: 'error',
    message: err.status && err.status < 500 ? err.message : 'Internal server error',
  });
});

export default app;
