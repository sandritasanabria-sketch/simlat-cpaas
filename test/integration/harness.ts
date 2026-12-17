import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../src/api/app.js';
import { createPool, type Db } from '../../src/db.js';
import { migrate } from '../../src/migrate.js';
import { MemoryQueue } from '../../src/queue/index.js';
import { AccountService } from '../../src/services/accounts.js';
import { CampaignService } from '../../src/services/campaigns.js';
import { MessageService } from '../../src/services/messages.js';
import { ReportService } from '../../src/services/reports.js';
import { createHttpNotifier, type StatusEvent } from '../../src/services/webhooks.js';
import { SmppSimulator } from '../../src/simulator/smpp-simulator.js';
import { SmppClient } from '../../src/worker/smpp-client.js';
import { SmsWorker } from '../../src/worker/sms-worker.js';

export const ADMIN = 'admin-test-token';
export const bog = (iso: string) => new Date(`${iso}-05:00`);

export async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Tiempo de espera agotado');
}

export interface Harness {
  db: Db;
  app: FastifyInstance;
  sim: SmppSimulator;
  queue: MemoryQueue;
  campaigns: CampaignService;
  events: { body: StatusEvent; signature: string; raw: string }[];
  hookUrl: string;
  clock: { now: Date };
  close(): Promise<void>;
}

/** Levanta base de datos aislada, simulador SMPP, worker, API y un receptor de webhooks. */
export async function createHarness(databaseUrl: string): Promise<Harness> {
  const url = new URL(databaseUrl);
  const dbName = `simlat_it_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  url.pathname = `/${dbName}`;
  const db = createPool(url.toString());
  await migrate(db, () => {});

  const events: Harness['events'] = [];
  const hook: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      events.push({ body: JSON.parse(raw), signature: String(req.headers['x-simlat-signature']), raw });
      res.end('ok');
    });
  });
  await new Promise<void>((r) => hook.listen(0, '127.0.0.1', () => r()));
  const hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook`;
  process.env.ALLOW_HTTP_WEBHOOKS = 'true';

  const sim = new SmppSimulator({ port: 0, systemId: 'sys', password: 'pwd', dlrDelayMs: 50 });
  await sim.start();
  const smpp = new SmppClient({ host: '127.0.0.1', port: sim.port, systemId: 'sys', password: 'pwd', throughputPerSecond: 500 });
  await smpp.start();

  const clock = { now: bog('2026-12-16T10:00:00') };
  const queue = new MemoryQueue();
  const messages = new MessageService({ db, queue, notify: createHttpNotifier({ retries: 0 }), now: () => clock.now });
  const worker = new SmsWorker({ db, queue, messages, smpp, providerName: 'simulador', schedulerIntervalMs: 3_600_000, log: () => {} });
  await worker.start(5);
  const accounts = new AccountService(db, 30);
  const campaigns = new CampaignService(db, accounts, messages);
  const app = await buildApp({ accounts, messages, campaigns, reports: new ReportService(db), adminToken: ADMIN });

  return {
    db,
    app,
    sim,
    queue,
    campaigns,
    events,
    hookUrl,
    clock,
    async close() {
      await campaigns.idle();
      await queue.idle();
      await waitFor(async () => {
        const { rows } = await db.query(`SELECT count(*)::int AS n FROM messages WHERE status IN ('queued', 'sent')`);
        return rows[0].n === 0;
      }).catch(() => {});
      worker.stop();
      await app.close();
      await smpp.stop();
      await sim.stop();
      await new Promise<void>((r) => hook.close(() => r()));
      await db.end();
    },
  };
}

/** Crea una cuenta lista para enviar: saldo, código corto 89123 y plantillas aprobadas. */
export async function setupAccount(
  app: FastifyInstance,
  opts: { balance: number; templates: [name: string, category: string, body: string][] },
) {
  const created = await app.inject({
    method: 'POST',
    url: '/admin/accounts',
    headers: { 'x-admin-token': ADMIN },
    payload: { name: 'Banco Ejemplo SAS', nit: '900123456-7', smsPriceCop: 30 },
  });
  const apiKey: string = created.json().apiKey;
  const accountId: string = created.json().account.id;
  await app.inject({ method: 'POST', url: `/admin/accounts/${accountId}/topup`, headers: { 'x-admin-token': ADMIN }, payload: { amountCop: opts.balance } });
  await app.inject({
    method: 'POST',
    url: `/admin/accounts/${accountId}/senders`,
    headers: { 'x-admin-token': ADMIN },
    payload: { value: '89123', type: 'short_code' },
  });
  const auth = { authorization: `Bearer ${apiKey}` };
  const templates: Record<string, string> = {};
  for (const [name, category, body] of opts.templates) {
    const t = await app.inject({ method: 'POST', url: '/v1/templates', headers: auth, payload: { name, category, body } });
    templates[name] = t.json().id;
    await app.inject({ method: 'POST', url: `/admin/templates/${t.json().id}/approve`, headers: { 'x-admin-token': ADMIN } });
  }
  return { apiKey, accountId, auth, templates };
}
