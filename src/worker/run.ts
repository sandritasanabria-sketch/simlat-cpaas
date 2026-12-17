import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { MemoryQueue, RabbitQueue, type Queue } from '../queue/index.js';
import { MessageService } from '../services/messages.js';
import { createHttpNotifier } from '../services/webhooks.js';
import { SmppClient } from './smpp-client.js';
import { SmsWorker } from './sms-worker.js';

const config = loadConfig();
const db = createPool(config.databaseUrl);
if (!config.rabbitUrl) {
  console.error('El worker necesita RABBITMQ_URL (la cola en memoria solo sirve dentro de un mismo proceso).');
  process.exit(1);
}
const queue: Queue = config.rabbitUrl ? await RabbitQueue.connect(config.rabbitUrl) : new MemoryQueue();
const messages = new MessageService({ db, queue, notify: createHttpNotifier() });
const smpp = new SmppClient(config.smpp);
smpp.on('connection_error', (e: Error) => console.error(`[smpp] ${e.message}`));
smpp.on('bound', () => console.log(`[smpp] Conectado a ${config.smpp.host}:${config.smpp.port}`));

console.log('Conectando al proveedor SMPP...');
await smpp.start();
const worker = new SmsWorker({ db, queue, messages, smpp, providerName: config.smpp.providerName });
await worker.start();
console.log('Worker de SMS en marcha');

const shutdown = async () => {
  console.log('Cerrando worker...');
  worker.stop();
  await queue.close();
  await smpp.stop();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
