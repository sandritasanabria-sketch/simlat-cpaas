import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { z, ZodError } from 'zod';
import { ApiError } from '../errors.js';
import { safeEqual } from '../lib/crypto.js';
import { analyzeSms } from '../lib/sms-encoding.js';
import { CATEGORIES } from '../compliance/rules.js';
import { AccountService, publicAccount, publicTemplate, type Account, type Template } from '../services/accounts.js';
import { MessageService, publicMessage } from '../services/messages.js';
import { CampaignService, publicCampaign } from '../services/campaigns.js';
import { ReportService } from '../services/reports.js';
import { parseSpreadsheet, SpreadsheetError } from '../lib/spreadsheet.js';

declare module 'fastify' {
  interface FastifyRequest {
    account?: Account;
  }
}

export interface AppDeps {
  accounts: AccountService;
  messages: MessageService;
  campaigns: CampaignService;
  reports: ReportService;
  adminToken: string;
  /** Carpeta con el portal web compilado (web/dist). */
  webDir?: string;
  logger?: boolean;
  rateLimitPerMinute?: number;
}

const sendSchema = z.object({
  to: z.string().min(7).max(20),
  templateId: z.uuid(),
  variables: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  sender: z.string().min(3).max(11),
  clientRef: z.string().max(100).optional(),
  scheduleAt: z.iso.datetime({ offset: true }).optional(),
  outsideHours: z.enum(['defer', 'reject']).optional(),
  transliterate: z.boolean().optional(),
});

const bulkSchema = z.object({
  templateId: z.uuid(),
  sender: z.string().min(3).max(11),
  scheduleAt: z.iso.datetime({ offset: true }).optional(),
  outsideHours: z.enum(['defer', 'reject']).optional(),
  transliterate: z.boolean().optional(),
  messages: z
    .array(
      z.object({
        to: z.string().min(7).max(20),
        variables: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
        clientRef: z.string().max(100).optional(),
      }),
    )
    .min(1)
    .max(10_000),
});

const idParam = z.object({ id: z.uuid() });

function account(req: FastifyRequest): Account {
  if (!req.account) throw new ApiError(401, 'UNAUTHORIZED', 'Falta la llave de API');
  return req.account;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // Detrás de Caddy (u otro proxy) TRUST_PROXY=true para ver la IP real del cliente.
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 10 * 1024 * 1024, trustProxy: process.env.TRUST_PROXY === 'true' });
  const { accounts, messages, campaigns, reports } = deps;

  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 1 } });

  await app.register(rateLimit, {
    max: deps.rateLimitPerMinute ?? 1200,
    timeWindow: '1 minute',
    keyGenerator: (req) => String(req.headers.authorization ?? req.ip),
    errorResponseBuilder: () => ({ error: { code: 'RATE_LIMITED', message: 'Demasiadas solicitudes' } }),
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof SpreadsheetError) {
      return reply.status(400).send({ error: { code: 'INVALID_FILE', message: err.message } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Datos inválidos', details: err.issues } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      return reply.status(status).send({ error: { code: 'BAD_REQUEST', message: (err as Error).message } });
    }
    app.log.error(err);
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Error interno' } });
  });

  app.get('/health', async () => ({ ok: true }));

  // ---------- API de clientes (/v1) ----------
  await app.register(async (v1) => {
    v1.addHook('onRequest', async (req) => {
      const header = req.headers.authorization ?? '';
      const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!key) throw new ApiError(401, 'UNAUTHORIZED', 'Falta la llave de API (Authorization: Bearer ...)');
      const acc = await accounts.authenticate(key);
      if (!acc) throw new ApiError(401, 'UNAUTHORIZED', 'Llave de API inválida');
      req.account = acc;
    });

    v1.get('/account', async (req) => publicAccount(account(req)));

    v1.get('/account/ledger', async (req) => {
      const q = z.object({ limit: z.coerce.number().int().min(1).max(1000).optional() }).parse(req.query);
      return { items: await accounts.ledger(account(req).id, q.limit) };
    });

    v1.put('/account/webhook', async (req) => {
      const body = z.object({ url: z.url().nullable() }).parse(req.body);
      const updated = await accounts.setWebhook(account(req).id, body.url);
      return { webhookUrl: updated.webhook_url, signingSecret: updated.webhook_secret };
    });

    v1.get('/senders', async (req) => ({ items: await accounts.listSenders(account(req).id) }));

    v1.post('/templates', async (req, reply) => {
      const body = z
        .object({ name: z.string().min(1).max(100), category: z.enum(CATEGORIES), body: z.string().min(1).max(1530) })
        .parse(req.body);
      const t = await accounts.createTemplate(account(req).id, body);
      return reply.status(201).send(publicTemplate(t));
    });

    v1.get('/templates', async (req) => ({ items: (await accounts.listTemplates(account(req).id)).map(publicTemplate) }));

    v1.post('/sms/preview', async (req) => {
      const body = z.object({ text: z.string().min(1).max(5000) }).parse(req.body);
      const info = analyzeSms(body.text);
      return { ...info, priceCop: info.segments * Number(account(req).sms_price_cop) };
    });

    v1.post('/sms', async (req, reply) => {
      const body = sendSchema.parse(req.body);
      const msg = await messages.submit(account(req), {
        ...body,
        scheduleAt: body.scheduleAt ? new Date(body.scheduleAt) : undefined,
      });
      return reply.status(202).send(publicMessage(msg));
    });

    v1.post('/sms/bulk', async (req, reply) => {
      const body = bulkSchema.parse(req.body);
      const acc = account(req);
      const cache = new Map<string, Template>();
      const results = [];
      let accepted = 0;
      for (const item of body.messages) {
        try {
          const msg = await messages.submit(
            acc,
            {
              to: item.to,
              variables: item.variables,
              clientRef: item.clientRef,
              templateId: body.templateId,
              sender: body.sender,
              scheduleAt: body.scheduleAt ? new Date(body.scheduleAt) : undefined,
              outsideHours: body.outsideHours,
              transliterate: body.transliterate,
            },
            cache,
          );
          accepted++;
          results.push({ to: item.to, clientRef: item.clientRef ?? null, id: msg.id, status: msg.status });
        } catch (err) {
          if (!(err instanceof ApiError)) throw err;
          results.push({ to: item.to, clientRef: item.clientRef ?? null, error: { code: err.code, message: err.message } });
        }
      }
      return reply.status(202).send({ accepted, rejected: body.messages.length - accepted, results });
    });

    v1.get('/sms', async (req) => {
      const q = z
        .object({
          status: z.enum(['scheduled', 'queued', 'sent', 'delivered', 'failed', 'cancelled']).optional(),
          to: z.string().optional(),
          clientRef: z.string().optional(),
          before: z.iso.datetime({ offset: true }).optional(),
          limit: z.coerce.number().int().min(1).max(1000).optional(),
        })
        .parse(req.query);
      const rows = await messages.list(account(req).id, { ...q, before: q.before ? new Date(q.before) : undefined });
      return { items: rows.map(publicMessage) };
    });

    v1.get('/sms/stats', async (req) => {
      const q = z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) }).parse(req.query);
      return { items: await messages.stats(account(req).id, new Date(q.from), new Date(q.to)) };
    });

    v1.get('/sms/:id', async (req) => {
      const { id } = idParam.parse(req.params);
      return publicMessage(await messages.get(account(req).id, id));
    });

    v1.delete('/sms/:id', async (req) => {
      const { id } = idParam.parse(req.params);
      return publicMessage(await messages.cancel(account(req).id, id));
    });

    // ----- Campañas -----
    v1.post('/campaigns/uploads', async (req, reply) => {
      const file = await req.file();
      if (!file) throw new ApiError(400, 'INVALID_FILE', 'Adjunta un archivo .xlsx o .csv');
      const buffer = await file.toBuffer();
      const sheet = await parseSpreadsheet(file.filename, buffer);
      return reply.status(201).send(await campaigns.saveUpload(account(req).id, file.filename, sheet));
    });

    const campaignInput = z.object({
      uploadId: z.uuid(),
      templateId: z.uuid(),
      sender: z.string().min(3).max(11),
      phoneColumn: z.string().min(1),
      variableMap: z.record(z.string(), z.string()).default({}),
      scheduleAt: z.iso.datetime({ offset: true }).optional(),
      outsideHours: z.enum(['defer', 'reject']).optional(),
      transliterate: z.boolean().optional(),
    });

    v1.post('/campaigns/preview', async (req) => {
      const body = campaignInput.parse(req.body);
      return campaigns.preview(account(req), { ...body, scheduleAt: body.scheduleAt ? new Date(body.scheduleAt) : undefined });
    });

    v1.post('/campaigns', async (req, reply) => {
      const body = campaignInput.extend({ name: z.string().min(1).max(200) }).parse(req.body);
      const c = await campaigns.create(account(req), { ...body, scheduleAt: body.scheduleAt ? new Date(body.scheduleAt) : undefined });
      return reply.status(201).send(publicCampaign(c));
    });

    v1.get('/campaigns', async (req) => ({ items: (await campaigns.list(account(req).id)).map(publicCampaign) }));

    v1.get('/campaigns/:id', async (req) => {
      const { id } = idParam.parse(req.params);
      const c = await campaigns.get(account(req).id, id);
      return { ...publicCampaign(c), byStatus: await campaigns.statusBreakdown(id) };
    });

    v1.get('/campaigns/:id/errors', async (req) => {
      const { id } = idParam.parse(req.params);
      return { items: await campaigns.errors(account(req).id, id) };
    });

    v1.post('/campaigns/:id/stop', async (req) => {
      const { id } = idParam.parse(req.params);
      return publicCampaign(await campaigns.stop(account(req).id, id));
    });

    v1.get('/campaigns/:id/export.csv', async (req, reply) => {
      const { id } = idParam.parse(req.params);
      const c = await campaigns.get(account(req).id, id);
      const csv = await reports.messagesCsv(account(req).id, { campaignId: c.id });
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="campana-${c.id.slice(0, 8)}.csv"`)
        .send(csv);
    });

    // ----- Reportes -----
    const range = z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) });

    v1.get('/reports/daily', async (req) => {
      const q = range.parse(req.query);
      return { items: await reports.daily(account(req).id, new Date(q.from), new Date(q.to)) };
    });

    v1.get('/reports/messages.csv', async (req, reply) => {
      const q = range.parse(req.query);
      const csv = await reports.messagesCsv(account(req).id, { from: new Date(q.from), to: new Date(q.to) });
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="mensajes.csv"')
        .send(csv);
    });

    v1.get('/opt-outs', async (req) => ({ items: await accounts.listOptOuts(account(req).id) }));

    v1.post('/opt-outs', async (req, reply) => {
      const body = z.object({ phone: z.string() }).parse(req.body);
      const phone = await accounts.addOptOut(account(req).id, body.phone);
      return reply.status(201).send({ phone });
    });

    v1.delete('/opt-outs/:phone', async (req, reply) => {
      const { phone } = z.object({ phone: z.string() }).parse(req.params);
      await accounts.removeOptOut(account(req).id, phone);
      return reply.status(204).send();
    });
  }, { prefix: '/v1' });

  // ---------- Administración (/admin), uso interno de SIMLAT ----------
  await app.register(async (admin) => {
    admin.addHook('onRequest', async (req) => {
      const token = String(req.headers['x-admin-token'] ?? '');
      if (!token || !safeEqual(token, deps.adminToken)) throw new ApiError(401, 'UNAUTHORIZED', 'Token de administración inválido');
    });

    admin.post('/accounts', async (req, reply) => {
      const body = z
        .object({
          name: z.string().min(2).max(200),
          nit: z.string().max(30).optional(),
          parentId: z.uuid().optional(),
          smsPriceCop: z.number().positive().optional(),
        })
        .parse(req.body);
      const { account: acc, apiKey } = await accounts.create(body);
      return reply.status(201).send({ account: publicAccount(acc), apiKey });
    });

    admin.get('/accounts', async () => ({ items: (await accounts.list()).map(publicAccount) }));

    admin.get('/accounts/:id', async (req) => {
      const { id } = idParam.parse(req.params);
      return publicAccount(await accounts.get(id));
    });

    admin.post('/accounts/:id/api-keys', async (req, reply) => {
      const { id } = idParam.parse(req.params);
      return reply.status(201).send({ apiKey: await accounts.createApiKey(id) });
    });

    admin.post('/accounts/:id/status', async (req) => {
      const { id } = idParam.parse(req.params);
      const body = z.object({ status: z.enum(['active', 'suspended']) }).parse(req.body);
      return publicAccount(await accounts.setStatus(id, body.status));
    });

    admin.post('/accounts/:id/topup', async (req) => {
      const { id } = idParam.parse(req.params);
      const body = z.object({ amountCop: z.number().positive(), note: z.string().max(200).optional() }).parse(req.body);
      return publicAccount(await accounts.topUp(id, body.amountCop, body.note));
    });

    admin.post('/accounts/:id/senders', async (req, reply) => {
      const { id } = idParam.parse(req.params);
      const body = z.object({ value: z.string(), type: z.enum(['short_code', 'alphanumeric']) }).parse(req.body);
      return reply.status(201).send(await accounts.addSender(id, body.value, body.type));
    });

    admin.get('/templates/pending', async () => ({
      items: (await accounts.listPendingTemplates()).map((t) => ({ ...publicTemplate(t), accountId: t.account_id, accountName: t.account_name })),
    }));

    admin.post('/templates/:id/approve', async (req) => {
      const { id } = idParam.parse(req.params);
      return publicTemplate(await accounts.reviewTemplate(id, 'approved'));
    });

    admin.post('/templates/:id/reject', async (req) => {
      const { id } = idParam.parse(req.params);
      const body = z.object({ reason: z.string().min(3).max(500) }).parse(req.body);
      return publicTemplate(await accounts.reviewTemplate(id, 'rejected', body.reason));
    });
  }, { prefix: '/admin' });

  // ---------- Portal web ----------
  if (deps.webDir && existsSync(deps.webDir)) {
    await app.register(fastifyStatic, { root: deps.webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !/^\/(v1|admin)(\/|\?|$)/.test(req.url)) {
        return reply.sendFile('index.html');
      }
      return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Ruta no encontrada' } });
    });
  }

  return app;
}
