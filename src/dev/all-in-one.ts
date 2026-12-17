/**
 * Modo demostración: API + worker + simulador SMPP en un solo proceso, con cola en memoria.
 * Solo para probar en un computador sin Docker ni RabbitMQ. No usar en producción.
 *   DATABASE_URL=... ADMIN_TOKEN=... npm run dev:all
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../api/app.js';
import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { migrate } from '../migrate.js';
import { MemoryQueue } from '../queue/index.js';
import { AccountService } from '../services/accounts.js';
import { CampaignService } from '../services/campaigns.js';
import { MessageService } from '../services/messages.js';
import { ReportService } from '../services/reports.js';
import { createHttpNotifier } from '../services/webhooks.js';
import { SmppSimulator } from '../simulator/smpp-simulator.js';
import { SmppClient } from '../worker/smpp-client.js';
import { SmsWorker } from '../worker/sms-worker.js';

process.env.SMPP_HOST ??= '127.0.0.1';
const config = loadConfig();
const db = createPool(config.databaseUrl);
await migrate(db);

const sim = new SmppSimulator({ port: config.smpp.port, systemId: config.smpp.systemId, password: config.smpp.password });
await sim.start();
const smpp = new SmppClient({ ...config.smpp, host: '127.0.0.1' });
await smpp.start();

const queue = new MemoryQueue();
const accounts = new AccountService(db, config.defaultSmsPriceCop);
const messages = new MessageService({ db, queue, notify: createHttpNotifier() });
const campaigns = new CampaignService(db, accounts, messages);
const worker = new SmsWorker({ db, queue, messages, smpp, providerName: 'simulador', schedulerIntervalMs: 10_000 });
await worker.start();

const app = await buildApp({
  accounts,
  messages,
  campaigns,
  reports: new ReportService(db),
  adminToken: config.adminToken,
  webDir: join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'dist'),
});
await app.listen({ port: config.port, host: '0.0.0.0' });
await campaigns.resumePending();
console.log(`Demostración lista en http://localhost:${config.port} (administración en /administracion)`);
