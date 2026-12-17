import type pg from 'pg';
import type { Db } from '../db.js';
import { withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import { bogotaDate, evaluateCompliance, type MessageCategory } from '../compliance/rules.js';
import { analyzeSms, MAX_SEGMENTS, transliterateToGsm } from '../lib/sms-encoding.js';
import { renderTemplate, TemplateRenderError } from '../lib/templates.js';
import { InvalidPhoneError, normalizeColombianMobile } from '../lib/phone.js';
import { PRIORITY, type Queue } from '../queue/index.js';
import type { Account, Template } from './accounts.js';
import type { Notifier } from './webhooks.js';

export interface SendRequest {
  to: string;
  templateId: string;
  variables?: Record<string, string | number>;
  sender: string;
  clientRef?: string;
  scheduleAt?: Date;
  outsideHours?: 'defer' | 'reject';
  transliterate?: boolean;
  campaignId?: string;
  campaignRow?: number;
}

export interface MessageRow {
  id: string;
  account_id: string;
  template_id: string;
  sender: string;
  to_phone: string;
  body: string;
  category: MessageCategory;
  encoding: string;
  segments: number;
  price_cop: string;
  status: 'scheduled' | 'queued' | 'sent' | 'delivered' | 'failed' | 'cancelled';
  send_at: Date;
  client_ref: string | null;
  provider: string | null;
  provider_message_ids: string[];
  parts_delivered: number;
  error_code: string | null;
  error_detail: string | null;
  campaign_id: string | null;
  campaign_row: number | null;
  created_at: Date;
  sent_at: Date | null;
  done_at: Date | null;
}

export function publicMessage(m: MessageRow) {
  return {
    id: m.id,
    to: m.to_phone,
    sender: m.sender,
    templateId: m.template_id,
    category: m.category,
    body: m.body,
    encoding: m.encoding,
    segments: m.segments,
    priceCop: Number(m.price_cop),
    status: m.status,
    sendAt: m.send_at,
    clientRef: m.client_ref,
    errorCode: m.error_code,
    errorDetail: m.error_detail,
    campaignId: m.campaign_id,
    createdAt: m.created_at,
    sentAt: m.sent_at,
    doneAt: m.done_at,
  };
}

export interface MessageServiceDeps {
  db: Db;
  queue: Queue;
  notify: Notifier;
  now?: () => Date;
}

export class MessageService {
  private readonly db: Db;
  private readonly queue: Queue;
  private readonly notify: Notifier;
  private readonly now: () => Date;

  constructor(deps: MessageServiceDeps) {
    this.db = deps.db;
    this.queue = deps.queue;
    this.notify = deps.notify;
    this.now = deps.now ?? (() => new Date());
  }

  /** Valida, aplica reglas, cobra y encola. Lanza ApiError si se rechaza. */
  async submit(account: Account, req: SendRequest, cache?: Map<string, Template>): Promise<MessageRow> {
    if (account.status !== 'active') throw new ApiError(403, 'ACCOUNT_SUSPENDED', 'La cuenta está suspendida');

    let to: string;
    try {
      to = normalizeColombianMobile(req.to);
    } catch (err) {
      if (err instanceof InvalidPhoneError) throw new ApiError(400, 'INVALID_PHONE', err.message);
      throw err;
    }

    const template = await this.approvedTemplate(account.id, req.templateId, cache);
    if (!(await this.senderAllowed(account.id, req.sender, cache))) {
      throw new ApiError(403, 'SENDER_NOT_ALLOWED', `El remitente ${req.sender} no está aprobado para esta cuenta`);
    }

    let body: string;
    try {
      body = renderTemplate(template.body, req.variables);
    } catch (err) {
      if (err instanceof TemplateRenderError) throw new ApiError(400, 'TEMPLATE_VARIABLES', err.message);
      throw err;
    }
    if (req.transliterate) body = transliterateToGsm(body);
    const info = analyzeSms(body);
    if (info.segments > MAX_SEGMENTS) {
      throw new ApiError(400, 'MESSAGE_TOO_LONG', `El mensaje ocupa ${info.segments} segmentos (máximo ${MAX_SEGMENTS})`);
    }
    const price = Number((info.segments * Number(account.sms_price_cop)).toFixed(2));
    const now = this.now();

    const row = await withTransaction(this.db, async (c) => {
      // Serializa por destinatario para que el límite diario de cobranza no tenga carreras.
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${account.id}:${to}`]);

      const optedOut = await this.isOptedOut(c, account.id, to);
      const decision = await evaluateCompliance({
        category: template.category,
        requestedAt: req.scheduleAt ?? now,
        now,
        optedOut,
        outsideHours: req.outsideHours ?? 'defer',
        collectionContactsOn: (ymd) => this.collectionCount(c, account.id, to, ymd),
      });
      if (decision.action === 'reject') throw new ApiError(422, decision.code, decision.reason);

      const charged = await c.query(
        'UPDATE accounts SET balance_cop = balance_cop - $2 WHERE id = $1 AND balance_cop >= $2 RETURNING id',
        [account.id, price],
      );
      if (!charged.rowCount) throw new ApiError(402, 'INSUFFICIENT_BALANCE', 'Saldo insuficiente');

      const immediate = decision.at.getTime() <= now.getTime();
      const inserted = await c.query<MessageRow>(
        `INSERT INTO messages (account_id, template_id, sender, to_phone, body, category, encoding, segments,
                               price_cop, status, send_at, send_day_bogota, client_ref, campaign_id, campaign_row)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         ON CONFLICT (campaign_id, campaign_row) WHERE campaign_id IS NOT NULL DO NOTHING
         RETURNING *`,
        [
          account.id,
          template.id,
          req.sender,
          to,
          body,
          template.category,
          info.encoding,
          info.segments,
          price,
          immediate ? 'queued' : 'scheduled',
          decision.at,
          bogotaDate(decision.at),
          req.clientRef ?? null,
          req.campaignId ?? null,
          req.campaignRow ?? null,
        ],
      );
      const msg = inserted.rows[0];
      // La fila de la campaña ya se había procesado (reanudación tras un reinicio): se revierte el cobro.
      if (!msg) throw new ApiError(409, 'DUPLICATE_CAMPAIGN_ROW', 'Esta fila de la campaña ya fue procesada');
      await c.query(`INSERT INTO ledger (account_id, amount_cop, reason, message_id) VALUES ($1, $2, 'sms_charge', $3)`, [
        account.id,
        -price,
        msg.id,
      ]);
      return msg;
    });

    if (row.status === 'queued') await this.queue.publish({ messageId: row.id }, PRIORITY[row.category]);
    return row;
  }

  async get(accountId: string, id: string): Promise<MessageRow> {
    const { rows } = await this.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1 AND account_id = $2', [
      id,
      accountId,
    ]);
    if (!rows[0]) throw new ApiError(404, 'MESSAGE_NOT_FOUND', 'Mensaje no encontrado');
    return rows[0];
  }

  async list(accountId: string, filter: { status?: string; to?: string; clientRef?: string; limit?: number; before?: Date }) {
    const where = ['account_id = $1'];
    const params: unknown[] = [accountId];
    if (filter.status) {
      params.push(filter.status);
      where.push(`status = $${params.length}`);
    }
    if (filter.to) {
      params.push(normalizeColombianMobile(filter.to));
      where.push(`to_phone = $${params.length}`);
    }
    if (filter.clientRef) {
      params.push(filter.clientRef);
      where.push(`client_ref = $${params.length}`);
    }
    if (filter.before) {
      params.push(filter.before);
      where.push(`created_at < $${params.length}`);
    }
    params.push(Math.min(filter.limit ?? 100, 1000));
    const { rows } = await this.db.query<MessageRow>(
      `SELECT * FROM messages WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT $${params.length}`,
      params,
    );
    return rows;
  }

  /** Resumen por estado en un rango de fechas (para reportes). */
  async stats(accountId: string, from: Date, to: Date) {
    const { rows } = await this.db.query(
      `SELECT status, count(*)::int AS messages, coalesce(sum(segments), 0)::int AS segments,
              coalesce(sum(price_cop), 0)::float AS cost_cop
       FROM messages WHERE account_id = $1 AND created_at >= $2 AND created_at < $3
       GROUP BY status ORDER BY status`,
      [accountId, from, to],
    );
    return rows;
  }

  /** Cancela un mensaje programado y devuelve el saldo. */
  async cancel(accountId: string, id: string): Promise<MessageRow> {
    const msg = await withTransaction(this.db, async (c) => {
      const { rows } = await c.query<MessageRow>(
        `UPDATE messages SET status = 'cancelled', done_at = now()
         WHERE id = $1 AND account_id = $2 AND status = 'scheduled' RETURNING *`,
        [id, accountId],
      );
      if (!rows[0]) throw new ApiError(409, 'NOT_CANCELLABLE', 'Solo se pueden cancelar mensajes programados');
      await this.refund(c, rows[0], 'Cancelado por el cliente');
      return rows[0];
    });
    return msg;
  }

  // --- Usado por el worker ---

  /** Pasa a la cola los mensajes programados cuya hora ya llegó. */
  async promoteScheduled(limit = 1000): Promise<number> {
    const { rows } = await this.db.query<MessageRow>(
      `UPDATE messages SET status = 'queued'
       WHERE id IN (SELECT id FROM messages WHERE status = 'scheduled' AND send_at <= $1
                    ORDER BY send_at LIMIT $2 FOR UPDATE SKIP LOCKED)
       RETURNING *`,
      [this.now(), limit],
    );
    for (const m of rows) await this.queue.publish({ messageId: m.id }, PRIORITY[m.category]);
    return rows.length;
  }

  /** Toma el mensaje para envío; null si ya fue tomado (idempotencia ante reentregas de la cola). */
  async claimForSending(id: string, provider: string): Promise<MessageRow | null> {
    const { rows } = await this.db.query<MessageRow>(
      `UPDATE messages SET status = 'sent', provider = $2, sent_at = now()
       WHERE id = $1 AND status = 'queued' RETURNING *`,
      [id, provider],
    );
    return rows[0] ?? null;
  }

  async appendProviderId(id: string, providerId: string) {
    await this.db.query('UPDATE messages SET provider_message_ids = array_append(provider_message_ids, $2) WHERE id = $1', [
      id,
      providerId,
    ]);
  }

  async markFailed(id: string, errorCode: string, detail: string) {
    const msg = await withTransaction(this.db, async (c) => {
      const { rows } = await c.query<MessageRow>(
        `UPDATE messages SET status = 'failed', error_code = $2, error_detail = $3, done_at = now()
         WHERE id = $1 AND status IN ('queued', 'sent') RETURNING *`,
        [id, errorCode, detail],
      );
      if (!rows[0]) return null;
      await this.refund(c, rows[0], `Fallo: ${errorCode}`);
      return rows[0];
    });
    if (msg) await this.emitStatus(msg);
    return msg;
  }

  /**
   * Procesa un reporte de entrega (DLR) de una parte del mensaje.
   * Devuelve 'unknown' si aún no se conoce ese id del proveedor (el DLR llegó antes de guardar el id).
   */
  async applyDeliveryReport(providerMessageId: string, delivered: boolean, errorCode: string): Promise<MessageRow | null | 'unknown'> {
    const msg = await withTransaction(this.db, async (c) => {
      const { rows } = await c.query<MessageRow>(
        `SELECT * FROM messages WHERE provider_message_ids @> ARRAY[$1]::text[] FOR UPDATE`,
        [providerMessageId],
      );
      const current = rows[0];
      if (!current) return 'unknown' as const;
      if (current.status !== 'sent') return null;

      if (!delivered) {
        const res = await c.query<MessageRow>(
          `UPDATE messages SET status = 'failed', error_code = $2, error_detail = 'Rechazado por el operador', done_at = now()
           WHERE id = $1 RETURNING *`,
          [current.id, `DLR_${errorCode}`],
        );
        await this.refund(c, res.rows[0]!, `DLR fallido ${errorCode}`);
        return res.rows[0]!;
      }
      const res = await c.query<MessageRow>(
        `UPDATE messages SET parts_delivered = parts_delivered + 1,
           status = CASE WHEN parts_delivered + 1 >= segments THEN 'delivered' ELSE status END,
           done_at = CASE WHEN parts_delivered + 1 >= segments THEN now() ELSE done_at END
         WHERE id = $1 RETURNING *`,
        [current.id],
      );
      const updated = res.rows[0]!;
      return updated.status === 'delivered' ? updated : null;
    });
    if (msg && msg !== 'unknown') await this.emitStatus(msg);
    return msg;
  }

  async loadForSending(id: string): Promise<MessageRow | null> {
    const { rows } = await this.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  private async emitStatus(msg: MessageRow) {
    const { rows } = await this.db.query<{ webhook_url: string | null; webhook_secret: string }>(
      'SELECT webhook_url, webhook_secret FROM accounts WHERE id = $1',
      [msg.account_id],
    );
    const acc = rows[0];
    if (!acc?.webhook_url) return;
    // No se espera: el webhook no debe frenar el procesamiento.
    void this.notify(
      { url: acc.webhook_url, secret: acc.webhook_secret },
      {
        event: 'message.status',
        messageId: msg.id,
        clientRef: msg.client_ref,
        to: msg.to_phone,
        status: msg.status,
        errorCode: msg.error_code,
        segments: msg.segments,
        timestamp: new Date().toISOString(),
      },
    ).catch((err) => console.error('Error enviando webhook', err));
  }

  private async refund(c: pg.PoolClient, msg: MessageRow, note: string) {
    const amount = Number(msg.price_cop);
    if (amount <= 0) return;
    await c.query('UPDATE accounts SET balance_cop = balance_cop + $2 WHERE id = $1', [msg.account_id, amount]);
    await c.query(
      `INSERT INTO ledger (account_id, amount_cop, reason, message_id, note) VALUES ($1, $2, 'sms_refund', $3, $4)`,
      [msg.account_id, amount, msg.id, note],
    );
  }

  private async isOptedOut(c: pg.PoolClient, accountId: string, phone: string) {
    const { rowCount } = await c.query('SELECT 1 FROM opt_outs WHERE account_id = $1 AND phone = $2', [accountId, phone]);
    return (rowCount ?? 0) > 0;
  }

  private async collectionCount(c: pg.PoolClient, accountId: string, phone: string, ymd: string) {
    const { rows } = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM messages
       WHERE account_id = $1 AND to_phone = $2 AND category = 'collection' AND send_day_bogota = $3
         AND status NOT IN ('cancelled', 'failed')`,
      [accountId, phone, ymd],
    );
    return rows[0]!.n;
  }

  private async approvedTemplate(accountId: string, templateId: string, cache?: Map<string, Template>) {
    const key = `t:${templateId}`;
    let t = cache?.get(key);
    if (!t) {
      const { rows } = await this.db.query<Template>('SELECT * FROM templates WHERE id = $1 AND account_id = $2', [
        templateId,
        accountId,
      ]);
      t = rows[0];
      if (t && cache) cache.set(key, t);
    }
    if (!t) throw new ApiError(404, 'TEMPLATE_NOT_FOUND', 'Plantilla no encontrada');
    if (t.status !== 'approved') throw new ApiError(422, 'TEMPLATE_NOT_APPROVED', 'La plantilla no está aprobada');
    return t;
  }

  private async senderAllowed(accountId: string, sender: string, cache?: Map<string, Template>) {
    const key = `s:${sender}`;
    if (cache?.has(key)) return true;
    const { rowCount } = await this.db.query(
      `SELECT 1 FROM senders WHERE account_id = $1 AND value = $2 AND status = 'approved'`,
      [accountId, sender],
    );
    const ok = (rowCount ?? 0) > 0;
    if (ok && cache) cache.set(key, {} as Template);
    return ok;
  }
}
