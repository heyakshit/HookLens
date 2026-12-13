import 'dotenv/config';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateInboxToken, hashInboxToken } from '../src/lib/inbox-token.js';
import { prisma } from '../src/lib/prisma.js';

const tokenFilePath = fileURLToPath(new URL('../.env.local', import.meta.url));

if (existsSync(tokenFilePath)) {
  throw new Error('backend/.env.local already exists. Keep the saved token safe; do not overwrite it.');
}

const name = process.argv.slice(2).join(' ').trim() || 'Local development inbox';
const token = generateInboxToken();
const tokenHash = hashInboxToken(token);

writeFileSync(tokenFilePath, `HOOKLENS_INBOX_TOKEN=${token}\n`, {
  encoding: 'utf8',
  flag: 'wx',
  mode: 0o600,
});

try {
  const inbox = await prisma.webhookInbox.create({
    data: { tokenHash, name },
    select: { id: true, name: true },
  });

  console.log(`Created inbox ${inbox.id} (${inbox.name}); its token is saved in ignored backend/.env.local.`);
  console.log('The token was not printed. Copy it locally from that file when configuring Postman.');
} catch (error) {
  unlinkSync(tokenFilePath);
  throw error;
} finally {
  await prisma.$disconnect();
}
