import 'dotenv/config';
import app from './app.js';
import { prisma } from './lib/prisma.js';
import { getServerBinding } from './lib/server-binding.js';

const port = Number(process.env.PORT) || 5000;
const { host } = getServerBinding();

const server = app.listen(port, host, () => {
  console.log(`HookLens API is listening on ${host}:${port}`);
});

function shutdown() {
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
