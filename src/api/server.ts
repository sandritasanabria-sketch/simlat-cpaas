import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { migrate } from '../migrate.js';
import { MemoryQueue, RabbitQueue, type Queue } from '../queue/index.js';
import { AccountService } from '../services/accounts.js';
import { MessageService } from '../services/messages.js';
import { createHttpNotifier } from '../services/webhooks.js';
import { CampaignService } from '../services/campaigns.js';
import { ReportService } from '../services/reports.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

const accounts = new AccountService(db, config.defaultSmsPriceCop);
const messages = new MessageService({ db, queue, notify: createHttpNotifier() });
const campaigns = new CampaignService(db, accounts, messages);

const app = await buildApp({
  accounts,
  messages,
  campaigns,
  reports: new ReportService(db),
  adminToken: config.adminToken,
  webDir: process.env.WEB_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'dist'),
  logger: true,
});

await app.listen({ port: config.port, host: '0.0.0.0' });
const resumed = await campaigns.resumePending();
if (resumed) console.log(`Campañas reanudadas: ${resumed}`);

const shutdown = async () => {
  await app.close();
  await queue.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
