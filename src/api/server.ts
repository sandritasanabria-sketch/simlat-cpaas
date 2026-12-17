import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { migrate } from '../migrate.js';
import { MemoryQueue, RabbitQueue, type Queue } from '../queue/index.js';
import { AccountService } from '../services/accounts.js';
import { MessageService } from '../services/messages.js';
import { createHttpNotifier } from '../services/webhooks.js';
import { buildApp } from './app.js';

const config = loadConfig();
const db = createPool(config.databaseUrl);
if (process.env.AUTO_MIGRATE !== 'false') await migrate(db);

let queue: Queue;
if (config.rabbitUrl) {
  queue = await RabbitQueue.connect(config.rabbitUrl);
} else {
  console.warn('RABBITMQ_URL no está definida: se usa una cola en memoria (solo para pruebas locales).');
  queue = new MemoryQueue();
}

const app = await buildApp({
  accounts: new AccountService(db, config.defaultSmsPriceCop),
  messages: new MessageService({ db, queue, notify: createHttpNotifier() }),
  adminToken: config.adminToken,
  logger: true,
});

await app.listen({ port: config.port, host: '0.0.0.0' });

const shutdown = async () => {
  await app.close();
  await queue.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
