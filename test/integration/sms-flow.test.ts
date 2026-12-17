import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../src/api/app.js';
import { createPool, type Db } from '../../src/db.js';
import { signPayload } from '../../src/lib/crypto.js';
import { migrate } from '../../src/migrate.js';
import { MemoryQueue } from '../../src/queue/index.js';
import { AccountService } from '../../src/services/accounts.js';
import { MessageService } from '../../src/services/messages.js';
import { createHttpNotifier, type StatusEvent } from '../../src/services/webhooks.js';
import { SmppSimulator } from '../../src/simulator/smpp-simulator.js';
import { SmppClient } from '../../src/worker/smpp-client.js';
import { SmsWorker } from '../../src/worker/sms-worker.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const ADMIN = 'admin-test-token';
const bog = (iso: string) => new Date(`${iso}-05:00`);

async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Tiempo de espera agotado');
}

describe.skipIf(!DB_URL)('flujo completo de SMS (API + cola + SMPP + DLR + webhooks)', () => {
  let db: Db;
  let app: FastifyInstance;
  let sim: SmppSimulator;
  let smpp: SmppClient;
  let worker: SmsWorker;
  let queue: MemoryQueue;
  let hook: Server;
  let hookUrl: string;
  const events: { body: StatusEvent; signature: string; raw: string }[] = [];
  let clock = bog('2026-12-16T10:00:00'); // miércoles 10:00

  let apiKey: string;
  let accountId: string;
  let secret: string;
  const templates: Record<string, string> = {};
  const auth = () => ({ authorization: `Bearer ${apiKey}` });

  beforeAll(async () => {
    // Base limpia
    const url = new URL(DB_URL!);
    const dbName = `simlat_it_${Date.now()}`;
    const admin = new pg.Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    url.pathname = `/${dbName}`;
    db = createPool(url.toString());
    await migrate(db, () => {});

    hook = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        events.push({ body: JSON.parse(raw), signature: String(req.headers['x-simlat-signature']), raw });
        res.end('ok');
      });
    });
    await new Promise<void>((r) => hook.listen(0, '127.0.0.1', () => r()));
    hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook`;
    process.env.ALLOW_HTTP_WEBHOOKS = 'true';

    sim = new SmppSimulator({ port: 0, systemId: 'sys', password: 'pwd', dlrDelayMs: 50 });
    await sim.start();
    smpp = new SmppClient({ host: '127.0.0.1', port: sim.port, systemId: 'sys', password: 'pwd', throughputPerSecond: 200 });
    await smpp.start();

    queue = new MemoryQueue();
    const messages = new MessageService({ db, queue, notify: createHttpNotifier({ retries: 0 }), now: () => clock });
    worker = new SmsWorker({ db, queue, messages, smpp, providerName: 'simulador', schedulerIntervalMs: 3_600_000, log: () => {} });
    await worker.start(5);
    app = await buildApp({ accounts: new AccountService(db, 30), messages, adminToken: ADMIN });

    // Alta de cliente, saldo, remitente y plantillas
    const created = await app.inject({
      method: 'POST',
      url: '/admin/accounts',
      headers: { 'x-admin-token': ADMIN },
      payload: { name: 'Banco Ejemplo SAS', nit: '900123456-7', smsPriceCop: 30 },
    });
    expect(created.statusCode).toBe(201);
    apiKey = created.json().apiKey;
    accountId = created.json().account.id;

    await app.inject({ method: 'POST', url: `/admin/accounts/${accountId}/topup`, headers: { 'x-admin-token': ADMIN }, payload: { amountCop: 1000 } });
    const sender = await app.inject({
      method: 'POST',
      url: `/admin/accounts/${accountId}/senders`,
      headers: { 'x-admin-token': ADMIN },
      payload: { value: '89123', type: 'short_code' },
    });
    expect(sender.statusCode).toBe(201);

    const wh = await app.inject({ method: 'PUT', url: '/v1/account/webhook', headers: auth(), payload: { url: hookUrl } });
    secret = wh.json().signingSecret;

    for (const [name, category, body] of [
      ['otp', 'transactional', 'Tu codigo de verificacion es {{codigo}}. No lo compartas.'],
      ['promo', 'marketing', 'Hola {{nombre}}, tienes 20% de descuento. Responde SALIR para no recibir mas.'],
      ['cobro', 'collection', 'Recuerda pagar tu cuota de {{valor}} antes del {{fecha}}.'],
      ['largo', 'transactional', '{{texto}}'],
    ] as const) {
      const t = await app.inject({ method: 'POST', url: '/v1/templates', headers: auth(), payload: { name, category, body } });
      expect(t.statusCode).toBe(201);
      templates[name] = t.json().id;
      if (name !== 'largo') {
        const ok = await app.inject({ method: 'POST', url: `/admin/templates/${t.json().id}/approve`, headers: { 'x-admin-token': ADMIN } });
        expect(ok.json().status).toBe('approved');
      }
    }
  });

  afterAll(async () => {
    await queue?.idle();
    await waitFor(async () => {
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM messages WHERE status IN ('queued', 'sent')`);
      return rows[0].n === 0;
    }).catch(() => {});
    worker?.stop();
    await app?.close();
    await smpp?.stop();
    await sim?.stop();
    await new Promise<void>((r) => (hook ? hook.close(() => r()) : r()));
    await db?.end();
  });

  const send = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/v1/sms', headers: auth(), payload });
  const getMsg = async (id: string) => (await app.inject({ method: 'GET', url: `/v1/sms/${id}`, headers: auth() })).json();
  const balance = async () => (await app.inject({ method: 'GET', url: '/v1/account', headers: auth() })).json().balanceCop;

  it('rechaza solicitudes sin llave o con llave inválida', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/account' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/account', headers: { authorization: 'Bearer x' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/admin/accounts', payload: {} })).statusCode).toBe(401);
  });

  it('envía un OTP, recibe el DLR, cobra y notifica por webhook firmado', async () => {
    const res = await send({ to: '300 123 4567', templateId: templates.otp, variables: { codigo: '482913' }, sender: '89123', clientRef: 'otp-1' });
    expect(res.statusCode).toBe(202);
    const msg = res.json();
    expect(msg).toMatchObject({ to: '573001234567', status: 'queued', segments: 1, encoding: 'GSM7', priceCop: 30 });

    const done = await waitFor(async () => {
      const m = await getMsg(msg.id);
      return m.status === 'delivered' && m;
    });
    expect(done.doneAt).toBeTruthy();
    expect(await balance()).toBe(970);

    const ev = await waitFor(async () => events.find((e) => e.body.messageId === msg.id));
    expect(ev.body).toMatchObject({ status: 'delivered', clientRef: 'otp-1', to: '573001234567' });
    expect(ev.signature).toBe(signPayload(secret, ev.raw));

    const part = sim.submitted.find((p) => p.to === '573001234567')!;
    expect(part).toMatchObject({ from: '89123', dataCoding: 0, text: 'Tu codigo de verificacion es 482913. No lo compartas.' });
  });

  it('si el operador no entrega, marca fallido y devuelve el saldo', async () => {
    const before = await balance();
    const res = await send({ to: '3001230000', templateId: templates.otp, variables: { codigo: '1' }, sender: '89123' });
    const id = res.json().id;
    const m = await waitFor(async () => {
      const x = await getMsg(id);
      return x.status === 'failed' && x;
    });
    expect(m.errorCode).toBe('DLR_001');
    expect(await balance()).toBe(before);
    const ledger = (await app.inject({ method: 'GET', url: '/v1/account/ledger', headers: auth() })).json().items;
    expect(ledger[0]).toMatchObject({ reason: 'sms_refund', amountCop: 30, messageId: id });
  });

  it('mensaje largo con tildes: UCS-2 en 2 partes con UDH, entregado cuando llegan ambos DLR', async () => {
    await app.inject({ method: 'POST', url: `/admin/templates/${templates.largo}/approve`, headers: { 'x-admin-token': ADMIN } });
    const texto = 'Información: '.repeat(8); // 104 caracteres con "ó" -> UCS-2, 2 segmentos
    const res = await send({ to: '3157654321', templateId: templates.largo, variables: { texto }, sender: '89123' });
    expect(res.json()).toMatchObject({ encoding: 'UCS2', segments: 2, priceCop: 60 });
    await waitFor(async () => (await getMsg(res.json().id)).status === 'delivered');

    const parts = sim.submitted.filter((p) => p.to === '573157654321');
    expect(parts).toHaveLength(2);
    expect(parts.every((p) => p.dataCoding === 8 && (p.esmClass & 0x40) !== 0)).toBe(true);
    expect(parts.map((p) => [p.udh?.[3], p.udh?.[4]])).toEqual([[2, 1], [2, 2]]);
    expect(parts.map((p) => p.text).join('')).toBe(texto);
  });

  it('con transliterate=true el mismo texto sale en GSM-7 y cuesta menos', async () => {
    const preview = await app.inject({ method: 'POST', url: '/v1/sms/preview', headers: auth(), payload: { text: 'Información: '.repeat(8) } });
    expect(preview.json()).toMatchObject({ encoding: 'UCS2', segments: 2 });
    const res = await send({ to: '3157654322', templateId: templates.largo, variables: { texto: 'Información: '.repeat(8) }, sender: '89123', transliterate: true });
    expect(res.json()).toMatchObject({ encoding: 'GSM7', segments: 1, priceCop: 30 });
  });

  it('marketing en domingo queda programado para el lunes 7:00 y sale cuando llega la hora', async () => {
    clock = bog('2026-12-20T10:00:00'); // domingo
    const res = await send({ to: '3001112233', templateId: templates.promo, variables: { nombre: 'Ana' }, sender: '89123' });
    expect(res.json()).toMatchObject({ status: 'scheduled', sendAt: bog('2026-12-21T07:00:00').toISOString() });

    clock = bog('2026-12-21T07:00:30');
    const svc = new MessageService({ db, queue, notify: async () => {}, now: () => clock });
    expect(await svc.promoteScheduled()).toBe(1);
    await waitFor(async () => (await getMsg(res.json().id)).status === 'delivered');
    clock = bog('2026-12-16T10:00:00');
  });

  it('con outsideHours=reject rechaza fuera de horario', async () => {
    clock = bog('2026-12-16T21:00:00');
    const res = await send({ to: '3001112233', templateId: templates.promo, variables: { nombre: 'Ana' }, sender: '89123', outsideHours: 'reject' });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('OUTSIDE_CONTACT_HOURS');
    clock = bog('2026-12-16T10:00:00');
  });

  it('cancelar un programado devuelve el saldo', async () => {
    const before = await balance();
    const res = await send({ to: '3001112244', templateId: templates.promo, variables: { nombre: 'Luis' }, sender: '89123', scheduleAt: bog('2026-12-17T09:00:00').toISOString() });
    expect(res.json().status).toBe('scheduled');
    expect(await balance()).toBe(before - 30);
    const del = await app.inject({ method: 'DELETE', url: `/v1/sms/${res.json().id}`, headers: auth() });
    expect(del.json().status).toBe('cancelled');
    expect(await balance()).toBe(before);
  });

  it('responder SALIR al código corto da de baja al número para marketing, pero no para OTP', async () => {
    sim.sendMo('573001112233', '89123', 'Salir');
    await waitFor(async () => {
      const list = (await app.inject({ method: 'GET', url: '/v1/opt-outs', headers: auth() })).json().items;
      return list.some((o: { phone: string }) => o.phone === '573001112233');
    });
    const promo = await send({ to: '3001112233', templateId: templates.promo, variables: { nombre: 'Ana' }, sender: '89123' });
    expect(promo.statusCode).toBe(422);
    expect(promo.json().error.code).toBe('OPTED_OUT');
    const otp = await send({ to: '3001112233', templateId: templates.otp, variables: { codigo: '9' }, sender: '89123' });
    expect(otp.statusCode).toBe(202);
  });

  it('cobranza: un solo mensaje por persona al día', async () => {
    const first = await send({ to: '3209998877', templateId: templates.cobro, variables: { valor: '$150.000', fecha: '20/12' }, sender: '89123' });
    expect(first.statusCode).toBe(202);
    const second = await send({ to: '3209998877', templateId: templates.cobro, variables: { valor: '$150.000', fecha: '20/12' }, sender: '89123' });
    expect(second.statusCode).toBe(422);
    expect(second.json().error.code).toBe('COLLECTION_DAILY_LIMIT');
  });

  it('valida plantilla aprobada, remitente, variables y saldo', async () => {
    const pending = await app.inject({ method: 'POST', url: '/v1/templates', headers: auth(), payload: { name: 'nueva', category: 'marketing', body: 'Hola' } });
    const r1 = await send({ to: '3001234567', templateId: pending.json().id, sender: '89123' });
    expect(r1.json().error.code).toBe('TEMPLATE_NOT_APPROVED');
    const r2 = await send({ to: '3001234567', templateId: templates.otp, variables: { codigo: '1' }, sender: '99999' });
    expect(r2.json().error.code).toBe('SENDER_NOT_ALLOWED');
    const r3 = await send({ to: '3001234567', templateId: templates.otp, sender: '89123' });
    expect(r3.json().error.code).toBe('TEMPLATE_VARIABLES');
    const r4 = await send({ to: '6011234567', templateId: templates.otp, variables: { codigo: '1' }, sender: '89123' });
    expect(r4.json().error.code).toBe('INVALID_PHONE');

    const poor = await app.inject({ method: 'POST', url: '/admin/accounts', headers: { 'x-admin-token': ADMIN }, payload: { name: 'Sin saldo' } });
    const r5 = await app.inject({
      method: 'POST',
      url: '/v1/sms',
      headers: { authorization: `Bearer ${poor.json().apiKey}` },
      payload: { to: '3001234567', templateId: templates.otp, variables: { codigo: '1' }, sender: '89123' },
    });
    expect(r5.statusCode).toBe(404); // la plantilla es de otra cuenta
  });

  it('envío masivo: acepta los válidos y reporta los rechazados uno por uno', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/sms/bulk',
      headers: auth(),
      payload: {
        templateId: templates.otp,
        sender: '89123',
        messages: [
          { to: '3100000001', variables: { codigo: '11' }, clientRef: 'a' },
          { to: '6011234567', variables: { codigo: '12' }, clientRef: 'b' },
          { to: '3100000003', variables: { codigo: '13' }, clientRef: 'c' },
        ],
      },
    });
    expect(res.statusCode).toBe(202);
    const body = res.json();
    expect(body).toMatchObject({ accepted: 2, rejected: 1 });
    expect(body.results[1].error.code).toBe('INVALID_PHONE');
    await queue.idle();
  });

  it('se queda sin saldo y responde 402', async () => {
    const current = await balance();
    const left = Math.floor(current / 30);
    for (let i = 0; i < left; i++) {
      const r = await send({ to: `31155${String(i).padStart(2, '0')}111`, templateId: templates.otp, variables: { codigo: String(i) }, sender: '89123' });
      expect(r.statusCode).toBe(202);
    }
    const r = await send({ to: '3119999999', templateId: templates.otp, variables: { codigo: 'x' }, sender: '89123' });
    expect(r.statusCode).toBe(402);
    expect(r.json().error.code).toBe('INSUFFICIENT_BALANCE');
  });
});
