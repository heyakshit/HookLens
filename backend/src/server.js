import 'dotenv/config';
import app from './app.js';
import { prisma } from './lib/prisma.js';

const port = Number(process.env.PORT) || 5000;

const server = app.listen(port, () => {
  console.log(`HookLens API is running on port ${port}`);
});

function shutdown() {
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
